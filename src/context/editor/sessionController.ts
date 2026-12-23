import type { Dispatch, SetStateAction } from 'react';

import { createDefaultSession, createSessionFromTemplate, type PersistedCheckpoint } from '../../project/storage';
import { hasAnyNotes, type Project, type SessionTemplateId, type StudioSession, type StudioUIState } from '../../project/schema';
import {
  deleteStudioCheckpoint,
  importStudioMidiFile,
  importStudioSessionFileDetailed,
  restoreStudioCheckpoint,
  saveStudioCheckpoint,
} from '../../services/sessionWorkflow';
import type { SaveStatus } from '../../services/workflowTypes';

export interface SessionImportOutcome {
  ok: boolean;
  reason?: 'unreadable' | 'unrecognized';
  warning?: string;
}

const normalizeSessionFileName = (projectName: string) => (
  projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'sonicstudio-session'
);

/** What happened to the project that was open when another one replaced it. */
export interface ReplacedWork {
  projectName: string;
  /** False when browser storage was full and no recovery point could be kept. */
  recoveryPointSaved: boolean;
}

interface CreateSessionControllerOptions {
  currentProject: Project;
  currentUi: StudioUIState;
  dispatchHydrateSession: (session: StudioSession) => void;
  /** True while the open project is exactly what was last opened, so nothing
   *  would be lost by replacing it. */
  isCurrentProjectUntouched?: () => boolean;
  /** True when there are edits to undo, such as new sounds on an empty grid. */
  hasEdits?: () => boolean;
  onWorkReplaced?: (work: ReplacedWork) => void;
  resetTransportState: () => void;
  setLastSavedAt: Dispatch<SetStateAction<string | null>>;
  setProjectCheckpoints: Dispatch<SetStateAction<PersistedCheckpoint[]>>;
  setSaveStatus: Dispatch<SetStateAction<SaveStatus>>;
}

const applyHydratedSession = (
  session: StudioSession,
  {
    dispatchHydrateSession,
    resetTransportState,
    setLastSavedAt,
    setSaveStatus,
  }: Pick<CreateSessionControllerOptions, 'dispatchHydrateSession' | 'resetTransportState' | 'setLastSavedAt' | 'setSaveStatus'>,
) => {
  resetTransportState();
  setLastSavedAt(null);
  setSaveStatus('idle');
  dispatchHydrateSession(session);
};

export const exportSessionToFile = (project: Project, ui: StudioUIState) => {
  if (typeof window === 'undefined') {
    return;
  }

  const payload = JSON.stringify({ project, ui }, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = `${normalizeSessionFileName(project.metadata.name)}.sonicstudio.json`;
  anchor.click();
  URL.revokeObjectURL(url);
};

export const createSessionController = ({
  currentProject,
  currentUi,
  dispatchHydrateSession,
  hasEdits = () => false,
  isCurrentProjectUntouched = () => false,
  onWorkReplaced,
  resetTransportState,
  setLastSavedAt,
  setProjectCheckpoints,
  setSaveStatus,
}: CreateSessionControllerOptions) => {
  const currentSession: StudioSession = {
    project: currentProject,
    ui: currentUi,
  };

  const saveCheckpoint = (label?: string) => {
    setProjectCheckpoints(saveStudioCheckpoint(currentSession, label));
  };

  // Every path that swaps the open project for another one goes through here,
  // so none of them can discard work without leaving a way back.
  const replaceProject = (session: StudioSession, recoveryLabel: string) => {
    const hasWork = !isCurrentProjectUntouched() && (hasEdits() || hasAnyNotes(currentProject.tracks));
    if (hasWork) {
      const checkpoints = saveStudioCheckpoint(currentSession, recoveryLabel);
      setProjectCheckpoints(checkpoints);
      onWorkReplaced?.({
        projectName: currentProject.metadata.name,
        recoveryPointSaved: checkpoints[0]?.label === recoveryLabel
          && checkpoints[0].session.project.metadata.updatedAt === currentProject.metadata.updatedAt,
      });
    }
    applyHydratedSession(session, {
      dispatchHydrateSession,
      resetTransportState,
      setLastSavedAt,
      setSaveStatus,
    });
  };

  const newSession = () => {
    replaceProject(createDefaultSession('blank-grid'), 'Before new session');
  };

  const loadSessionTemplate = (templateId: SessionTemplateId) => {
    replaceProject(createSessionFromTemplate(templateId), 'Before opening a scene');
  };

  const openSavedSession = (session: StudioSession) => {
    replaceProject(session, 'Before opening a saved session');
  };

  const exportSession = () => {
    exportSessionToFile(currentProject, currentUi);
  };

  const importSession = async (file: File): Promise<SessionImportOutcome> => {
    const result = await importStudioSessionFileDetailed(file);
    if (!result.ok || !result.session) {
      setSaveStatus('error');
      return { ok: false, reason: result.reason };
    }

    replaceProject(result.session, 'Before JSON import');
    return { ok: true, warning: result.warning };
  };

  const importMidiSession = async (file: File) => {
    const session = await importStudioMidiFile(file);
    if (!session) {
      setSaveStatus('error');
      return false;
    }

    replaceProject(session, 'Before MIDI import');
    return true;
  };

  const loadTranscribedSession = (session: StudioSession) => {
    replaceProject(session, 'Before transcription');
  };

  const restoreCheckpoint = (checkpointId: string) => {
    // Read it first: saving a recovery point may push the oldest one out.
    const session = restoreStudioCheckpoint(checkpointId);
    if (!session) {
      return false;
    }

    replaceProject(session, 'Before restoring a recovery point');
    return true;
  };

  const deleteCheckpoint = (checkpointId: string) => {
    setProjectCheckpoints(deleteStudioCheckpoint(checkpointId));
  };

  return {
    deleteCheckpoint,
    exportSession,
    importMidiSession,
    importSession,
    loadSessionTemplate,
    loadTranscribedSession,
    newSession,
    openSavedSession,
    restoreCheckpoint,
    saveCheckpoint,
  };
};
