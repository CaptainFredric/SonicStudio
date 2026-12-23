import { describe, expect, it, vi, beforeEach } from 'vitest';

import { createSessionFromTemplate } from '../../project/storage';
import { editorReducer } from './reducer/editorReducer';
import { createSessionController } from './sessionController';

const sessionWorkflowMocks = vi.hoisted(() => ({
  deleteStudioCheckpoint: vi.fn(() => []),
  importStudioMidiFile: vi.fn(),
  importStudioSessionFileDetailed: vi.fn(),
  restoreStudioCheckpoint: vi.fn(),
  saveStudioCheckpoint: vi.fn(() => []),
}));

vi.mock('../../services/sessionWorkflow', () => ({
  deleteStudioCheckpoint: sessionWorkflowMocks.deleteStudioCheckpoint,
  importStudioMidiFile: sessionWorkflowMocks.importStudioMidiFile,
  importStudioSessionFileDetailed: sessionWorkflowMocks.importStudioSessionFileDetailed,
  restoreStudioCheckpoint: sessionWorkflowMocks.restoreStudioCheckpoint,
  saveStudioCheckpoint: sessionWorkflowMocks.saveStudioCheckpoint,
}));

describe('sessionController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('restores a checkpoint into live editor state and resets save state', () => {
    const restoredSession = createSessionFromTemplate('night-transit');
    const dispatchHydrateSession = vi.fn();
    const resetTransportState = vi.fn();
    const setLastSavedAt = vi.fn();
    const setSaveStatus = vi.fn();

    sessionWorkflowMocks.restoreStudioCheckpoint.mockReturnValue(restoredSession);

    const controller = createSessionController({
      currentProject: restoredSession.project,
      currentUi: restoredSession.ui,
      dispatchHydrateSession,
      resetTransportState,
      setLastSavedAt,
      setProjectCheckpoints: vi.fn(),
      setSaveStatus,
    });

    expect(controller.restoreCheckpoint('checkpoint-a')).toBe(true);
    expect(sessionWorkflowMocks.restoreStudioCheckpoint).toHaveBeenCalledWith('checkpoint-a');
    expect(resetTransportState).toHaveBeenCalled();
    expect(setLastSavedAt).toHaveBeenCalledWith(null);
    expect(setSaveStatus).toHaveBeenCalledWith('idle');
    expect(dispatchHydrateSession).toHaveBeenCalledWith(restoredSession);
  });

  it('restores a checkpoint cleanly even when live and checkpoint selection are stale', () => {
    const baseSession = createSessionFromTemplate('blank-grid');
    const restoredSession = createSessionFromTemplate('night-transit');
    let state = {
      history: {
        future: [],
        past: [],
        present: baseSession.project,
      },
      ui: {
        ...baseSession.ui,
        pinnedTrackIds: ['missing-track'],
        selectedArrangerClipId: 'missing-clip',
        selectedTrackId: 'missing-track',
      },
    };

    sessionWorkflowMocks.restoreStudioCheckpoint.mockReturnValue({
      ...restoredSession,
      ui: {
        ...restoredSession.ui,
        pinnedTrackIds: ['missing-track'],
        selectedArrangerClipId: 'missing-clip',
        selectedTrackId: 'missing-track',
      },
    });

    const controller = createSessionController({
      currentProject: state.history.present,
      currentUi: state.ui,
      dispatchHydrateSession: (session) => {
        state = editorReducer(state, { type: 'HYDRATE_SESSION', session });
      },
      resetTransportState: vi.fn(),
      setLastSavedAt: vi.fn(),
      setProjectCheckpoints: vi.fn(),
      setSaveStatus: vi.fn(),
    });

    expect(controller.restoreCheckpoint('checkpoint-stale')).toBe(true);
    expect(state.ui.selectedTrackId).toBe(restoredSession.project.tracks[0]?.id ?? null);
    expect(state.ui.selectedArrangerClipId).toBe(restoredSession.project.arrangerClips[0]?.id ?? null);
    expect(state.ui.pinnedTrackIds).toEqual([]);
  });

  it('marks save status as error when imported JSON is invalid', async () => {
    const session = createSessionFromTemplate('blank-grid');
    const setSaveStatus = vi.fn();

    sessionWorkflowMocks.importStudioSessionFileDetailed.mockResolvedValue({ ok: false, session: null, reason: 'unrecognized' });

    const controller = createSessionController({
      currentProject: session.project,
      currentUi: session.ui,
      dispatchHydrateSession: vi.fn(),
      resetTransportState: vi.fn(),
      setLastSavedAt: vi.fn(),
      setProjectCheckpoints: vi.fn(),
      setSaveStatus,
    });

    await expect(controller.importSession({} as File)).resolves.toEqual({ ok: false, reason: 'unrecognized' });
    // Nothing was replaced, so no recovery slot is spent on a bad file.
    expect(sessionWorkflowMocks.saveStudioCheckpoint).not.toHaveBeenCalled();
    expect(setSaveStatus).toHaveBeenCalledWith('error');
  });

  describe('replacing the open project', () => {
    const open = (overrides: Partial<Parameters<typeof createSessionController>[0]> = {}) => {
      const current = createSessionFromTemplate('night-transit');
      const onWorkReplaced = vi.fn();
      const dispatchHydrateSession = vi.fn();
      const controller = createSessionController({
        currentProject: current.project,
        currentUi: current.ui,
        dispatchHydrateSession,
        onWorkReplaced,
        resetTransportState: vi.fn(),
        setLastSavedAt: vi.fn(),
        setProjectCheckpoints: vi.fn(),
        setSaveStatus: vi.fn(),
        ...overrides,
      });
      return { controller, current, dispatchHydrateSession, onWorkReplaced };
    };
    type Controller = ReturnType<typeof createSessionController>;
    const other = createSessionFromTemplate('velvet-suite');

    it.each<[string, (controller: Controller) => void]>([
      ['a blank project', (controller) => controller.newSession()],
      ['a scene', (controller) => controller.loadSessionTemplate('beat-lab')],
      ['a saved session', (controller) => controller.openSavedSession(other)],
      ['a transcription', (controller) => controller.loadTranscribedSession(other)],
    ])('keeps a recovery point before opening %s', (_name, replace) => {
      const { controller, current, dispatchHydrateSession, onWorkReplaced } = open();
      sessionWorkflowMocks.saveStudioCheckpoint.mockImplementationOnce(((session: unknown, label: string) => (
        [{ id: 'one', label, session }]
      )) as never);
      replace(controller);

      expect(sessionWorkflowMocks.saveStudioCheckpoint).toHaveBeenCalledOnce();
      expect(onWorkReplaced).toHaveBeenCalledWith({
        projectName: current.project.metadata.name,
        recoveryPointSaved: true,
      });
      expect(dispatchHydrateSession).toHaveBeenCalledOnce();
    });

    it('says so when storage is full and no recovery point was kept', () => {
      const { controller, onWorkReplaced } = open();
      controller.newSession();
      expect(onWorkReplaced).toHaveBeenCalledWith(expect.objectContaining({ recoveryPointSaved: false }));
    });

    it('protects sounds that were changed before any notes were written', () => {
      const blank = createSessionFromTemplate('blank-grid');
      const { controller, onWorkReplaced } = open({
        currentProject: blank.project,
        currentUi: blank.ui,
        hasEdits: () => true,
      });
      controller.newSession();
      expect(onWorkReplaced).toHaveBeenCalledOnce();
    });

    it('stays quiet when there is nothing to lose', () => {
      const untouched = open({ isCurrentProjectUntouched: () => true });
      untouched.controller.newSession();
      const blank = createSessionFromTemplate('blank-grid');
      const empty = open({ currentProject: blank.project, currentUi: blank.ui });
      empty.controller.newSession();

      expect(sessionWorkflowMocks.saveStudioCheckpoint).not.toHaveBeenCalled();
      expect(untouched.onWorkReplaced).not.toHaveBeenCalled();
      expect(empty.onWorkReplaced).not.toHaveBeenCalled();
    });
  });
});
