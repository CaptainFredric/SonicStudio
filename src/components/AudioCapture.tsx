import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Check, ChevronDown, Download, Mic, Piano, Play, RotateCcw, SlidersHorizontal, Sparkles, Square, X } from 'lucide-react';

import { engine } from '../audio/ToneEngine';
import { useAudio } from '../context/AudioContext';
import { KeepRecordingPrompt } from './capture/KeepRecordingPrompt';
import { recordingFileName, SavedRecordings } from './capture/SavedRecordings';
import { Knob } from './Knob';
import {
  AudioRecorder,
  captureProfileToPitchThreshold,
  captureSuggestionControlsToTrackParams,
  captureSuggestionControlsToTrackSource,
  normalizeCaptureSuggestionControls,
  type CaptureSuggestion,
  type DetectedNoteCandidate,
  type LiveCaptureFrame,
  type RecordingResult,
} from '../services/audioRecording';
import {
  buildRecordedNotePreset,
  loadRecordedNotePresets,
  saveRecordedNotePreset,
  subscribeRecordedNotePresets,
  type RecordedNotePreset,
} from '../services/recordedNoteLibrary';
import { addRecordingLane, addSuggestedLane, applySuggestedVoice } from '../services/captureLanes';
import { buildRecordedInstrument } from '../services/recordingInstrument';
import { saveVocalTake } from '../services/vocalTakeLibrary';
import { getPitchCoachFeedback } from '../services/pitchCoach';
import { TrackIcon, getTrackPersonality } from '../utils/trackPersonality';
import { convertRecordingBlobToWav, downloadBlob } from '../utils/export';
import { recordingExtension } from '../utils/recordingFormat';
import {
  createTrack as createPreviewTrackModel,
  defaultNoteForTrack,
  getTrackVoicePresetDefinitions,
  type InstrumentType,
  type Track,
} from '../project/schema';
import type { CaptureAnalysisProfile, CapturePreferences } from '../project/preferences';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { microphoneErrorMessage } from '../services/microphoneError';

interface AudioCaptureProps {
  open: boolean;
  onClose: () => void;
  onNotify?: (
    tone: 'info' | 'success' | 'error',
    title: string,
    detail?: string,
  ) => void;
  /** Hand a recording to the transcriber. */
  onTranscribe?: (blob: Blob, name: string) => void;
}

interface PendingRecordedNote {
  clarity: number;
  confidence: number;
  name: string;
  note: string;
  noteCandidates: DetectedNoteCandidate[];
  pitchHz: number | null;
  suggestion: CaptureSuggestion;
}

interface StableCaptureTracker {
  bestFrame: LiveCaptureFrame;
  bestScore: number;
  committed: boolean;
  lastSeenAt: number;
  pitchHz: number;
  startedAt: number;
}

const WAVEFORM_OPTIONS = [
  { label: 'Sine', value: 'sine' },
  { label: 'Triangle', value: 'triangle' },
  { label: 'Saw', value: 'sawtooth' },
  { label: 'Square', value: 'square' },
] as const;

const FILTER_MODE_OPTIONS = [
  { label: 'Low', value: 'lowpass' },
  { label: 'Band', value: 'bandpass' },
  { label: 'High', value: 'highpass' },
] as const;
const PITCH_COACH_NOTE_OPTIONS = buildPitchCoachNoteOptions(6, 2);
const CAPTURE_MAX_DURATION_SECONDS = 12;

const cloneCaptureSuggestion = (suggestion: CaptureSuggestion): CaptureSuggestion => ({
  ...suggestion,
  controls: normalizeCaptureSuggestionControls(suggestion.controls),
});

const buildSuggestedRecordedNoteName = (note: string | null, suggestion: CaptureSuggestion | null) => {
  if (!note) {
    return 'Captured note';
  }

  return `${note} ${suggestion?.presetLabel ?? 'Captured note'}`.slice(0, 40);
};

const DEFAULT_RECORDING_NAME = 'Recording';

const CAPTURE_ANALYSIS_CONFIGS: Record<CaptureAnalysisProfile, {
  liveSuggestionClarity: [number, number];
  liveSuggestionDuration: [number, number];
  quietStable: { clarity: number; confidence: number; signal: number };
  stable: { clarity: number; confidence: number; signal: number };
}> = {
  quick: {
    liveSuggestionClarity: [0.18, 0.3],
    liveSuggestionDuration: [0.18, 0.42],
    quietStable: { clarity: 0.54, confidence: 0.66, signal: 0.042 },
    stable: { clarity: 0.4, confidence: 0.46, signal: 0.05 },
  },
  balanced: {
    liveSuggestionClarity: [0.22, 0.36],
    liveSuggestionDuration: [0.24, 0.56],
    quietStable: { clarity: 0.6, confidence: 0.72, signal: 0.045 },
    stable: { clarity: 0.44, confidence: 0.5, signal: 0.055 },
  },
  steady: {
    liveSuggestionClarity: [0.26, 0.44],
    liveSuggestionDuration: [0.3, 0.68],
    quietStable: { clarity: 0.68, confidence: 0.78, signal: 0.05 },
    stable: { clarity: 0.5, confidence: 0.56, signal: 0.065 },
  },
};

export const getStagedLiveSuggestions = (frame: LiveCaptureFrame | null, capturePreferences: CapturePreferences) => {
  if (!frame || frame.signalLevel < 0.04) {
    return [] as CaptureSuggestion[];
  }

  const profile = CAPTURE_ANALYSIS_CONFIGS[capturePreferences.analysisProfile];
  const suggestions = frame.suggestions
    .map(cloneCaptureSuggestion)
    .slice(0, capturePreferences.liveSuggestionCount);
  if (frame.durationSeconds < profile.liveSuggestionDuration[0] || frame.clarity < profile.liveSuggestionClarity[0]) {
    return suggestions.slice(0, 1);
  }

  if (frame.durationSeconds < profile.liveSuggestionDuration[1] || frame.clarity < profile.liveSuggestionClarity[1]) {
    return suggestions.slice(0, 2);
  }

  return suggestions;
};

const buildCapturePreviewTrack = (suggestion: CaptureSuggestion) => {
  const preset = suggestion.presetId
    ? getTrackVoicePresetDefinitions(suggestion.trackType).find((candidate) => candidate.id === suggestion.presetId) ?? null
    : null;

  return createPreviewTrackModel(suggestion.trackType, {
    id: `capture-preview-${suggestion.trackType}`,
    name: `Capture preview ${suggestion.trackType}`,
    params: {
      ...(preset?.params ?? {}),
      ...captureSuggestionControlsToTrackParams(suggestion.controls),
    },
    source: {
      ...(preset?.source ?? {}),
      ...captureSuggestionControlsToTrackSource(suggestion.controls),
    },
  });
};

