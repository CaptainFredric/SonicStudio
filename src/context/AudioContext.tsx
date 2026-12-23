import React, {
  useCallback,
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { type StudioRouteState } from '../app/routeController';

import { engine } from '../audio/ToneEngine';
import { isUiSoundVariant, playUiSound } from '../audio/uiSounds';
import {
  type ArrangementClip,
  type AppView,
  type BounceHistoryEntry,
  type InstrumentType,
  type MasterSnapshot,
  type MasterSettings,
  type NoteEvent,
  type PatternAutomation,
  type SavedSongSection,
  type SampleSliceMemory,
  type SessionTemplateId,
  type SongMarker,
  type SynthParams,
  type Track,
  type TrackSnapshot,
  type TrackSource,
  type TransportMode,
  type StudioSession,
} from '../project/schema';
import type { SongFormId } from './editor/songFormDefinitions';
import {
  ACCENT_PRESETS,
  DEFAULT_STUDIO_PREFERENCES,
  type CaptureAnalysisProfile,
  type CapturePreferences,
  type CaptureSuggestionCount,
  type AccentColor,
  type DefaultWorkspace,
  type Density,
  type MotionMode,
  type SuperSonicPreferences,
  type AudioStabilityMode,
  type SuperSonicWaveIntensity,
  loadStudioPreferences,
  persistStudioPreferences,
} from '../project/preferences';
import { hasPersistedSession, persistSessionWithResult, type PersistedCheckpoint } from '../project/storage';
import {
  downloadTrainingCorpus,
  summarizeTrainingCorpus,
  type TrainingCorpusSummary,
} from '../services/aiTrainingCorpus';
import { listStudioCheckpoints } from '../services/sessionWorkflow';
import {
  type Scoresheet,
  deleteScoresheet as deleteScoresheetService,
  listScoresheets,
  loadScoresheet as loadScoresheetService,
} from '../services/scoresheets';
import { getManualKeyOverride, setManualKeyOverride } from '../services/manualKeyOverride';
import {
  renameScoresheet as renameScoresheetService,
  saveScoresheet as saveScoresheetService,
} from '../services/scoresheets';
import {
  IDLE_RENDER_STATE,
  type BounceNormalizationMode,
  type BounceTailMode,
  type ExportScope,
  type RenderState,
  type SaveStatus,
} from '../services/workflowTypes';
import { type RenderTargetProfileId } from '../utils/export';
import type { PatternColumnOperation } from '../utils/patternColumnEditing';
import { createEditorDispatchers } from './editor/editorDispatchers';
import { createKeyboardShortcutHandler } from './editor/keyboardShortcuts';
import { createRenderController } from './editor/renderController';
import { editorReducer } from './editor/reducer/editorReducer';
import {
  createInitialEditorState,
  songLengthFromProject,
} from './editor/reducer/reducerUtils';
import { createSessionController } from './editor/sessionController';
import { createCountInTokenController, createTransportController, type AuditionPhrase } from './editor/transportController';

export type { BounceNormalizationMode, BounceTailMode, ExportScope } from '../services/workflowTypes';

export interface StudioNotice {
  action?: { label: string; run: () => void };
  detail?: string;
  id: number;
  title: string;
  tone: 'info' | 'success' | 'error';
}

interface AudioContextType {
  activeView: AppView;
  addArrangerClip: (trackId?: string) => void;
  placeSongStep: (trackId: string, songStep: number, note?: string) => void;
  applySongForm: (formId: SongFormId) => void;
  applyTrackVoicePreset: (trackId: string, presetId: string) => void;
  applyTrackSnapshot: (trackId: string, snapshotId: string) => void;
  applyMasterSnapshot: (snapshotId: string) => void;
  applyPatternSegment: (trackId: string, patternIndex: number, steps: NoteEvent[][], automation?: PatternAutomation) => void;
  applyPatternStepBatch: (patternIndex: number, segments: Array<{ steps: NoteEvent[][]; trackId: string }>, stepsPerPattern?: number) => void;
  editPatternColumn: (patternIndex: number, stepIndex: number, operation: PatternColumnOperation) => void;
  arrangerClips: ArrangementClip[];
  bounceHistory: BounceHistoryEntry[];
  bpm: number;
  canRedo: boolean;
  canUndo: boolean;
  countInActive: boolean;
  countInBars: number;
  countInBeatsRemaining: number;
  currentSession: StudioSession;
  clearPatternAt: (trackId: string, patternIndex: number) => void;
  clearAllTrackNotes: () => void;
  clearTrack: (trackId: string) => void;
  createTrack: (trackType: InstrumentType) => void;
  createSampleSlice: (trackId: string, slice?: Partial<SampleSliceMemory>) => void;
  currentPattern: number;
  duplicateArrangerClip: (clipId: string) => void;
  exportAudioMix: (scope?: ExportScope, options?: { normalization?: BounceNormalizationMode; tailMode?: BounceTailMode; targetProfileId?: RenderTargetProfileId }) => Promise<void>;
  exportMidi: (scope?: ExportScope) => Promise<void>;
  exportTrackStems: (scope?: ExportScope, options?: { normalization?: BounceNormalizationMode; tailMode?: BounceTailMode; targetProfileId?: RenderTargetProfileId }) => Promise<void>;
  master: MasterSettings;
  loopArrangerClip: (clipId: string, copies: number) => void;
  makeClipPatternUnique: (clipId: string) => void;
  moveTrack: (trackId: string, direction: 'up' | 'down') => void;
  moveArrangerClip: (clipId: string, trackId: string, startBeat: number) => void;
  reorderTrack: (trackId: string, toIndex: number) => void;
  motionMode: MotionMode;
  capturePreferences: CapturePreferences;
  accentColor: AccentColor;
  density: Density;
  defaultWorkspace: DefaultWorkspace;
  superSonicMode: boolean;
  superSonicPreferences: SuperSonicPreferences;
  setCaptureAnalysisProfile: (profile: CaptureAnalysisProfile) => void;
  setCaptureAutoPreviewMatch: (enabled: boolean) => void;
  setCaptureKeepShelfBetweenTakes: (enabled: boolean) => void;
  setCaptureLiveSuggestionCount: (count: CaptureSuggestionCount) => void;
  setAccentColor: (color: AccentColor) => void;
  setDensity: (density: Density) => void;
  setDefaultWorkspace: (workspace: DefaultWorkspace) => void;
  resetStudioPreferences: () => void;
  setSuperSonicMode: (enabled: boolean) => void;
  setSuperSonicGuidanceBadges: (enabled: boolean) => void;
  setSuperSonicWaveIntensity: (intensity: SuperSonicWaveIntensity) => void;
  duplicateTrack: (trackId: string) => void;
  exportSession: () => void;
  importSession: (file: File) => Promise<boolean>;
  importMidiSession: (file: File) => Promise<boolean>;
  initAudio: () => Promise<void>;
  isInitialized: boolean;
  isPlaying: boolean;
  isRecording: boolean;
  isSettingsOpen: boolean;
  lastSavedAt: string | null;
  latestNotice: StudioNotice | null;
  loopRangeEndBeat: number | null;
  loopRangeStartBeat: number | null;
  loadSessionTemplate: (templateId: SessionTemplateId) => void;
  loadTranscribedSession: (session: StudioSession) => void;
  /** Apply a prepared change to the open project as a single undo step. */
  commitSession: (edit: (session: StudioSession) => StudioSession) => void;
  newSession: () => void;
  metronomeEnabled: boolean;
  patternCount: number;
  previewTrack: (trackId: string, note?: string, sampleSliceIndex?: number, velocity?: number) => Promise<void>;
  auditionTrackVoicePreset: (trackId: string, presetId: string) => Promise<void>;
  auditionInstrumentNote: (type: import('../project/schema').InstrumentType, note: string, velocity?: number) => Promise<void>;
  /** Play a phrase at the song's tempo with its real note lengths. Resolves to a stop function. */
  auditionPhrase: AuditionPhrase;
  projectName: string;
  projectCheckpoints: PersistedCheckpoint[];
  scoresheets: Scoresheet[];
  saveScoresheet: (name: string, options?: { replaceId?: string }) => void;
  loadScoresheet: (id: string) => void;
  renameScoresheet: (id: string, name: string) => void;
  deleteScoresheet: (id: string) => void;
  redo: () => void;
  renderState: RenderState;
  clearSongRange: (startBeat: number, endBeat: number) => void;
  deleteSongRange: (startBeat: number, endBeat: number) => void;
  insertBlankSongSection: (atBeat: number, beatLength: number, name: string) => void;
  insertSavedSongSection: (savedSectionId: string, atBeat: number) => void;
  moveSongSection: (startBeat: number, endBeat: number, targetBeat: number) => void;
  removeArrangerClip: (clipId: string) => void;
  removeSongMarker: (markerId: string) => void;
  removeSavedSongSection: (savedSectionId: string) => void;
  resizeSongSectionEnd: (startBeat: number, currentEndBeat: number, nextEndBeat: number) => void;
  removeTrack: (trackId: string) => void;
  renameProject: (name: string) => void;
  renameSavedSongSection: (savedSectionId: string, name: string) => void;
  renameTrack: (trackId: string, name: string) => void;
  restoreCheckpoint: (checkpointId: string) => boolean;
  saveProject: () => void;
  saveSongRange: (startBeat: number, endBeat: number, name: string) => void;
  exportTrainingCorpus: () => void;
  trainingCorpusSummary: TrainingCorpusSummary;
  saveCheckpoint: (label?: string) => void;
  saveStatus: SaveStatus;
  pinnedTrackIds: string[];
  selectedArrangerClipId: string | null;
  selectedTrackId: string | null;
  continuePatternRunway: (trackId: string, patternIndex: number, stepsPerPattern: number, steps: NoteEvent[][]) => void;
  setSelectedArrangerClipId: (id: string | null) => void;
  shiftPattern: (trackId: string, direction: 'left' | 'right') => void;
  setActiveView: (view: AppView) => void;
  setBpm: (bpm: number) => void;
  setCountInBars: (bars: number) => void;
  setMasterSettings: (settings: Partial<MasterSettings>) => void;
  setCurrentPattern: (pattern: number) => void;
  setPatternCount: (patternCount: number) => void;
  setSettingsOpen: (open: boolean) => void;
  setSelectedTrackId: (id: string | null) => void;
  setStepsPerPattern: (stepsPerPattern: number) => void;
  setTrackParams: (id: string, params: Partial<SynthParams>) => void;
  setTrackSource: (id: string, source: Partial<TrackSource>) => void;
  setMotionMode: (mode: MotionMode) => void;
  setUiSoundsEnabled: (enabled: boolean) => void;
  setMidiInputEnabled: (enabled: boolean) => void;
  setMidiRecordEnabled: (enabled: boolean) => void;
  setStickyMobileTransport: (enabled: boolean) => void;
  setAudioStabilityMode: (mode: AudioStabilityMode) => void;
  setSharedReverb: (enabled: boolean) => void;
  setMetronomeEnabled: (enabled: boolean) => void;
  songMarkers: SongMarker[];
  savedSongSections: SavedSongSection[];
  setClipPatternStepSlice: (clipId: string, stepIndex: number, sliceIndex: number | null, note?: string) => void;
  setLoopRange: (startBeat: number | null, endBeat: number | null) => void;
  selectSampleSlice: (trackId: string, sliceIndex: number | null) => void;
  setTransportMode: (mode: TransportMode) => void;
  shiftPatternAt: (trackId: string, patternIndex: number, direction: 'left' | 'right') => void;
  songLengthInBeats: number;
  splitArrangerClip: (clipId: string, splitAtBeat?: number) => void;
  stepsPerPattern: number;
  stop: () => void;
  requestDemoPlayback: () => void;
  toggleClipPatternStep: (clipId: string, stepIndex: number, note?: string, mode?: 'add' | 'remove' | 'toggle') => void;
  toggleMute: (trackId: string) => void;
  togglePlay: () => Promise<void>;
  togglePatternStep: (trackId: string, patternIndex: number, stepIndex: number, note?: string) => void;
  toggleRecording: () => Promise<void>;
  toggleSettings: () => void;
  toggleSolo: (trackId: string) => void;
  toggleStep: (trackId: string, stepIndex: number, note?: string) => void;
  recordStepNote: (trackId: string, stepIndex: number, note: string) => void;
  tracks: Track[];
  createSongMarker: (beat: number, name?: string) => void;
  duplicateSongRange: (startBeat: number, endBeat: number, label?: string) => void;
  togglePinnedTrack: (trackId: string) => void;
  transformClipPattern: (clipId: string, transform: 'clear' | 'double-density' | 'halve-density' | 'randomize-velocity' | 'reset-automation' | 'shift-left' | 'shift-right' | 'transpose', value?: number) => void;
  transposePatternAt: (trackId: string, patternIndex: number, semitones: number) => void;
  transposePattern: (trackId: string, semitones: number) => void;
  humanizePattern: (trackId: string, amount?: number) => void;
  stampChord: (trackId: string, stepIndex: number, notes: string[], options?: { gate?: number; velocity?: number }) => void;
  moveNoteToStep: (trackId: string, fromStepIndex: number, fromNoteIndex: number, toStepIndex: number, newGate?: number) => void;
  movePatternNote: (trackId: string, fromPatternIndex: number, fromStepIndex: number, fromNoteIndex: number, toPatternIndex: number, toStepIndex: number, note: string) => void;
  transportMode: TransportMode;
  undo: () => void;
  updateArrangerClip: (clipId: string, updates: Partial<ArrangementClip>) => void;
  updateClipPatternAutomationStep: (clipId: string, stepIndex: number, lane: 'level' | 'tone', value: number) => void;
  updateClipPatternStepEvent: (clipId: string, stepIndex: number, noteIndex: number, updates: Partial<NoteEvent>) => void;
  updatePatternAutomationStep: (trackId: string, patternIndex: number, stepIndex: number, lane: 'level' | 'tone', value: number) => void;
  updatePatternStepEvent: (trackId: string, patternIndex: number, stepIndex: number, noteIndex: number, updates: Partial<NoteEvent>) => void;
  updateStepEvent: (trackId: string, stepIndex: number, noteIndex: number, updates: Partial<NoteEvent>) => void;
  updateSongMarker: (markerId: string, updates: Partial<Omit<SongMarker, 'id'>>) => void;
  updateSampleSlice: (trackId: string, sliceIndex: number, updates: Partial<SampleSliceMemory>) => void;
  updateTrackPan: (trackId: string, pan: number) => void;
  updateTrackVolume: (trackId: string, volume: number) => void;
  deleteSampleSlice: (trackId: string, sliceIndex: number) => void;
  deleteCheckpoint: (checkpointId: string) => void;
  deleteMasterSnapshot: (snapshotId: string) => void;
  deleteTrackSnapshot: (snapshotId: string) => void;
  masterSnapshots: MasterSnapshot[];
  rerunBounceHistory: (entryId: string) => Promise<void>;
  saveMasterSnapshot: (snapshotId?: string | null) => void;
  saveTrackSnapshot: (trackId: string, snapshotId?: string | null) => void;
  trackSnapshots: TrackSnapshot[];
  uiSoundsEnabled: boolean;
  midiInputEnabled: boolean;
  midiRecordEnabled: boolean;
  stickyMobileTransport: boolean;
  audioStabilityMode: AudioStabilityMode;
  sharedReverb: boolean;
}

// The action surface of the context: every callback, none of the changing
// state. Derived from AudioContextType so it can never drift from it.
type ActionKeys = {
  [K in keyof AudioContextType]: AudioContextType[K] extends (...args: never[]) => unknown ? K : never;
}[keyof AudioContextType];
export type AudioActions = Pick<AudioContextType, ActionKeys>;

const AudioContext = createContext<AudioContextType | null>(null);
// Actions live in their own context with a stable value, so a component that
// only needs callbacks (a toolbar button, the nav rail) does not re-render when
// tracks, selection, or the playhead change. The hot per-step value already has
// its own PlaybackStepContext.
const AudioActionsContext = createContext<AudioActions | null>(null);
const PlaybackStepContext = createContext(0);

export const useAudio = () => {
  const context = useContext(AudioContext);
  if (!context) {
    throw new Error('useAudio must be used within AudioProvider');
  }

  return context;
};

// Subscribe to just the action callbacks. Prefer this over useAudio() in
// components that never read changing state, so they stop re-rendering on every
// edit. The type carries only callbacks, so reaching for state here is a compile
// error rather than a silent re-render regression.
export const useAudioActions = () => {
  const context = useContext(AudioActionsContext);
  if (!context) {
    throw new Error('useAudioActions must be used within AudioProvider');
  }

  return context;
};

export const usePlaybackStep = () => useContext(PlaybackStepContext);

export const AudioProvider = ({
  children,
  routeState,
}: {
  children: ReactNode;
  routeState?: StudioRouteState;
}) => {
  const [editorState, dispatch] = useReducer(editorReducer, routeState, createInitialEditorState);
  const [preferences, setPreferences] = useState(() => loadStudioPreferences());
  const [currentStep, setCurrentStep] = useState(0);
  const [countInActive, setCountInActive] = useState(false);
  const [countInBeatsRemaining, setCountInBeatsRemaining] = useState(0);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [projectCheckpoints, setProjectCheckpoints] = useState<PersistedCheckpoint[]>(() => listStudioCheckpoints());
  const [scoresheets, setScoresheets] = useState<Scoresheet[]>(() => listScoresheets());
  const [renderState, setRenderState] = useState<RenderState>(IDLE_RENDER_STATE);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [latestNotice, setLatestNotice] = useState<StudioNotice | null>(null);
  const [countInToken] = useState(createCountInTokenController);
  const manualSavePendingRef = useRef(false);
  const saveErrorNoticeActiveRef = useRef(false);
  // One-shot flag: when a demo is requested, the next project sync starts
  // playback so a single click both loads and plays the scene. Held in a ref
  // so it survives the load re-render without being a dependency.
  const demoAutoplayRef = useRef(false);

  const project = editorState.history.present;
  // Nothing saved yet, or a scene asked for by link: the user has not made this.
  const [startsUntouched] = useState(() => Boolean(routeState?.requestedTemplate) || !hasPersistedSession());
  const {
    activeView,
    loopRangeEndBeat,
    loopRangeStartBeat,
    pinnedTrackIds,
    selectedArrangerClipId,
    selectedTrackId,
  } = editorState.ui;
  const arrangerClips = project.arrangerClips;
  const songMarkers = project.markers;
  const songLengthInBeats = songLengthFromProject(project);
  const dispatchers = useMemo(() => createEditorDispatchers(dispatch), [dispatch]);
  const currentSession = useMemo<StudioSession>(() => ({
    project,
    ui: editorState.ui,
  }), [project, editorState.ui]);

  const publishNotice = useCallback((
    tone: StudioNotice['tone'],
    title: string,
    detail?: string,
    action?: StudioNotice['action'],
  ) => {
    setLatestNotice((current) => ({
      action,
      detail,
      id: (current?.id ?? 0) + 1,
      title,
      tone,
    }));
  }, []);

  useEffect(() => {
    persistStudioPreferences(preferences);
  }, [preferences]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.documentElement.dataset.motionMode = preferences.motionMode;
  }, [preferences.motionMode]);

  // Name the browser tab after the current project so the showcase is easy to
  // pick out among other tabs, and falls back to the product name when unnamed.
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const name = project.metadata.name?.trim();
    document.title = name ? `${name} · SonicStudio` : 'SonicStudio';
  }, [project.metadata.name]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const tokens = ACCENT_PRESETS[preferences.accentColor];
    const root = document.documentElement;
    root.dataset.accent = preferences.accentColor;
    // SuperSonic ships its own cream-and-red accent theme (the
    // data-supersonic block in index.css). The accent presets are tuned
    // for the dark theme — painting them over SuperSonic leaves a cool
    // accent fighting the warm surfaces and a near-white accent-strong
    // that is illegible on cream. So in SuperSonic let the theme stand.
    if (preferences.superSonicMode) {
      root.style.removeProperty('--accent');
      root.style.removeProperty('--accent-strong');
      root.style.removeProperty('--accent-muted');
      root.style.removeProperty('--chrome-line');
    } else {
      root.style.setProperty('--accent', tokens.accent);
      root.style.setProperty('--accent-strong', tokens.accentStrong);
      root.style.setProperty('--accent-muted', tokens.accentMuted);
      root.style.setProperty('--chrome-line', tokens.chromeLine);
    }
  }, [preferences.accentColor, preferences.superSonicMode]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    document.documentElement.dataset.density = preferences.density;
  }, [preferences.density]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.documentElement.dataset.supersonic = preferences.superSonicMode ? 'true' : 'false';
  }, [preferences.superSonicMode]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    document.documentElement.dataset.supersonicWaveIntensity = preferences.superSonic.waveIntensity;
    document.documentElement.dataset.supersonicGuidance = preferences.superSonic.guidanceBadges ? 'true' : 'false';
  }, [preferences.superSonic.guidanceBadges, preferences.superSonic.waveIntensity]);

  useEffect(() => {
    engine.setAudioStabilityMode(preferences.audioStabilityMode);
  }, [preferences.audioStabilityMode]);

  useEffect(() => {
    engine.setSharedReverb(preferences.sharedReverb);
  }, [preferences.sharedReverb]);

  const playInterfaceSound = useEffectEvent((variant: string) => {
    if (!preferences.uiSoundsEnabled || !isUiSoundVariant(variant)) {
      return;
    }

    playUiSound(variant, preferences.superSonicMode ? 'supersonic' : 'classic');
  });

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const trigger = target.closest<HTMLElement>('[data-ui-sound]');
      if (trigger && !trigger.hasAttribute('disabled') && trigger.getAttribute('aria-disabled') !== 'true') {
        const variant = trigger.dataset.uiSound;
        if (variant) {
          playInterfaceSound(variant);
        }
        return;
      }

      // Default tick for any non-note button so the whole interface
      // ticks back. Note grid cells (inside .sequencer-grid-scroll) have
      // their own instrument feedback, and anything can opt out with
      // data-no-ui-sound.
      const button = target.closest<HTMLElement>('button, [role="button"]');
      if (!button) {
        return;
      }
      if (button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true') {
        return;
      }
      if (button.closest('.sequencer-grid-scroll, [data-no-ui-sound]')) {
        return;
      }
      playInterfaceSound('tab');
    };

    document.addEventListener('click', handleClick, true);
    return () => {
      document.removeEventListener('click', handleClick, true);
    };
  }, []);

  useEffect(() => {
    engine.setLoopRange(
      loopRangeStartBeat !== null && loopRangeEndBeat !== null
        ? { endBeat: loopRangeEndBeat, startBeat: loopRangeStartBeat }
        : null,
    );
  }, [loopRangeEndBeat, loopRangeStartBeat]);

  useEffect(() => engine.onStep((step) => {
    setCurrentStep(step);
  }), []);

  useEffect(() => {
    if (routeState?.requestedView) {
      dispatch({ type: 'SET_ACTIVE_VIEW', view: routeState.requestedView });
    }

    dispatch({ type: 'SET_SETTINGS_OPEN', open: routeState?.shouldOpenSettings ?? false });
  }, [routeState?.requestedView, routeState?.shouldOpenSettings]);

  const hasPersistedOnceRef = useRef(false);
  const persistCurrentSession = useCallback(() => {
    const { envelope, reason } = persistSessionWithResult(currentSession);

    if (envelope) {
      setLastSavedAt(envelope.savedAt);
      setSaveStatus('saved');
      hasPersistedOnceRef.current = true;
      saveErrorNoticeActiveRef.current = false;
      if (manualSavePendingRef.current) {
        publishNotice('success', 'Session saved', 'Stored locally in this browser.');
      }
      manualSavePendingRef.current = false;
      return;
    }

    setSaveStatus('error');
    if (manualSavePendingRef.current || !saveErrorNoticeActiveRef.current) {
      const detail = reason === 'quota'
        ? 'This browser is out of storage space. Export your work to keep it, then clear old recovery points in Studio Settings.'
        : reason === 'unavailable'
          ? 'This browser is blocking storage, which a private window can do. Export your work to keep it.'
          : 'Your latest changes were not saved. Export your work to be safe.';
      publishNotice('error', 'Could not save session', detail);
      saveErrorNoticeActiveRef.current = true;
    }
    manualSavePendingRef.current = false;
  }, [currentSession, publishNotice]);

  useEffect(() => {
    if (hasPersistedOnceRef.current) {
      setSaveStatus('saving');
    }

    const timeoutId = window.setTimeout(() => {
      persistCurrentSession();
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
    };
    // The persistence callback only changes when the current session changes,
    // so save-status updates do not restart this debounce.
  }, [persistCurrentSession]);

  const initAudio = useCallback(async () => {
    await engine.init();
    engine.syncProject(project);
    setIsInitialized(true);
  }, [project]);

  // First-pointer audio unlock. Browser audio policy requires a user gesture
  // to start AudioContext. Rather than waiting for the user to find the Wake
  // audio button or press play, we silently arm the engine on the first
  // pointer/touch/keydown anywhere on the page. The handler is one-shot.
  const initializeAudioFromGesture = useEffectEvent(() => {
    void initAudio();
  });
  useEffect(() => {
    if (isInitialized) return;
    const wake = () => initializeAudioFromGesture();
    const opts: AddEventListenerOptions = { once: true, passive: true };
    document.addEventListener('pointerdown', wake, opts);
    document.addEventListener('keydown', wake, opts);
    return () => {
      document.removeEventListener('pointerdown', wake);
      document.removeEventListener('keydown', wake);
    };
  }, [isInitialized]);

  // Recover audio when the tab returns to the foreground. Mobile browsers and
  // OS interruptions (a phone call, switching output devices) can suspend the
  // audio context while we are hidden; without this the user comes back to a
  // studio that looks alive but is silent until they poke a transport control.
  // Only runs after a gesture has already unlocked the context, so it never
  // trips autoplay policy, and wakeContext is a no-op while it is running.
  useEffect(() => {
    if (!isInitialized) return;
    const resume = () => {
      if (document.visibilityState === 'visible') {
        engine.wakeContext();
      }
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [isInitialized]);

  const {
    auditionInstrumentNote,
    auditionPhrase,
    auditionTrackVoicePreset,
    previewTrack,
    resetTransportState,
    stop,
    togglePlay,
    toggleRecording,
  } = useMemo(() => createTransportController({
    countInActive,
    countInToken,
    currentProject: project,
    engine,
    initAudio,
    isInitialized,
    isPlaying,
    isRecording,
    setCountInActive,
    setCountInBeatsRemaining,
    setCurrentStep,
    setIsPlaying,
    setIsRecording,
    tracks: project.tracks,
  }), [countInActive, countInToken, initAudio, isInitialized, isPlaying, isRecording, project]);

  const startRequestedDemoPlayback = useEffectEvent(() => {
    void togglePlay();
  });

  useEffect(() => {
    engine.syncProject(project);
    // A demo was requested: the engine now holds the freshly loaded scene, so
    // start playback on this same project. This runs after syncProject so the
    // transport never starts on the previous scene.
    if (demoAutoplayRef.current) {
      demoAutoplayRef.current = false;
      startRequestedDemoPlayback();
    }
  }, [project]);

  // Load-and-play: arm the one-shot flag, then the next project sync (from
  // loading a scene) starts playback. Distinct from opening a scene and then
  // pressing Play, which stays load-only.
  const requestDemoPlayback = useCallback(() => {
    demoAutoplayRef.current = true;
  }, []);

  // The project object as it was opened. Edits always produce a new object, so
  // identity alone says whether anything has changed since.
  const [openedProject, setOpenedProject] = useState<StudioSession['project'] | null>(startsUntouched ? project : null);
  const commitSession = useCallback((edit: (session: StudioSession) => StudioSession) => {
    dispatch({ type: 'COMMIT_SESSION', edit });
  }, []);

  const {
    deleteCheckpoint,
    exportSession: exportSessionToFile,
    importMidiSession: importMidiSessionFromController,
    importSession: importSessionFromController,
    loadSessionTemplate,
    loadTranscribedSession,
    newSession,
    openSavedSession,
    restoreCheckpoint,
    saveCheckpoint,
  } = useMemo(() => createSessionController({
    currentProject: project,
    currentUi: editorState.ui,
    dispatchHydrateSession: (session) => {
      setOpenedProject(session.project);
      dispatch({ type: 'HYDRATE_SESSION', session });
    },
    hasEdits: () => editorState.history.past.length > 0,
    isCurrentProjectUntouched: () => openedProject === project,
    onWorkReplaced: ({ projectName, recoveryPointSaved }) => {
      const keyOverride = getManualKeyOverride();
      publishNotice(
        'info',
        `${projectName} was set aside`,
        recoveryPointSaved
          ? 'A copy is kept in Settings, under Recovery.'
          : 'Browser storage is full, so no recovery point could be kept. Bring it back now to export it.',
        {
          label: 'Bring it back',
          run: () => {
            resetTransportState();
            dispatch({ type: 'RESTORE_EDITOR_STATE', state: editorState });
            setManualKeyOverride(keyOverride);
          },
        },
      );
    },
    resetTransportState,
    setLastSavedAt,
    setProjectCheckpoints,
    setSaveStatus,
  }), [editorState, openedProject, project, publishNotice, resetTransportState]);

  const persistSessionNow = useCallback(() => {
    setSaveStatus('saving');
    persistCurrentSession();
  }, [persistCurrentSession]);

  const saveProject = useCallback(() => {
    manualSavePendingRef.current = true;
    persistSessionNow();
  }, [persistSessionNow]);

  const exportTrainingCorpus = useCallback(() => {
    downloadTrainingCorpus(project);
    const summary = summarizeTrainingCorpus(project);
    publishNotice(
      'success',
      'Training corpus saved',
      `${summary.trackCount} ${summary.trackCount === 1 ? 'track' : 'tracks'}, ${summary.noteCount} ${summary.noteCount === 1 ? 'note' : 'notes'}, ${summary.patternCount} ${summary.patternCount === 1 ? 'pattern' : 'patterns'}. README.md follows.`,
    );
  }, [project, publishNotice]);

  // The corpus summary walks every track, pattern, and step, but it only feeds
  // the passive readout in Studio Settings, not playback or editing. Recomputing
  // it on every keystroke made painting on a large project repeat that whole walk
  // per toggle, so it is debounced: editing stays smooth and the readout catches
  // up ~250 ms after edits settle. The first value is computed eagerly so the
  // panel is correct on mount.
  const [trainingCorpusSummary, setTrainingCorpusSummary] = useState<TrainingCorpusSummary>(
    () => summarizeTrainingCorpus(project),
  );
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setTrainingCorpusSummary(summarizeTrainingCorpus(project));
    }, 250);
    return () => window.clearTimeout(handle);
  }, [project]);

  const importSession = useCallback(async (file: File) => {
    const outcome = await importSessionFromController(file);
    if (outcome.ok) {
      publishNotice(
        outcome.warning ? 'info' : 'success',
        outcome.warning ? 'Session imported, with a heads-up' : 'Session imported',
        outcome.warning ?? `Loaded ${file.name}.`,
      );
    } else {
      publishNotice(
        'error',
        'Could not import session',
        outcome.reason === 'unreadable'
          ? "We couldn't read that file. Pick a .json session exported from SonicStudio."
          : 'That file is valid JSON but not a SonicStudio session.',
      );
    }
    return outcome.ok;
  }, [importSessionFromController, publishNotice]);

  const importMidiSession = useCallback(async (file: File) => {
    const ok = await importMidiSessionFromController(file);
    publishNotice(
      ok ? 'success' : 'error',
      ok ? 'MIDI imported' : 'Could not import MIDI',
      ok ? `Loaded ${file.name}.` : 'Try a standard .mid file and import it again.',
    );
    return ok;
  }, [importMidiSessionFromController, publishNotice]);

  const keyboardShortcutHandler = useEffectEvent((event: KeyboardEvent) => {
    createKeyboardShortcutHandler({
      dispatch,
      isSettingsOpen: editorState.ui.isSettingsOpen,
      project,
      saveProject,
      setSuperSonicMode: (superSonicMode) => setPreferences((current) => ({ ...current, superSonicMode })),
      superSonicMode: preferences.superSonicMode,
      togglePlay,
      toggleRecording,
    })(event);
  });

  useEffect(() => {
    window.addEventListener('keydown', keyboardShortcutHandler);

    return () => {
      window.removeEventListener('keydown', keyboardShortcutHandler);
    };
  }, []);

  const handleSaveScoresheet = useCallback((name: string, options?: { replaceId?: string }) => {
    const next = saveScoresheetService(name, { project, ui: editorState.ui }, options ?? {});
    setScoresheets(next);
  }, [editorState.ui, project]);
  const handleLoadScoresheet = useCallback((id: string) => {
    const sheet = loadScoresheetService(id);
    if (!sheet) return;
    openSavedSession(sheet.session);
    // Restore the manual key override the user had at save time so
    // reopening a scoresheet picks up where the user left off. A
    // sheet saved without an override clears any current pin so the
    // session resumes auto detection.
    setManualKeyOverride(sheet.manualKeyOverride ?? null);
  }, [openSavedSession]);
  const handleRenameScoresheet = useCallback((id: string, name: string) => {
    setScoresheets(renameScoresheetService(id, name));
  }, []);
  const handleDeleteScoresheet = useCallback((id: string) => {
    setScoresheets(deleteScoresheetService(id));
  }, []);

  const {
    exportAudioMix,
    exportMidi,
    exportTrackStems,
    rerunBounceHistory,
  } = useMemo(() => createRenderController({
    currentProject: project,
    dispatchAppendBounceHistory: (entry) => dispatch({ type: 'APPEND_BOUNCE_HISTORY', entry }),
    loopRangeEndBeat,
    loopRangeStartBeat,
    notify: publishNotice,
    selectedArrangerClipId,
    setRenderState,
  }), [loopRangeEndBeat, loopRangeStartBeat, project, publishNotice, selectedArrangerClipId]);

  const actions = useMemo<AudioActions>(() => ({
    ...dispatchers,
    exportAudioMix,
    exportMidi,
    exportTrackStems,
    exportSession: exportSessionToFile,
    importMidiSession,
    importSession,
    initAudio,
    loadSessionTemplate,
    loadTranscribedSession,
    commitSession,
    newSession,
    previewTrack,
    auditionInstrumentNote,
    auditionPhrase,
    auditionTrackVoicePreset,
    saveScoresheet: handleSaveScoresheet,
    loadScoresheet: handleLoadScoresheet,
    renameScoresheet: handleRenameScoresheet,
    deleteScoresheet: handleDeleteScoresheet,
    rerunBounceHistory,
    restoreCheckpoint,
    saveCheckpoint,
    saveProject,
    exportTrainingCorpus,
    stop,
    requestDemoPlayback,
    togglePlay,
    toggleRecording,
    deleteCheckpoint,
    setMotionMode: (motionMode) => setPreferences((current) => ({ ...current, motionMode })),
    setCaptureAnalysisProfile: (analysisProfile) => setPreferences((current) => ({
      ...current,
      capture: {
        ...current.capture,
        analysisProfile,
      },
    })),
    setCaptureAutoPreviewMatch: (autoPreviewMatch) => setPreferences((current) => ({
      ...current,
      capture: {
        ...current.capture,
        autoPreviewMatch,
      },
    })),
    setCaptureKeepShelfBetweenTakes: (keepShelfBetweenTakes) => setPreferences((current) => ({
      ...current,
      capture: {
        ...current.capture,
        keepShelfBetweenTakes,
      },
    })),
    setCaptureLiveSuggestionCount: (liveSuggestionCount) => setPreferences((current) => ({
      ...current,
      capture: {
        ...current.capture,
        liveSuggestionCount,
      },
    })),
    setSettingsOpen: (open) => dispatch({ type: 'SET_SETTINGS_OPEN', open }),
    setUiSoundsEnabled: (uiSoundsEnabled) => setPreferences((current) => ({ ...current, uiSoundsEnabled })),
    setMidiInputEnabled: (midiInputEnabled) => setPreferences((current) => ({ ...current, midiInputEnabled })),
    setMidiRecordEnabled: (midiRecordEnabled) => setPreferences((current) => ({ ...current, midiRecordEnabled })),
    setStickyMobileTransport: (stickyMobileTransport) => setPreferences((current) => ({ ...current, stickyMobileTransport })),
    setAudioStabilityMode: (audioStabilityMode) => setPreferences((current) => ({ ...current, audioStabilityMode })),
    setSharedReverb: (sharedReverb) => setPreferences((current) => ({ ...current, sharedReverb })),
    setAccentColor: (accentColor) => setPreferences((current) => ({ ...current, accentColor })),
    setDensity: (density) => setPreferences((current) => ({ ...current, density })),
    setDefaultWorkspace: (defaultWorkspace) => setPreferences((current) => ({ ...current, defaultWorkspace })),
    resetStudioPreferences: () => setPreferences(DEFAULT_STUDIO_PREFERENCES),
    setSuperSonicMode: (superSonicMode) => setPreferences((current) => ({ ...current, superSonicMode })),
    setSuperSonicGuidanceBadges: (guidanceBadges) => setPreferences((current) => ({
      ...current,
      superSonic: {
        ...current.superSonic,
        guidanceBadges,
      },
    })),
    setSuperSonicWaveIntensity: (waveIntensity) => setPreferences((current) => ({
      ...current,
      superSonic: {
        ...current.superSonic,
        waveIntensity,
      },
    })),
  }), [
    dispatchers,
    deleteCheckpoint,
    dispatch,
    exportAudioMix,
    exportMidi,
    exportSessionToFile,
    exportTrackStems,
    exportTrainingCorpus,
    handleDeleteScoresheet,
    handleLoadScoresheet,
    handleRenameScoresheet,
    handleSaveScoresheet,
    importMidiSession,
    importSession,
    initAudio,
    loadSessionTemplate,
    loadTranscribedSession,
    commitSession,
    newSession,
    previewTrack,
    auditionInstrumentNote,
    auditionPhrase,
    auditionTrackVoicePreset,
    rerunBounceHistory,
    restoreCheckpoint,
    saveCheckpoint,
    saveProject,
    setPreferences,
    stop,
    requestDemoPlayback,
    togglePlay,
    toggleRecording,
  ]);

  const audioContextValue = useMemo<AudioContextType>(() => ({
    ...actions,
    activeView,
    arrangerClips,
    bpm: project.transport.bpm,
    bounceHistory: project.bounceHistory,
    canRedo: editorState.history.future.length > 0,
    canUndo: editorState.history.past.length > 0,
    countInActive,
    countInBars: project.transport.countInBars,
    countInBeatsRemaining,
    currentPattern: project.transport.currentPattern,
    currentSession,
    isInitialized,
    isPlaying,
    isRecording,
    isSettingsOpen: editorState.ui.isSettingsOpen,
    lastSavedAt,
    latestNotice,
    loopRangeEndBeat,
    loopRangeStartBeat,
    master: project.master,
    masterSnapshots: project.masterSnapshots,
    metronomeEnabled: project.transport.metronomeEnabled,
    motionMode: preferences.motionMode,
    capturePreferences: preferences.capture,
    accentColor: preferences.accentColor,
    density: preferences.density,
    defaultWorkspace: preferences.defaultWorkspace,
    superSonicMode: preferences.superSonicMode,
    superSonicPreferences: preferences.superSonic,
    patternCount: project.transport.patternCount,
    pinnedTrackIds,
    projectCheckpoints,
    scoresheets,
    projectName: project.metadata.name,
    renderState,
    trainingCorpusSummary,
    saveStatus,
    savedSongSections: project.savedSongSections,
    selectedArrangerClipId,
    selectedTrackId,
    songLengthInBeats,
    songMarkers,
    stepsPerPattern: project.transport.stepsPerPattern,
    tracks: project.tracks,
    trackSnapshots: project.trackSnapshots,
    transportMode: project.transport.mode,
    uiSoundsEnabled: preferences.uiSoundsEnabled,
    midiInputEnabled: preferences.midiInputEnabled,
    midiRecordEnabled: preferences.midiRecordEnabled,
    stickyMobileTransport: preferences.stickyMobileTransport,
    audioStabilityMode: preferences.audioStabilityMode,
    sharedReverb: preferences.sharedReverb,
  }), [
    actions,
    activeView,
    arrangerClips,
    countInActive,
    countInBeatsRemaining,
    currentSession,
    editorState.history.future.length,
    editorState.history.past.length,
    editorState.ui.isSettingsOpen,
    isInitialized,
    isPlaying,
    isRecording,
    lastSavedAt,
    latestNotice,
    loopRangeEndBeat,
    loopRangeStartBeat,
    pinnedTrackIds,
    preferences.accentColor,
    preferences.capture,
    preferences.defaultWorkspace,
    preferences.density,
    preferences.motionMode,
    preferences.superSonic,
    preferences.superSonicMode,
    preferences.uiSoundsEnabled,
    preferences.midiInputEnabled,
    preferences.midiRecordEnabled,
    preferences.stickyMobileTransport,
    preferences.audioStabilityMode,
    preferences.sharedReverb,
    project,
    projectCheckpoints,
    renderState,
    trainingCorpusSummary,
    saveStatus,
    scoresheets,
    selectedArrangerClipId,
    selectedTrackId,
    songLengthInBeats,
    songMarkers,
  ]);

  return (
    <PlaybackStepContext.Provider value={currentStep}>
      <AudioActionsContext.Provider value={actions}>
        <AudioContext.Provider value={audioContextValue}>
          {children}
        </AudioContext.Provider>
      </AudioActionsContext.Provider>
    </PlaybackStepContext.Provider>
  );
};