const AudioCaptureContent = ({ onClose, onNotify, onTranscribe }: Omit<AudioCaptureProps, 'open'>) => {
  const {
    capturePreferences,
    commitSession,
    initAudio,
    selectedTrackId,
    tracks,
  } = useAudio();
  const captureDialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(true, captureDialogRef, { trap: true });
  const recorderRef = useRef<AudioRecorder | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const stableCaptureRef = useRef<StableCaptureTracker | null>(null);
  const [state, setState] = useState<'idle' | 'requesting' | 'recording' | 'analyzing' | 'ready' | 'error'>('idle');
  const [result, setResult] = useState<RecordingResult | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeNoteIndex, setActiveNoteIndex] = useState(0);
  const [liveFrame, setLiveFrame] = useState<LiveCaptureFrame | null>(null);
  const [pendingRecordedNote, setPendingRecordedNote] = useState<PendingRecordedNote | null>(null);
  const [captureNameDraft, setCaptureNameDraft] = useState('');
  const [recordedNoteLibrary, setRecordedNoteLibrary] = useState<RecordedNotePreset[]>(() => loadRecordedNotePresets());
  const [sessionRecordedNotes, setSessionRecordedNotes] = useState<RecordedNotePreset[]>([]);
  const [suggestions, setSuggestions] = useState<CaptureSuggestion[]>([]);
  const [vocalTakeNameDraft, setVocalTakeNameDraft] = useState('');
  const [vocalTakeMessage, setVocalTakeMessage] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [isSavingVocalTake, setIsSavingVocalTake] = useState(false);
  const [isExportingVocalTake, setIsExportingVocalTake] = useState(false);
  const [isTakeSaved, setIsTakeSaved] = useState(false);
  const [isConfirmingClose, setIsConfirmingClose] = useState(false);
  const [isBuildingInstrument, setIsBuildingInstrument] = useState(false);
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  const [recordingElapsedSeconds, setRecordingElapsedSeconds] = useState(0);
  const autoPreviewKeyRef = useRef<string | null>(null);
  const recordingRequestIdRef = useRef(0);
  const stopRecordingRef = useRef<(() => Promise<RecordingResult | null>) | null>(null);

  const selectedTrack = tracks.find((track) => track.id === selectedTrackId) ?? null;
  const defaultPitchCoachTarget = selectedTrack ? defaultNoteForTrack(selectedTrack) : 'C4';
  const pitchCoachSelectionKey = `${selectedTrack?.id ?? 'none'}:${defaultPitchCoachTarget}`;
  const [pitchCoachSelection, setPitchCoachSelection] = useState({
    key: pitchCoachSelectionKey,
    target: defaultPitchCoachTarget,
  });
  const pitchCoachTarget = pitchCoachSelection.key === pitchCoachSelectionKey
    ? pitchCoachSelection.target
    : defaultPitchCoachTarget;
  const setPitchCoachTarget = (target: string) => {
    setPitchCoachSelection({ key: pitchCoachSelectionKey, target });
  };
  const activeNoteCandidate = result?.noteCandidates[activeNoteIndex] ?? result?.noteCandidates[0] ?? null;
  const selectedDetectedNote = activeNoteCandidate?.note ?? result?.detectedNote ?? null;
  const pitchCoachFeedback = getPitchCoachFeedback({
    detectedNote: liveFrame?.detectedNote ?? selectedDetectedNote ?? pendingRecordedNote?.note ?? null,
    detectedPitchHz: liveFrame?.detectedPitchHz ?? result?.detectedPitchHz ?? pendingRecordedNote?.pitchHz ?? null,
    targetNote: pitchCoachTarget,
  });

  useEffect(() => subscribeRecordedNotePresets(setRecordedNoteLibrary), []);

  // A finished recording that is not in the library yet would be lost by
  // closing, so ask first. So would one that is still being made.
  const isSilent = Boolean(result && !result.analysisFailed && !(result.rmsDb > -60));
  const hasUnsavedRecording = state === 'recording'
    || (state === 'ready' && result !== null && !isTakeSaved && !isSilent);
  const requestClose = useCallback(() => {
    if (hasUnsavedRecording) setIsConfirmingClose(true);
    else onClose();
  }, [hasUnsavedRecording, onClose]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isConfirmingClose) setIsConfirmingClose(false);
      else requestClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isConfirmingClose, requestClose]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => () => {
    recordingRequestIdRef.current += 1;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    stableCaptureRef.current = null;
    audioElRef.current?.pause();
  }, []);

  useEffect(() => {
    if (state !== 'recording' || !liveFrame) {
      return;
    }

    const candidate = liveFrame.noteCandidates[0] ?? null;
    const tracker = stableCaptureRef.current;
    const now = Date.now();

    if (!isStableCaptureFrame(liveFrame)) {
      if (tracker && now - tracker.lastSeenAt > 260) {
        stableCaptureRef.current = null;
      }
      return;
    }

    if (tracker?.committed) {
      if (isPitchCompatible(tracker.pitchHz, liveFrame.detectedPitchHz ?? tracker.pitchHz)) {
        stableCaptureRef.current = {
          ...tracker,
          lastSeenAt: now,
          pitchHz: (tracker.pitchHz * 0.72) + ((liveFrame.detectedPitchHz ?? tracker.pitchHz) * 0.28),
        };
        return;
      }

      stableCaptureRef.current = {
        bestFrame: liveFrame,
        bestScore: scoreStableCaptureFrame(liveFrame),
        committed: false,
        lastSeenAt: now,
        pitchHz: liveFrame.detectedPitchHz ?? tracker.pitchHz,
        startedAt: now,
      };
      return;
    }

    if (!tracker || !isPitchCompatible(tracker.pitchHz, liveFrame.detectedPitchHz ?? tracker.pitchHz) || now - tracker.lastSeenAt > 260) {
      stableCaptureRef.current = {
        bestFrame: liveFrame,
        bestScore: scoreStableCaptureFrame(liveFrame),
        committed: false,
        lastSeenAt: now,
        pitchHz: liveFrame.detectedPitchHz ?? 0,
        startedAt: now,
      };
      return;
    }

    const nextTracker: StableCaptureTracker = {
      ...tracker,
      lastSeenAt: now,
      pitchHz: (tracker.pitchHz * 0.72) + ((liveFrame.detectedPitchHz ?? tracker.pitchHz) * 0.28),
    };
    const nextScore = scoreStableCaptureFrame(liveFrame);
    if (nextScore >= tracker.bestScore) {
      nextTracker.bestFrame = liveFrame;
      nextTracker.bestScore = nextScore;
    }

    if (!pendingRecordedNote && now - nextTracker.startedAt >= 340) {
      const nextDraft = buildPendingRecordedNote(nextTracker.bestFrame);
      if (nextDraft) {
        nextTracker.committed = true;
        setPendingRecordedNote(nextDraft);
        setCaptureNameDraft(nextDraft.name);
      }
    }

    stableCaptureRef.current = nextTracker;
    if (!candidate) {
      stableCaptureRef.current = null;
    }
  }, [liveFrame, pendingRecordedNote, state]);

  const startRecording = useCallback(async () => {
    setState('requesting');
    const recordingRequestId = recordingRequestIdRef.current + 1;
    recordingRequestIdRef.current = recordingRequestId;
    setError(null);
    setResult(null);
    setSuggestions([]);
    setActiveNoteIndex(0);
    setLiveFrame(null);
    setPendingRecordedNote(null);
    setCaptureNameDraft('');
    setVocalTakeNameDraft('');
    setVocalTakeMessage(null);
    setIsTakeSaved(false);
    setIsConfirmingClose(false);
    setCaptureNotice(null);
    setSessionRecordedNotes((current) => (
      capturePreferences.keepShelfBetweenTakes ? current : []
    ));
    stableCaptureRef.current = null;
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    const recorder = new AudioRecorder();
    // Let the chosen analysis profile steer how eagerly pitch is tracked.
    recorder.setPitchThreshold(captureProfileToPitchThreshold(capturePreferences.analysisProfile));
    recorder.onLiveUpdate((frame) => {
      if (recordingRequestId !== recordingRequestIdRef.current) {
        return;
      }
      setLiveFrame({
        ...frame,
        noteCandidates: [...frame.noteCandidates],
        suggestions: frame.suggestions.map(cloneCaptureSuggestion),
      });
    });
    recorder.onInterrupted(() => {
      if (recordingRequestId !== recordingRequestIdRef.current) return;
      setCaptureNotice('The microphone disconnected. Everything up to that point was kept.');
      void stopRecordingRef.current?.();
    });
    if (!recorder.isSupported()) {
      setError('Recording is not available in this browser. Try Chrome, Firefox, or Safari on macOS.');
      setState('error');
      return;
    }
    try {
      await recorder.start();
      if (recordingRequestId !== recordingRequestIdRef.current) {
        recorder.cancel();
        return;
      }
      recorderRef.current = recorder;
      setRecordingStartedAt(Date.now());
      setRecordingElapsedSeconds(0);
      setState('recording');
    } catch (err) {
      if (recordingRequestId !== recordingRequestIdRef.current) return;
      recorder.cancel();
      setError(microphoneErrorMessage(err));
      setState('error');
    }
  }, [capturePreferences.analysisProfile, capturePreferences.keepShelfBetweenTakes, previewUrl]);

  const stopRecording = useCallback(async (): Promise<RecordingResult | null> => {
    const recorder = recorderRef.current;
    if (!recorder) return null;
    recorderRef.current = null;
    const recordingRequestId = recordingRequestIdRef.current;
    setState('analyzing');
    setRecordingStartedAt(null);
    try {
      const next = await recorder.stop();
      if (recordingRequestId !== recordingRequestIdRef.current) {
        return null;
      }
      const url = URL.createObjectURL(next.blob);
      setPreviewUrl(url);
      setResult(next);
      setSuggestions(next.suggestions.map(cloneCaptureSuggestion));
      setActiveNoteIndex(0);
      setVocalTakeNameDraft(DEFAULT_RECORDING_NAME);
      setVocalTakeMessage(null);
      setCaptureNameDraft('');
      setLiveFrame(null);
      setState('ready');
      return next;
    } catch (err) {
      if (recordingRequestId === recordingRequestIdRef.current) {
        setError(err instanceof Error ? err.message : 'Recording failed.');
        setState('error');
      }
      return null;
    }
  }, []);
  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  }, [stopRecording]);

  const cancel = useCallback(() => {
    recordingRequestIdRef.current += 1;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    stableCaptureRef.current = null;
    setState('idle');
    setRecordingStartedAt(null);
    setRecordingElapsedSeconds(0);
    setResult(null);
    setLiveFrame(null);
    setSuggestions([]);
    setActiveNoteIndex(0);
    setPendingRecordedNote(null);
    setCaptureNameDraft('');
    setVocalTakeNameDraft('');
    setVocalTakeMessage(null);
    setCaptureNotice(null);
    setSessionRecordedNotes((current) => (
      capturePreferences.keepShelfBetweenTakes ? current : []
    ));
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setError(null);
  }, [capturePreferences.keepShelfBetweenTakes, previewUrl]);

  useEffect(() => {
    if (state !== 'recording' || !recordingStartedAt) {
      return undefined;
    }

    const intervalId = window.setInterval(() => {
      const elapsed = (Date.now() - recordingStartedAt) / 1000;
      setRecordingElapsedSeconds(elapsed);

      if (elapsed >= CAPTURE_MAX_DURATION_SECONDS && recorderRef.current) {
        void stopRecording();
      }
    }, 120);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [recordingStartedAt, state, stopRecording]);

  const queueNextRecordedNote = useCallback(() => {
    stableCaptureRef.current = null;
    setPendingRecordedNote(null);
    setCaptureNameDraft('');
  }, []);

  const savePendingRecordedNote = useCallback(() => {
    if (!pendingRecordedNote) {
      return;
    }

    const nextPreset = buildRecordedNotePreset({
      clarity: pendingRecordedNote.clarity,
      confidence: pendingRecordedNote.confidence,
      name: captureNameDraft || pendingRecordedNote.name,
      note: pendingRecordedNote.note,
      pitchHz: pendingRecordedNote.pitchHz,
      suggestion: pendingRecordedNote.suggestion,
    });
    const nextLibrary = saveRecordedNotePreset(nextPreset);

    setRecordedNoteLibrary(nextLibrary);
    setSessionRecordedNotes((current) => [nextPreset, ...current.filter((entry) => entry.id !== nextPreset.id)]);
    setCaptureNotice(`${nextPreset.name} saved to captured notes.`);
    setPendingRecordedNote(null);
    setCaptureNameDraft('');
  }, [captureNameDraft, pendingRecordedNote]);

  const saveSuggestedRecordedNote = useCallback((suggestion: CaptureSuggestion) => {
    const detectedNote = selectedDetectedNote ?? suggestion.note;
    if (!detectedNote) {
      return;
    }

    const nextPreset = buildRecordedNotePreset({
      clarity: result?.clarity ?? liveFrame?.clarity ?? pendingRecordedNote?.clarity ?? 0,
      confidence: activeNoteCandidate?.confidence ?? suggestion.confidence,
      name: captureNameDraft || buildSuggestedRecordedNoteName(detectedNote, suggestion),
      note: detectedNote,
      pitchHz: activeNoteCandidate?.pitchHz ?? result?.detectedPitchHz ?? liveFrame?.detectedPitchHz ?? pendingRecordedNote?.pitchHz ?? null,
      suggestion,
    });
    const nextLibrary = saveRecordedNotePreset(nextPreset);

    setRecordedNoteLibrary(nextLibrary);
    setSessionRecordedNotes((current) => [nextPreset, ...current.filter((entry) => entry.id !== nextPreset.id)]);
    setCaptureNotice(`${nextPreset.name} saved to captured notes.`);
  }, [activeNoteCandidate, captureNameDraft, liveFrame, pendingRecordedNote, result, selectedDetectedNote]);

  const createSuggestedTrack = (suggestion: CaptureSuggestion) => {
    commitSession((session) => addSuggestedLane(session, suggestion, selectedDetectedNote));
    onNotify?.('success', `New ${suggestion.trackType} lane`, 'It plays a synth voice like your sound.');
    void keepThenClose();
  };

  const applyToTrack = (suggestion: CaptureSuggestion, track: Track) => {
    commitSession((session) => applySuggestedVoice(session, track.id, suggestion));
    onNotify?.('success', `${track.name} has a new voice`, 'Its notes were not changed.');
    void keepThenClose();
  };

  const auditionSuggestion = useCallback(async (suggestion: CaptureSuggestion) => {
    await initAudio();
    const previewTrack = buildCapturePreviewTrack(suggestion);
    const previewNote = selectedDetectedNote ?? suggestion.note ?? defaultNoteForTrack(previewTrack);
    engine.previewTrack(previewTrack, previewNote);
  }, [initAudio, selectedDetectedNote]);

  // Use a clear reference tone so pitch comparison stays independent of the
  // suggested instrument, its samples, and its effects.
  const playDetectedNote = useCallback(async (note: string) => {
    try {
      await initAudio();
      engine.previewReferenceNote(note);
    } catch {
      setError('Could not play the reference note. Try enabling audio with the Play button, then retry.');
    }
  }, [initAudio]);

  useEffect(() => {
    if (!capturePreferences.autoPreviewMatch || state !== 'ready' || suggestions.length === 0) {
      autoPreviewKeyRef.current = null;
      return;
    }

    const topSuggestion = suggestions[0];
    const previewKey = `${previewUrl ?? 'no-preview'}:${topSuggestion.trackType}:${selectedDetectedNote ?? topSuggestion.note ?? 'none'}`;
    if (autoPreviewKeyRef.current === previewKey) {
      return;
    }

    autoPreviewKeyRef.current = previewKey;
    void auditionSuggestion(topSuggestion);
  }, [auditionSuggestion, capturePreferences.autoPreviewMatch, previewUrl, selectedDetectedNote, state, suggestions]);

  const takeName = vocalTakeNameDraft.trim()
    || DEFAULT_RECORDING_NAME;

  const exportRecordingAsWav = async () => {
    if (!result) return;
    setVocalTakeMessage(null);
    setIsExportingVocalTake(true);
    try {
      downloadBlob(await convertRecordingBlobToWav(result.blob), recordingFileName(takeName, 'audio/wav'));
    } catch (err) {
      setVocalTakeMessage(err instanceof Error ? err.message : 'Could not export this recording as WAV.');
    } finally {
      setIsExportingVocalTake(false);
    }
  };

  const keepRecording = async (recording: RecordingResult | null = result): Promise<boolean> => {
    if (!recording) return false;
    if (isTakeSaved) return true;
    setVocalTakeMessage(null);
    setIsSavingVocalTake(true);
    try {
      // If the browser cannot convert its own recording, keep it as recorded.
      const blob = await convertRecordingBlobToWav(recording.blob).catch(() => recording.blob);
      await saveVocalTake({
        blob,
        clarity: recording.clarity,
        durationSeconds: recording.durationSeconds,
        name: vocalTakeNameDraft.trim() || DEFAULT_RECORDING_NAME,
        note: selectedDetectedNote ?? recording.detectedNote,
      });
      setIsTakeSaved(true);
      return true;
    } catch (err) {
      setVocalTakeMessage(err instanceof Error ? err.message : 'Could not save this recording. Download it to be safe.');
      return false;
    } finally {
      setIsSavingVocalTake(false);
    }
  };

  // Using a recording keeps the original. If it cannot be stored, stay open
  // with the recording still here rather than closing over the only copy.
  const keepThenClose = async (next?: () => void) => {
    if (await keepRecording()) {
      onClose();
      next?.();
    }
  };

  const playAsInstrument = async (blob: Blob, name: string) => {
    setVocalTakeMessage(null);
    setIsBuildingInstrument(true);
    try {
      const instrument = await buildRecordedInstrument(blob);
      commitSession((session) => addRecordingLane(session, instrument, name));
      onNotify?.(
        'success',
        `${name} is now an instrument`,
        [
          instrument.rootNote ? `Tuned from ${instrument.rootNote}.` : 'No clear pitch was heard, so every note plays it unchanged.',
          instrument.shortened ? 'The lane uses the first 6 seconds.' : '',
        ].filter(Boolean).join(' '),
      );
      return true;
    } catch (err) {
      setVocalTakeMessage(err instanceof Error ? err.message : 'Could not turn that recording into an instrument.');
      return false;
    } finally {
      setIsBuildingInstrument(false);
    }
  };

  const keepAndClose = async () => {
    const recording = state === 'recording' ? await stopRecording() : result;
    if (await keepRecording(recording)) onClose();
    else setIsConfirmingClose(false);
  };

  const liveSuggestions = getStagedLiveSuggestions(liveFrame, capturePreferences);
  const visibleSuggestions = suggestions.slice(0, capturePreferences.liveSuggestionCount);
  const saveableDetectedNote = selectedDetectedNote ?? liveFrame?.noteCandidates[0]?.note ?? pendingRecordedNote?.note ?? null;
  const captureNamePlaceholder = buildSuggestedRecordedNoteName(
    saveableDetectedNote,
    visibleSuggestions[0] ?? liveSuggestions[0] ?? pendingRecordedNote?.suggestion ?? null,
  );
  const rankedSuggestionCount = visibleSuggestions.length;
  const liveCaptureHint = liveFrame
    ? describeCaptureHint(liveFrame.durationSeconds, liveFrame.transientDensity, liveFrame.clarity)
    : null;
  const resultCaptureHint = result
    ? describeCaptureHint(result.durationSeconds, result.transientDensity, result.clarity)
    : null;
  const recentRecordedLibrary = recordedNoteLibrary.slice(0, 4);
  const isBusy = isSavingVocalTake || isBuildingInstrument;
  const recordingRemainingSeconds = Math.max(0, CAPTURE_MAX_DURATION_SECONDS - recordingElapsedSeconds);
  const recordingProgress = Math.min(1, recordingElapsedSeconds / CAPTURE_MAX_DURATION_SECONDS);
  const shouldShowRetryHint = Boolean(result && !isSilent && !result.analysisFailed && result.clarity < 0.42);

  return (
    <div
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(4,7,11,0.72)] p-4 backdrop-blur-sm"
      aria-label="Record a sound"
      onClick={requestClose}
      role="dialog"
    >
      <div
        ref={captureDialogRef}
        className="surface-panel-strong flex max-h-[94vh] w-[min(1040px,98vw)] flex-col overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.52)]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="shrink-0 border-b border-[var(--border-soft)] px-4 py-4 sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[var(--accent)]">
                <Mic className="h-4 w-4" />
                <span className="section-label text-[var(--accent)]">Record a sound</span>
              </div>
              <p className="mt-1.5 max-w-[68ch] text-[13px] leading-5 text-[var(--text-secondary)]">
                Up to {CAPTURE_MAX_DURATION_SECONDS} seconds, kept on this device. For a longer melody, use Transcribe.
              </p>
            </div>
            <button
              aria-label="Close audio capture"
              className="ghost-icon-button flex h-9 w-9 shrink-0 items-center justify-center"
              onClick={requestClose}
              type="button"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="grid gap-3">
          <section className="surface-panel-strong p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="section-label">Record</div>
                <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                  {state === 'idle' && 'One note, one hit, or a short phrase.'}
                  {state === 'recording' && `Recording. Stops by itself in ${Math.ceil(recordingRemainingSeconds)}s.`}
                  {state === 'analyzing' && 'Reading the pitch and tone…'}
                  {state === 'requesting' && 'Allow the microphone in your browser to begin.'}
                  {state === 'ready' && (isSilent ? 'No sound was picked up. Check which microphone is selected, then record again.' : 'Recorded.')}
                  {state === 'error' && (error ?? 'Something went wrong.')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {state === 'idle' || state === 'error' ? (
                  <button
                    className="control-chip flex items-center gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--danger)]"
                    onClick={startRecording}
                    type="button"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Record
                  </button>
                ) : null}
                {state === 'recording' ? (
                  <button
                    className="control-chip flex items-center gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
                    data-active="true"
                    onClick={stopRecording}
                    type="button"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Stop
                  </button>
                ) : null}
                {state === 'analyzing' || state === 'requesting' ? (
                  <button
                    className="control-chip flex items-center gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] opacity-60"
                    disabled
                    type="button"
                  >
                    {state === 'requesting' ? 'Waiting for microphone…' : 'Analyzing...'}
                  </button>
                ) : null}
                {state === 'requesting' ? (
                  <button className="control-chip px-4 py-2 text-[11px] font-semibold" onClick={cancel} type="button">
                    Cancel
                  </button>
                ) : null}
                {state === 'ready' ? (
                  <button
                    className="control-chip flex items-center gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
                    onClick={cancel}
                    type="button"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {hasUnsavedRecording ? 'Discard and record again' : 'Record again'}
                  </button>
                ) : null}
              </div>
            </div>

            {state === 'recording' ? (
              <div className="mt-3">
                <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-[rgba(255,255,255,0.08)]">
                  <div
                    className="h-full rounded-[2px] bg-[linear-gradient(90deg,rgba(248,113,113,0.84),rgba(114,217,255,0.88))] transition-[width] duration-100"
                    style={{ width: `${Math.max(2, recordingProgress * 100)}%` }}
                  />
                </div>
              </div>
            ) : null}

            {captureNotice ? (
              <div className="mt-3 flex items-center gap-2 rounded-[2px] border border-[rgba(34,197,94,0.24)] bg-[rgba(34,197,94,0.07)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <Check className="h-3.5 w-3.5 shrink-0 text-[rgb(134,239,172)]" />
                {captureNotice}
              </div>
            ) : null}

            {state === 'ready' && shouldShowRetryHint ? (
              <div className="mt-3 rounded-[2px] border border-[rgba(245,158,11,0.3)] bg-[rgba(245,158,11,0.08)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                The pitch wavered, so the note below may be off. A steadier, closer take reads better.
              </div>
            ) : null}

            {state === 'recording' && (
              <div className="mt-4 grid gap-3 xl:grid-cols-[minmax(0,1fr)_280px]">
                <section className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.34)] px-4 py-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="section-label">Live meter</div>
                      <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                        While you record, SonicStudio is tracking the level, pitch, and likely lane matches.
                      </div>
                    </div>
                    <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--accent)]">
                      {liveFrame ? `${Math.round(liveFrame.signalLevel * 100)}%` : '0%'}
                    </span>
                  </div>

                  <div className="mt-4 h-3 w-full overflow-hidden rounded-[2px] bg-[rgba(255,255,255,0.06)]">
                    <div
                      className="h-full rounded-[2px] bg-[linear-gradient(90deg,rgba(114,217,255,0.28),rgba(114,217,255,0.95))] transition-[width] duration-100"
                      style={{ width: `${Math.max(4, (liveFrame?.signalLevel ?? 0) * 100)}%` }}
                    />
                  </div>

                  <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Current note</div>
                      <div className="mt-2 text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                        {liveFrame?.detectedNote ?? 'Listening...'}
                      </div>
                      <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                        {liveFrame?.detectedPitchHz
                          ? `${liveFrame.detectedPitchHz.toFixed(1)} Hz · ${Math.round(liveFrame.clarity * 100)}% clarity`
                          : 'No steady pitch yet. Try holding the note a little longer.'}
                      </div>

                      {liveFrame && liveFrame.noteCandidates.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {liveFrame.noteCandidates.map((candidate) => (
                            <span
                              className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]"
                              key={`${candidate.note}-${candidate.midi}`}
                            >
                              {candidate.note} · {Math.round(candidate.confidence * 100)}%
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3">
                      <div className="section-label">Live read</div>
                      <div className="mt-3 grid gap-2 text-[12px] leading-5">
                        <Detail label="Level" value={liveFrame ? `${Math.round(liveFrame.signalLevel * 100)}%` : '0%'} />
                        <Detail label="Brightness" value={liveFrame ? `${Math.round(liveFrame.brightness * 100)}%` : '...'} />
                        <Detail label="Clarity" value={liveFrame ? `${Math.round(liveFrame.clarity * 100)}%` : '...'} />
                        <Detail label="Attack" value={liveFrame ? describeAttack(liveFrame.transientDensity) : '...'} />
                        <Detail label="Pitch" value={liveFrame?.detectedPitchHz ? `${liveFrame.detectedPitchHz.toFixed(1)} Hz` : '...'} />
                      </div>
                      <div className="mt-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                        {liveFrame
                          ? describeTimingFit(liveFrame.durationSeconds, liveFrame.transientDensity)
                          : 'Hold the sound for a moment and the attack readout will settle in.'}
                      </div>
                      {liveCaptureHint && (
                        <div className="mt-3 rounded-[2px] border border-[rgba(245,158,11,0.28)] bg-[rgba(245,158,11,0.08)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                          {liveCaptureHint}
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                <div className="grid gap-3">
                  <PitchCoachCard
                    feedback={pitchCoachFeedback}
                    helperText={selectedTrack ? `Target defaults to ${selectedTrack.name}. Change it if you are practicing against a different note.` : 'Pick the note you want to match, then sing or play into the mic.'}
                    onTargetChange={setPitchCoachTarget}
                    targetNote={pitchCoachTarget}
                  />

                  <section className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.34)] px-4 py-4">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                      <span className="section-label">Live lane matches</span>
                    </div>
                    <div className="mt-3 grid gap-2">
                      {liveSuggestions.map((suggestion, index) => (
                        <div
                          className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3"
                          key={`${suggestion.trackType}-${index}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <SuggestionBadge type={suggestion.trackType} />
                            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--accent)]">
                              {Math.round(suggestion.confidence * 100)}%
                            </span>
                          </div>
                          <div className="mt-2 text-[12px] font-medium text-[var(--text-primary)]">{suggestion.presetLabel}</div>
                          <div className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">{suggestion.reason}</div>
                        </div>
                      ))}

                      {liveFrame && liveSuggestions.length > 0 && liveSuggestions.length < 3 && (
                        <div className="rounded-[2px] border border-[rgba(114,217,255,0.2)] bg-[rgba(114,217,255,0.06)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                          {liveSuggestions.length === 1
                            ? 'Closest immediate match is up. Keep the sound steady a little longer and the alternate options will appear.'
                            : 'The first alternatives are in. Hold the sound a touch longer if you want the third option to settle too.'}
                        </div>
                      )}

                      {!liveFrame && (
                        <div className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                          Start recording to watch the note and lane matches settle in.
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.34)] px-4 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="section-label">Captured note shelf</div>
                        <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                          Once a note is steady enough, it lands here so you can name it, save it, and keep listening for the next one.
                        </div>
                      </div>
                      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                        Library {recordedNoteLibrary.length}
                      </span>
                    </div>

                    {pendingRecordedNote ? (
                      <PendingRecordedNoteCard
                        captureNameDraft={captureNameDraft}
                        isRecording={state === 'recording'}
                        onNameChange={setCaptureNameDraft}
                        onNextNote={queueNextRecordedNote}
                        onSave={savePendingRecordedNote}
                        pendingRecordedNote={pendingRecordedNote}
                      />
                    ) : (
                      <div className="mt-3 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                        Hold a pitch until the note and clarity settle. Small fluctuations can still land a capture now, and this shelf will {capturePreferences.keepShelfBetweenTakes ? 'stay in place between takes.' : 'reset when you start the next take.'}
                      </div>
                    )}

                    {sessionRecordedNotes.length > 0 && (
                      <div className="mt-3 grid gap-2">
                        {sessionRecordedNotes.map((savedNote) => (
                          <div key={savedNote.id}>
                            <SavedRecordedNoteCard savedNote={savedNote} />
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              </div>
            )}
          </section>

          {result && previewUrl && !isSilent && (
            <section aria-label="Your recording" className="surface-panel-strong p-4">
              <div className="flex flex-wrap items-end gap-3">
                <label className="grid min-w-[200px] flex-1 gap-1.5">
                  <span className="section-label">Your recording</span>
                  <input
                    aria-label="Recording name"
                    className="control-field h-10 px-3 text-sm"
                    disabled={isTakeSaved}
                    maxLength={60}
                    onChange={(event) => setVocalTakeNameDraft(event.target.value)}
                    placeholder={DEFAULT_RECORDING_NAME}
                    value={vocalTakeNameDraft}
                  />
                </label>
                <audio ref={audioElRef} className="h-10 min-w-[240px] flex-[2]" controls src={previewUrl} />
              </div>
              {result.analysisFailed ? (
                <p className="mt-3 text-[12px] leading-5 text-[var(--text-secondary)]">
                  The recording is fine, but its pitch could not be read. You can still play it, keep it, or download it.
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  className="control-chip flex min-h-10 items-center gap-2 px-4 py-2 text-[12px] font-semibold"
                  data-active="true"
                  disabled={isBusy}
                  onClick={() => {
                    void playAsInstrument(result.blob, takeName).then((done) => (done ? keepThenClose() : undefined));
                  }}
                  title="Adds a lane that plays this recording at any pitch"
                  type="button"
                >
                  <Piano className="h-4 w-4" />
                  {isBuildingInstrument ? 'Preparing…' : 'Play it as an instrument'}
                </button>
                {onTranscribe ? (
                  <button
                    className="control-chip flex min-h-10 items-center gap-2 px-4 py-2 text-[12px] font-semibold"
                    disabled={isBusy}
                    onClick={() => void keepThenClose(() => onTranscribe(result.blob, takeName))}
                    title="Turns the melody you recorded into editable notes"
                    type="button"
                  >
                    <AudioWaveform className="h-4 w-4" />
                    Write down its melody
                  </button>
                ) : null}
                <button
                  className="control-chip flex min-h-10 items-center gap-2 px-4 py-2 text-[12px] font-semibold"
                  disabled={isBusy || isTakeSaved}
                  onClick={() => void keepRecording()}
                  type="button"
                >
                  <Check className="h-4 w-4" />
                  {isTakeSaved ? 'Kept' : isSavingVocalTake ? 'Saving…' : 'Keep for later'}
                </button>
                <button
                  className="control-chip flex min-h-10 items-center gap-2 px-3 py-2 text-[12px]"
                  onClick={() => downloadBlob(result.blob, recordingFileName(takeName, result.blob.type))}
                  type="button"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download .{recordingExtension(result.blob.type)}
                </button>
                <button
                  className="control-chip flex min-h-10 items-center gap-2 px-3 py-2 text-[12px]"
                  disabled={isExportingVocalTake}
                  onClick={() => void exportRecordingAsWav()}
                  type="button"
                >
                  <Download className="h-3.5 w-3.5" />
                  {isExportingVocalTake ? 'Converting…' : 'Download .wav'}
                </button>
              </div>
            </section>
          )}

          {vocalTakeMessage ? (
            <p className="rounded-[2px] border border-[var(--warning)] px-3 py-2 text-[12px] leading-5 text-[var(--text-primary)]" role="alert">
              {vocalTakeMessage}
            </p>
          ) : null}

          {result && previewUrl && !isSilent && !result.analysisFailed && (
            <section className="surface-panel-strong p-4">
              <div className="grid gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
                <div className="grid gap-4">
                  <div>
                    <div className="section-label">What we heard</div>
                    <div className="mt-3 grid gap-2 text-[12px] leading-5">
                      <Detail label="Duration" value={`${result.durationSeconds.toFixed(2)}s`} />
                      <Detail label="Loudness" value={Number.isFinite(result.rmsDb) ? `${result.rmsDb.toFixed(1)} dB` : 'No signal'} />
                      <Detail label="Pitch" value={result.detectedPitchHz ? `${result.detectedPitchHz.toFixed(1)} Hz` : 'Not pitched'} />
                      <Detail label="Clarity" value={`${Math.round(result.clarity * 100)}%`} />
                      <Detail label="Brightness" value={`${Math.round(result.brightness * 100)}%`} />
                      <Detail label="Attack" value={describeAttack(result.transientDensity)} />
                    </div>
                    {resultCaptureHint && (
                      <div className="mt-3 rounded-[2px] border border-[rgba(245,158,11,0.28)] bg-[rgba(245,158,11,0.08)] px-3 py-3 text-[11px] leading-5 text-[var(--text-secondary)]">
                        <div className="section-label text-[var(--warning)]">Capture hint</div>
                        <div className="mt-2">{resultCaptureHint}</div>
                      </div>
                    )}
                    <div className="mt-3">
                      <details>
                        <summary className="cursor-pointer text-[12px] text-[var(--text-secondary)]">Check it against a target note</summary>
                        <div className="mt-2">
                      <PitchCoachCard
                        feedback={pitchCoachFeedback}
                        helperText="Use the same target to compare your take after recording."
                        onTargetChange={setPitchCoachTarget}
                        targetNote={pitchCoachTarget}
                      />
                        </div>
                      </details>
                    </div>
                  </div>

                  {result.noteCandidates.length > 0 && (
                    <div className="border-t border-[var(--border-soft)] pt-4">
                      <div className="section-label">Choose pitch · tap to hear</div>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        {result.noteCandidates.map((candidate, index) => (
                          <button
                            className="flex items-center justify-between gap-3 border px-3 py-2 text-left transition-colors"
                            data-active={activeNoteCandidate?.note === candidate.note}
                            key={`${candidate.note}-${candidate.midi}`}
                            onClick={() => { setActiveNoteIndex(index); void playDetectedNote(candidate.note); }}
                            style={{
                              background: activeNoteIndex === index ? 'rgba(114, 217, 255, 0.08)' : 'rgba(255,255,255,0.02)',
                              borderColor: activeNoteIndex === index ? 'rgba(114, 217, 255, 0.28)' : 'var(--border-soft)',
                              borderRadius: '2px',
                            }}
                            title={`Play ${candidate.note}`}
                            type="button"
                          >
                            <div className="flex items-center gap-2.5">
                              <Play className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                              <div>
                                <div className="font-mono text-[12px] text-[var(--text-primary)]">{candidate.note}</div>
                              </div>
                            </div>
                            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--accent)]">
                              {Math.round(candidate.confidence * 100)}%
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {(sessionRecordedNotes.length > 0 || pendingRecordedNote) && (
                    <div className="border-t border-[var(--border-soft)] pt-4">
                      <div className="section-label">Recorded note shelf</div>
                      <p className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                        Notes saved during this pass stay here after you stop. They also land in captured notes for recall from Piano roll.
                      </p>
                      {pendingRecordedNote && (
                        <PendingRecordedNoteCard
                          captureNameDraft={captureNameDraft}
                          isRecording={false}
                          onNameChange={setCaptureNameDraft}
                          onNextNote={undefined}
                          onSave={savePendingRecordedNote}
                          pendingRecordedNote={pendingRecordedNote}
                        />
                      )}
                      {sessionRecordedNotes.length > 0 && (
                        <div className="mt-3 grid gap-2">
                          {sessionRecordedNotes.map((savedNote) => (
                            <div key={savedNote.id}>
                              <SavedRecordedNoteCard savedNote={savedNote} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="min-w-0 border-t border-[var(--border-soft)] pt-4 xl:border-t-0 xl:border-l xl:pl-4 xl:pt-0">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                    <h3 className="section-label">Synth voices like it</h3>
                  </div>
                  <p className="mt-2 text-[12px] leading-5 text-[var(--text-secondary)]">
                    These imitate your sound with a synth. They do not contain your recording.
                  </p>

                  {saveableDetectedNote && (
                    <div className="mt-3 rounded-[2px] border border-[rgba(114,217,255,0.2)] bg-[rgba(114,217,255,0.05)] px-3 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="section-label">Store this capture</div>
                          <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                            Name the detected note once, then save any option below with its own voice settings. Saved notes show up later in Piano roll.
                          </div>
                        </div>
                        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--accent-strong)]">
                          {saveableDetectedNote}
                        </span>
                      </div>
                      <label className="mt-3 grid gap-2">
                        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Saved name</span>
                        <input
                          className="control-field h-10 px-3 text-sm"
                          onChange={(event) => setCaptureNameDraft(event.target.value)}
                          placeholder={captureNamePlaceholder}
                          value={captureNameDraft}
                        />
                      </label>
                    </div>
                  )}

                  <div className="mt-4 grid gap-3">
                    {visibleSuggestions.map((suggestion, index) => {
                      const matchingTracks = tracks.filter((track) => track.type === suggestion.trackType);
                      const rankLabel = index === 0 ? 'Best match' : index === 1 ? 'Also try' : 'Another option';

                      return (
                        <div key={`${suggestion.trackType}-${index}`}>
                          <SuggestionCard
                            activeNote={selectedDetectedNote}
                            matchingTracks={matchingTracks}
                            onApplyToTrack={(track) => applyToTrack(suggestion, track)}
                            selectedTrackId={selectedTrackId}
                            onAudition={() => void auditionSuggestion(suggestion)}
                            onCreateTrack={() => createSuggestedTrack(suggestion)}
                            onSaveNote={saveableDetectedNote ? () => saveSuggestedRecordedNote(suggestion) : undefined}
                            onUpdateControls={(updates) => {
                              setSuggestions((current) => current.map((entry, suggestionIndex) => (
                                suggestionIndex === index
                                  ? { ...entry, controls: { ...entry.controls, ...updates } }
                                  : entry
                              )));
                            }}
                            rankLabel={rankLabel}
                            suggestion={suggestion}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {rankedSuggestionCount === 0 && (
                    <div className="mt-4 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-4 py-4 text-[12px] leading-5 text-[var(--text-secondary)]">
                      No good matches yet. Try a cleaner, longer sound or hold one note steady.
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}

          {state !== 'recording' ? (
            <div className="surface-panel-strong p-4">
              <SavedRecordings
                disabled={isBusy || state === 'requesting' || state === 'analyzing'}
                onPlayAsInstrument={async (blob, name) => {
                  if (await playAsInstrument(blob, name)) requestClose();
                }}
                onTranscribe={(blob, name) => void (hasUnsavedRecording
                  ? keepThenClose(() => onTranscribe?.(blob, name))
                  : (onClose(), onTranscribe?.(blob, name)))}
              />
            </div>
          ) : null}

          <details className="group rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.018)]">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div>
                <div className="section-label">Saved notes</div>
                <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">Single pitches you captured, also listed in the piano roll</div>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                <span>{recordedNoteLibrary.length}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[var(--accent)] transition-transform group-open:rotate-180" />
              </div>
            </summary>
            <div className="border-t border-[var(--border-soft)] p-4">
              <section className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.28)] p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="section-label">Recent notes</div>
                  <span className="font-mono text-[9px] text-[var(--text-tertiary)]">Piano roll</span>
                </div>
                {recentRecordedLibrary.length > 0 ? (
                  <div className="mt-3 grid gap-2">
                    {recentRecordedLibrary.map((savedNote) => (
                      <div className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-2" key={savedNote.id}>
                        <div className="text-[12px] font-medium text-[var(--text-primary)]">{savedNote.name}</div>
                        <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">
                          {savedNote.note} · {savedNote.trackType} · {Math.round(savedNote.clarity * 100)}% clarity
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-3 text-[11px] leading-5 text-[var(--text-secondary)]">No saved notes yet. A captured note appears here after you save any lane match.</div>
                )}
              </section>
            </div>
          </details>

        </div>
      </div>
      {isConfirmingClose ? (
        <KeepRecordingPrompt
          isSaving={isSavingVocalTake || state === 'analyzing'}
          onDiscard={onClose}
          onKeep={() => void keepAndClose()}
          onStay={() => setIsConfirmingClose(false)}
        />
      ) : null}
      </div>
    </div>
  );
};

export const AudioCapture = ({ open, ...props }: AudioCaptureProps) => (
  open ? <AudioCaptureContent {...props} /> : null
);


const Detail = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-center justify-between gap-3">
    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">{label}</span>
    <span className="text-[var(--text-primary)]">{value}</span>
  </div>
);

const PitchCoachCard = ({
  feedback,
  helperText,
  onTargetChange,
  targetNote,
}: {
  feedback: ReturnType<typeof getPitchCoachFeedback>;
  helperText: string;
  onTargetChange: (value: string) => void;
  targetNote: string;
}) => {
  const toneStyles = feedback.tone === 'locked'
    ? {
        background: 'rgba(34,197,94,0.08)',
        borderColor: 'rgba(34,197,94,0.26)',
        color: 'rgb(187,247,208)',
      }
    : feedback.tone === 'close'
      ? {
          background: 'rgba(250,204,21,0.08)',
          borderColor: 'rgba(250,204,21,0.24)',
          color: 'rgb(253,224,71)',
        }
      : feedback.tone === 'miss'
        ? {
            background: 'rgba(248,113,113,0.08)',
            borderColor: 'rgba(248,113,113,0.22)',
            color: 'rgb(252,165,165)',
          }
        : {
            background: 'rgba(255,255,255,0.03)',
            borderColor: 'rgba(149,169,189,0.12)',
            color: 'var(--text-secondary)',
          };

  return (
    <section className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.34)] px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="section-label">Pitch coach</div>
          <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">{helperText}</div>
        </div>
        <label className="grid gap-1 text-xs text-[var(--text-secondary)]">
          <span className="section-label">Target</span>
          <select
            className="control-field h-10 min-w-[112px] px-3 text-sm"
            onChange={(event) => onTargetChange(event.target.value)}
            value={targetNote}
          >
            {PITCH_COACH_NOTE_OPTIONS.map((note) => (
              <option key={note} value={note}>{note}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-3 flex items-start justify-between gap-3 rounded-[3px] border px-3 py-3" style={toneStyles}>
        <div>
          <div className="text-lg font-semibold tracking-tight">{feedback.label}</div>
          <div className="mt-1 text-[11px] leading-5">{feedback.detail}</div>
        </div>
        <div className="font-mono text-[10px] uppercase tracking-[0.14em]">
          {feedback.centsOff === null ? '...' : `${Math.round(Math.abs(feedback.centsOff))} cents`}
        </div>
      </div>

      <div className="mt-3 h-2 rounded-[2px] bg-[rgba(255,255,255,0.06)]">
        <div className="relative h-full">
          <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/24" />
          <div
            className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-[rgba(114,217,255,0.58)] bg-[linear-gradient(180deg,rgba(114,217,255,0.92),rgba(66,153,225,0.74))] shadow-[0_6px_14px_rgba(15,23,42,0.42)]"
            style={{ left: `${feedback.indicator * 100}%` }}
          />
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
        <span>Flat</span>
        <span>{Math.round(feedback.accuracy * 100)}% match</span>
        <span>Sharp</span>
      </div>
    </section>
  );
};

const describeAttack = (transientDensity: number) => {
  if (transientDensity > 0.72) {
    return 'Sharp attack';
  }

  if (transientDensity < 0.18) {
    return 'Soft swell';
  }

  return 'Steady pulse';
};

const describeTimingFit = (durationSeconds: number, transientDensity: number) => {
  if (transientDensity > 0.7) {
    return 'Best for short hits, hats, and clipped rhythmic parts.';
  }

  if (durationSeconds > 1.35 && transientDensity < 0.24) {
    return 'Best for held notes, pads, and longer glassy layers.';
  }

  if (durationSeconds < 0.45) {
    return 'Best for stabs, plucks, and tight chopped phrases.';
  }

  return 'Best for short melodic phrases and mid-length sustained parts.';
};

const describeCaptureHint = (durationSeconds: number, transientDensity: number, clarity: number) => {
  if (transientDensity > 0.82 && durationSeconds > 1.6) {
    return 'This sounds like a string of hits instead of one note. For cleaner note matching, record one snap or a very short cluster, then stop.';
  }

  if (transientDensity > 0.72 && clarity < 0.3) {
    return 'Short percussive sounds can land on approximate notes rather than one exact pitch. A single cleaner hit usually matches better than a longer run.';
  }

  if (clarity < 0.22 && durationSeconds > 0.6) {
    return 'Pitch is still loose in this take. Moving closer to the mic or making the sound a little cleaner will usually help.';
  }

  return null;
};

const SuggestionBadge = ({ type }: { type: InstrumentType }) => {
  const personality = getTrackPersonality(type);
  return (
    <span
      className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.14em]"
      style={{ border: '1px solid var(--accent)', borderRadius: '2px', color: 'var(--accent-strong)' }}
      title={personality.blurb}
    >
      <TrackIcon type={type} className="h-3.5 w-3.5" />
      {type}
    </span>
  );
};

const PendingRecordedNoteCard = ({
  captureNameDraft,
  isRecording,
  onNameChange,
  onNextNote,
  onSave,
  pendingRecordedNote,
}: {
  captureNameDraft: string;
  isRecording: boolean;
  onNameChange: (value: string) => void;
  onNextNote?: () => void;
  onSave: () => void;
  pendingRecordedNote: PendingRecordedNote;
}) => (
  <div className="mt-3 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3">
    <div className="flex items-start justify-between gap-3">
      <div>
        <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Ready to save</div>
        <div className="mt-2 flex items-center gap-2">
          <div className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">{pendingRecordedNote.note}</div>
          <SuggestionBadge type={pendingRecordedNote.suggestion.trackType} />
        </div>
      </div>
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--accent)]">
        {Math.round(pendingRecordedNote.confidence * 100)}%
      </span>
    </div>

    <div className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
      {pendingRecordedNote.pitchHz ? `${pendingRecordedNote.pitchHz.toFixed(1)} Hz` : 'Pitched capture'} · {Math.round(pendingRecordedNote.clarity * 100)}% clarity · {pendingRecordedNote.suggestion.presetLabel}
    </div>

    <div className="mt-3 flex flex-wrap gap-2">
      {pendingRecordedNote.noteCandidates.slice(0, 3).map((candidate) => (
        <span
          className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]"
          key={`${pendingRecordedNote.note}-${candidate.note}-${candidate.midi}`}
        >
          {candidate.note} · {Math.round(candidate.confidence * 100)}%
        </span>
      ))}
    </div>

    <label className="mt-3 grid gap-2">
      <span className="section-label">Saved name</span>
      <input
        className="control-field h-10 px-3 text-sm"
        onChange={(event) => onNameChange(event.target.value)}
        placeholder="Name this captured note"
        value={captureNameDraft}
      />
    </label>

    <div className="mt-3 flex flex-wrap gap-2">
      <button
        className="control-chip flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
        data-active="true"
        onClick={onSave}
        type="button"
      >
        <Check className="h-3.5 w-3.5" />
        Save note
      </button>
      {isRecording && onNextNote && (
        <button
          className="control-chip flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
          onClick={onNextNote}
          type="button"
        >
          Next note
        </button>
      )}
    </div>
  </div>
);

const SavedRecordedNoteCard = ({ savedNote }: { savedNote: RecordedNotePreset }) => (
  <div className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-3 py-3">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-[var(--text-primary)]">{savedNote.name}</div>
        <div className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">
          {savedNote.note} · {savedNote.presetLabel} · {Math.round(savedNote.clarity * 100)}% clarity
        </div>
      </div>
      <SuggestionBadge type={savedNote.trackType} />
    </div>
  </div>
);

export const isStableCaptureFrame = (frame: LiveCaptureFrame, analysisProfile: CaptureAnalysisProfile = 'balanced') => {
  const candidate = frame.noteCandidates[0] ?? null;
  const profile = CAPTURE_ANALYSIS_CONFIGS[analysisProfile];
  const primaryGate = (
    frame.signalLevel >= profile.stable.signal
    && frame.clarity >= profile.stable.clarity
    && (candidate?.confidence ?? 0) >= profile.stable.confidence
  );
  const quietReliableGate = (
    frame.signalLevel >= profile.quietStable.signal
    && frame.clarity >= profile.quietStable.clarity
    && (candidate?.confidence ?? 0) >= profile.quietStable.confidence
  );

  return Boolean(
    candidate
    && frame.detectedPitchHz
    && frame.suggestions[0]
    && (primaryGate || quietReliableGate)
  );
};

function buildPitchCoachNoteOptions(highOctave: number, lowOctave: number) {
  const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const notes: string[] = [];

  for (let octave = highOctave; octave >= lowOctave; octave -= 1) {
    for (let noteIndex = noteNames.length - 1; noteIndex >= 0; noteIndex -= 1) {
      notes.push(`${noteNames[noteIndex]}${octave}`);
    }
  }

  return notes;
}

export const scoreStableCaptureFrame = (frame: LiveCaptureFrame) => {
  const candidate = frame.noteCandidates[0] ?? null;

  return (frame.clarity * 0.56) + ((candidate?.confidence ?? 0) * 0.28) + (frame.signalLevel * 0.16);
};

const isPitchCompatible = (leftHz: number, rightHz: number) => {
  if (!Number.isFinite(leftHz) || !Number.isFinite(rightHz) || leftHz <= 0 || rightHz <= 0) {
    return false;
  }

  return Math.abs(12 * Math.log2(leftHz / rightHz)) <= 0.9;
};

const buildPendingRecordedNote = (frame: LiveCaptureFrame): PendingRecordedNote | null => {
  const candidate = frame.noteCandidates[0] ?? null;
  const suggestion = frame.suggestions[0] ?? null;

  if (!candidate || !suggestion) {
    return null;
  }

  return {
    clarity: frame.clarity,
    confidence: candidate.confidence,
    name: `${candidate.note} ${suggestion.presetLabel}`.slice(0, 40),
    note: candidate.note,
    noteCandidates: [...frame.noteCandidates],
    pitchHz: frame.detectedPitchHz,
    suggestion: {
      ...suggestion,
      controls: { ...suggestion.controls },
    },
  };
};

const SuggestionCard = ({
  activeNote,
  matchingTracks,
  onApplyToTrack,
  onAudition,
  onCreateTrack,
  onSaveNote,
  onUpdateControls,
  rankLabel,
  selectedTrackId,
  suggestion,
}: {
  activeNote: string | null;
  matchingTracks: Track[];
  onApplyToTrack: (track: Track) => void;
  onAudition?: () => void;
  onCreateTrack: () => void;
  onSaveNote?: () => void;
  onUpdateControls: (updates: Partial<CaptureSuggestion['controls']>) => void;
  rankLabel: string;
  selectedTrackId: string | null;
  suggestion: CaptureSuggestion;
}) => {
  const [targetId, setTargetId] = useState(selectedTrackId);
  const target = matchingTracks.find((track) => track.id === targetId) ?? matchingTracks[0] ?? null;

  return (
  <section className="rounded-[2px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-4 py-4">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">{rankLabel}</div>
        <div className="mt-2 flex items-center gap-2">
          <SuggestionBadge type={suggestion.trackType} />
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--accent)]">{Math.round(suggestion.confidence * 100)}%</span>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className="text-sm font-semibold text-[var(--text-primary)]">{suggestion.presetLabel}</div>
        <div className="mt-1 text-[11px] text-[var(--text-secondary)]">{activeNote ?? suggestion.note ?? 'No note'}</div>
      </div>
    </div>

    <div className="mt-3 h-[3px] w-full overflow-hidden rounded-[2px] bg-[rgba(255,255,255,0.06)]">
      <div
        className="h-full rounded-[2px] bg-[linear-gradient(90deg,var(--accent),rgba(114,217,255,0.34))]"
        style={{ width: `${Math.max(12, suggestion.confidence * 100)}%` }}
      />
    </div>

    <p className="mt-3 text-[12px] leading-5 text-[var(--text-secondary)]">{suggestion.reason}</p>

    <div className="mt-4 rounded-[2px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.36)] px-3 py-3">
      <div className="flex items-center gap-2">
        <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
        <span className="section-label">Capture controls</span>
      </div>
      <div className="mt-4 grid gap-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Pitch response</div>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <Knob
              color="#7dd3fc"
              label="Octave"
              max={3}
              min={-3}
              onChange={(value) => onUpdateControls({ octaveShift: Math.round(value) })}
              step={1}
              value={suggestion.controls.octaveShift}
            />
            <Knob
              color="#7dd3fc"
              label="Detune"
              max={1200}
              min={-1200}
              onChange={(value) => onUpdateControls({ detune: value })}
              unit="ct"
              value={suggestion.controls.detune}
            />
            <Knob
              color="#7dd3fc"
              label="Glide"
              max={0.2}
              min={0}
              onChange={(value) => onUpdateControls({ portamento: value })}
              unit="s"
              value={suggestion.controls.portamento}
            />
          </div>
        </div>

        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Envelope</div>
          <div className="mt-3 grid gap-4 sm:grid-cols-4">
            <Knob
              color="#f2c47b"
              label="Attack"
              max={1}
              min={0.001}
              onChange={(value) => onUpdateControls({ attack: value })}
              unit="s"
              value={suggestion.controls.attack}
            />
            <Knob
              color="#f2c47b"
              label="Decay"
              max={2}
              min={0.01}
              onChange={(value) => onUpdateControls({ decay: value })}
              unit="s"
              value={suggestion.controls.decay}
            />
            <Knob
              color="#f2c47b"
              label="Sustain"
              max={1}
              min={0}
              onChange={(value) => onUpdateControls({ sustain: value })}
              value={suggestion.controls.sustain}
            />
            <Knob
              color="#f2c47b"
              label="Release"
              max={4}
              min={0.01}
              onChange={(value) => onUpdateControls({ release: value })}
              unit="s"
              value={suggestion.controls.release}
            />
          </div>
        </div>

        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Tone and tail</div>
          <div className="mt-3 grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
            <Knob
              color="#e7a65f"
              label="Cutoff"
              max={15000}
              min={20}
              onChange={(value) => onUpdateControls({ cutoff: value })}
              unit="Hz"
              value={suggestion.controls.cutoff}
            />
            <Knob
              color="#e7a65f"
              label="Res"
              max={20}
              min={0.1}
              onChange={(value) => onUpdateControls({ resonance: value })}
              value={suggestion.controls.resonance}
            />
            <Knob
              color="#f08f86"
              label="Drive"
              max={1}
              min={0}
              onChange={(value) => onUpdateControls({ distortion: value })}
              value={suggestion.controls.distortion}
            />
            <Knob
              color="#d79cff"
              label="Crush"
              max={1}
              min={0}
              onChange={(value) => onUpdateControls({ bitCrush: value })}
              value={suggestion.controls.bitCrush}
            />
            <Knob
              color="#96b9f3"
              label="Delay"
              max={1}
              min={0}
              onChange={(value) => onUpdateControls({ delaySend: value })}
              value={suggestion.controls.delaySend}
            />
            <Knob
              color="#96b9f3"
              label="Reverb"
              max={1}
              min={0}
              onChange={(value) => onUpdateControls({ reverbSend: value })}
              value={suggestion.controls.reverbSend}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Waveform</span>
            <select
              className="control-field h-10 px-3 text-sm"
              onChange={(event) => onUpdateControls({ waveform: event.target.value as CaptureSuggestion['controls']['waveform'] })}
              value={suggestion.controls.waveform}
            >
              {WAVEFORM_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-tertiary)]">Filter</span>
            <select
              className="control-field h-10 px-3 text-sm"
              onChange={(event) => onUpdateControls({ filterMode: event.target.value as CaptureSuggestion['controls']['filterMode'] })}
              value={suggestion.controls.filterMode}
            >
              {FILTER_MODE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </div>

    <div className="mt-4 flex flex-wrap gap-2">
      {onAudition && (
        <button
          className="control-chip flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
          onClick={onAudition}
          type="button"
        >
          <Play className="h-3.5 w-3.5" />
          Hear it
        </button>
      )}
      <button
        className="control-chip flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
        data-active="true"
        onClick={onCreateTrack}
        type="button"
      >
        <Check className="h-3.5 w-3.5" />
        Add as a new {suggestion.trackType} lane
      </button>
      {target ? (
        <span className="flex flex-wrap items-center gap-1.5">
          <button
            className="control-chip px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
            onClick={() => onApplyToTrack(target)}
            type="button"
          >
            Change voice of {matchingTracks.length === 1 ? target.name : ''}
          </button>
          {matchingTracks.length > 1 ? (
            <select
              aria-label="Lane to change"
              className="control-field h-9 px-2 text-[12px]"
              onChange={(event) => setTargetId(event.target.value)}
              value={target.id}
            >
              {matchingTracks.map((track) => <option key={track.id} value={track.id}>{track.name}</option>)}
            </select>
          ) : null}
        </span>
      ) : null}
      {onSaveNote && (
        <button
          className="control-chip flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.14em]"
          onClick={onSaveNote}
          type="button"
        >
          <Check className="h-3.5 w-3.5" />
          Save note
        </button>
      )}
    </div>

    <div className="mt-3 text-[11px] leading-5 text-[var(--text-tertiary)]">
      {activeNote ? `A new lane starts with ${activeNote} on step 1.` : 'No steady note was found, so a new lane starts on its usual note.'}
      {target ? ' Changing a voice leaves that lane’s notes alone.' : ''}
    </div>
  </section>
  );
};
