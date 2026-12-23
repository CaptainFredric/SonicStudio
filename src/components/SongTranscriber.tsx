import { useCallback, useEffect, useEffectEvent, useRef, useState, type ChangeEvent } from 'react';
import { microphoneErrorMessage } from '../services/microphoneError';
import {
  AlertTriangle,
  AudioWaveform,
  Check,
  Clock3,
  Download,
  FileAudio,
  ListPlus,
  Loader,
  Mic,
  Minus,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';

import type {
  SongTranscriptionRequest,
  SongTranscriptionResponse,
} from '../audio/songTranscription.worker';
import { useAudio } from '../context/AudioContext';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { KeepRecordingPrompt } from './capture/KeepRecordingPrompt';
import { recordingFileName, SavedRecordings } from './capture/SavedRecordings';
import { MAX_PATTERN_COUNT } from '../project/schema';
import { captureNoteStringFromTranscription } from '../services/noteStringLibrary';
import {
  appendTranscriptionToSession,
  buildSessionFromTranscription,
  fitNotesToSong,
  frequencyToMidi,
  inferMelodyTrackType,
  midiToNoteName,
  mixToMono,
  placeNotesOnGrid,
  transcribeSamples,
  type TranscriptionNote,
  type TranscriptionOptions,
  type TranscriptionResult,
  type TranscriptionTiming,
} from '../services/songTranscription';
import { detectPitchYin } from '../utils/pitchDetection';
import { saveVocalTake } from '../services/vocalTakeLibrary';
import { downloadBlob } from '../utils/export';
import { NOTE_GATE_MAX } from '../utils/noteEditing';
import { chooseRecorderMimeType, recordingExtension } from '../utils/recordingFormat';
import { extractPeaks } from '../utils/waveformPeaks';

type NoticeTone = 'info' | 'success' | 'error';

/** A recording handed over from somewhere else in the studio. */
export interface TranscriberSource {
  blob: Blob;
  name: string;
}

interface SongTranscriberProps {
  open: boolean;
  onClose: () => void;
  onNotify?: (tone: NoticeTone, title: string, detail?: string) => void;
  /** Already kept on this device, so it is transcribed straight away. */
  source?: TranscriberSource | null;
}

type TranscriberStatus = 'idle' | 'requesting' | 'recording' | 'decoding' | 'analyzing' | 'ready' | 'error';

interface PendingWorker {
  reject: (reason?: unknown) => void;
  worker: Worker;
}

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_RECORDING_SECONDS = 90;
const MAX_EDIT_HISTORY = 24;

const formatDuration = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

const sourceName = (label: string) => label.replace(/\.[a-z0-9]+$/i, '').trim() || 'Transcribed take';

const analysisKey = (sensitivity: number, minNoteSteps: number) => (
  `${sensitivity.toFixed(2)}:${minNoteSteps}`
);

const parseTempo = (text: string): number | null => {
  const bpm = Math.round(Number(text));
  return Number.isFinite(bpm) && bpm >= 40 && bpm <= 220 ? bpm : null;
};

/**
 * A note moved by hand sits where it was put. Dropping the heard time makes the
 * grid position the one that counts when the tempo changes later.
 */
const asPlacedByHand = (note: TranscriptionNote): TranscriptionNote => {
  const placed = { ...note };
  delete placed.startSeconds;
  delete placed.durationSeconds;
  return placed;
};

const transposeNote = (note: TranscriptionNote, semitones: number): TranscriptionNote => {
  const midi = Math.max(24, Math.min(108, note.midi + semitones));
  return { ...note, midi, note: midiToNoteName(midi) };
};

export const SongTranscriber = ({ open, onClose, onNotify, source = null }: SongTranscriberProps) => {
  const {
    auditionInstrumentNote,
    auditionPhrase,
    commitSession,
    currentSession,
    loadTranscribedSession,
  } = useAudio();
  const [status, setStatus] = useState<TranscriberStatus>('idle');
  const [result, setResult] = useState<TranscriptionResult | null>(null);
  const [editHistory, setEditHistory] = useState<TranscriptionResult[]>([]);
  const [redoHistory, setRedoHistory] = useState<TranscriptionResult[]>([]);
  const [selectedNoteIndex, setSelectedNoteIndex] = useState<number | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [sensitivity, setSensitivity] = useState(0.5);
  const [minNoteSteps, setMinNoteSteps] = useState(1);
  const [sourceLabel, setSourceLabel] = useState('');
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [laneName, setLaneName] = useState('Transcribed melody');
  const [errorMessage, setErrorMessage] = useState('');
  const [tempoDraft, setTempoDraft] = useState('');
  const [heardTempo, setHeardTempo] = useState<number | null>(null);
  const [timing, setTiming] = useState<TranscriptionTiming>('recorded-speed');
  // The audio being worked on. `kept` is false only for a fresh recording that
  // exists nowhere else yet.
  const [sourceAudio, setSourceAudio] = useState<{ blob: Blob; kept: boolean } | null>(null);
  const [isKeeping, setIsKeeping] = useState(false);
  const [sourceMessage, setSourceMessage] = useState<string | null>(null);
  // What to do once the question about unsaved work is answered.
  const [pendingLeave, setPendingLeave] = useState<{ next: () => void } | null>(null);
  const [appliedAnalysisKey, setAppliedAnalysisKey] = useState('');
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const [inputLevel, setInputLevel] = useState(0);
  const [inputPeak, setInputPeak] = useState(0);
  const [livePitch, setLivePitch] = useState<string | null>(null);
  const [pitchedSeconds, setPitchedSeconds] = useState(0);
  const [previewingPhrase, setPreviewingPhrase] = useState(false);
  const [placementPattern, setPlacementPattern] = useState(
    currentSession.project.transport.currentPattern,
  );
  const [shelfSaved, setShelfSaved] = useState(false);

  const transcriberDialogRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(open, transcriberDialogRef, { trap: true });
  const decodedBufferRef = useRef<AudioBuffer | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const meterContextRef = useRef<AudioContext | null>(null);
  const meterSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const meterFrameRef = useRef<number | null>(null);
  const meterPitchedMsRef = useRef(0);
  const meterLastPitchCheckRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const recordingRequestIdRef = useRef(0);
  const inputRequestIdRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);
  const pendingWorkerRef = useRef<PendingWorker | null>(null);
  const previewTokenRef = useRef(0);
  const stopPreviewNotesRef = useRef<(() => void) | null>(null);
  const previewEndTimerRef = useRef<number | null>(null);

  const stopPhrasePreview = useCallback(() => {
    previewTokenRef.current += 1;
    stopPreviewNotesRef.current?.();
    stopPreviewNotesRef.current = null;
    if (previewEndTimerRef.current !== null) window.clearTimeout(previewEndTimerRef.current);
    previewEndTimerRef.current = null;
    setPreviewingPhrase(false);
  }, []);

  const replaceSourceUrl = useCallback((nextUrl: string | null) => {
    setSourceUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return nextUrl;
    });
  }, []);

  const stopMeter = useCallback(() => {
    if (meterFrameRef.current !== null) {
      window.cancelAnimationFrame(meterFrameRef.current);
      meterFrameRef.current = null;
    }
    meterSourceRef.current?.disconnect();
    meterSourceRef.current = null;
    if (meterContextRef.current) {
      void meterContextRef.current.close();
      meterContextRef.current = null;
    }
    setInputLevel(0);
    setLivePitch(null);
  }, []);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    stopMeter();
  }, [stopMeter]);

  const cancelAnalysis = useCallback(() => {
    requestIdRef.current += 1;
    const pending = pendingWorkerRef.current;
    if (pending) {
      pending.worker.terminate();
      pending.reject(new Error('Analysis cancelled.'));
      pendingWorkerRef.current = null;
    }
  }, []);

  const cancelRecording = useCallback(() => {
    recordingRequestIdRef.current += 1;
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
      mediaRecorderRef.current = null;
    }
    recordedChunksRef.current = [];
    stopStream();
  }, [stopStream]);

  const resetState = useCallback(() => {
    inputRequestIdRef.current += 1;
    cancelAnalysis();
    cancelRecording();
    stopPhrasePreview();
    setStatus('idle');
    setResult(null);
    setEditHistory([]);
    setRedoHistory([]);
    setSelectedNoteIndex(null);
    setPeaks([]);
    setSourceLabel('');
    setLaneName('Transcribed melody');
    setErrorMessage('');
    setTempoDraft('');
    setHeardTempo(null);
    setTiming('recorded-speed');
    setSourceAudio(null);
    setSourceMessage(null);
    setPendingLeave(null);
    setAppliedAnalysisKey('');
    setRecordingElapsed(0);
    setInputPeak(0);
    setLivePitch(null);
    setPitchedSeconds(0);
    setShelfSaved(false);
    decodedBufferRef.current = null;
    replaceSourceUrl(null);
  }, [cancelAnalysis, cancelRecording, replaceSourceUrl, stopPhrasePreview]);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [onClose, resetState]);

  const hasUnkeptRecording = status === 'recording' || (sourceAudio !== null && !sourceAudio.kept);
  const hasUnusedEdits = editHistory.length > 0 && !shelfSaved && Boolean(result?.notes.length);
  const leaveWith = useCallback((next: () => void) => {
    if (hasUnkeptRecording || hasUnusedEdits) setPendingLeave({ next });
    else next();
  }, [hasUnkeptRecording, hasUnusedEdits]);

  useEffect(() => {
    if (open) return undefined;
    const timeoutId = window.setTimeout(() => {
      cancelAnalysis();
      cancelRecording();
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [cancelAnalysis, cancelRecording, open]);

  useEffect(() => () => {
    cancelAnalysis();
    cancelRecording();
    stopPhrasePreview();
  }, [cancelAnalysis, cancelRecording, stopPhrasePreview]);

  useEffect(() => {
    if (!open || status !== 'idle') return undefined;
    const timeoutId = window.setTimeout(() => {
      setPlacementPattern(currentSession.project.transport.currentPattern);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [currentSession.project.transport.currentPattern, open, status]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (pendingLeave) setPendingLeave(null);
      else leaveWith(handleClose);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleClose, leaveWith, open, pendingLeave]);

  useEffect(() => {
    if (status !== 'recording') return undefined;
    const interval = window.setInterval(() => {
      const elapsed = (Date.now() - recordingStartedAtRef.current) / 1000;
      setRecordingElapsed(elapsed);
      if (elapsed >= MAX_RECORDING_SECONDS && mediaRecorderRef.current?.state === 'recording') {
        setStatus('decoding');
        mediaRecorderRef.current.stop();
      }
    }, 100);
    return () => window.clearInterval(interval);
  }, [status]);

  const runTranscription = useCallback(async (
    buffer: AudioBuffer,
    options: TranscriptionOptions,
    previous: TranscriptionResult | null = null,
  ) => {
    cancelAnalysis();
    const requestId = requestIdRef.current;
    setStatus('analyzing');
    setErrorMessage('');
    setShelfSaved(false);

    await new Promise((resolve) => window.setTimeout(resolve, 30));
    if (requestId !== requestIdRef.current) return;

    try {
      const mono = mixToMono(buffer);
      let transcription: TranscriptionResult;

      if (typeof Worker === 'undefined') {
        transcription = transcribeSamples(mono, buffer.sampleRate, options);
      } else {
        transcription = await new Promise<TranscriptionResult>((resolve, reject) => {
          const worker = new Worker(new URL('../audio/songTranscription.worker.ts', import.meta.url), { type: 'module' });
          pendingWorkerRef.current = { reject, worker };
          worker.onmessage = (event: MessageEvent<SongTranscriptionResponse>) => {
            if (event.data.id !== requestId) return;
            pendingWorkerRef.current = null;
            worker.terminate();
            if (event.data.result) resolve(event.data.result);
            else reject(new Error(event.data.error || 'Melody analysis failed.'));
          };
          worker.onerror = () => {
            pendingWorkerRef.current = null;
            worker.terminate();
            reject(new Error('The melody analyzer could not start.'));
          };
          const message: SongTranscriptionRequest = {
            id: requestId,
            options,
            sampleRate: buffer.sampleRate,
            samples: mono.buffer,
          };
          worker.postMessage(message, [mono.buffer]);
        });
      }

      if (requestId !== requestIdRef.current) return;
      stopPhrasePreview();
      setResult(transcription);
      // Reading the audio again replaces the notes, hand edits included, so it
      // goes into the edit history like any other change.
      setEditHistory((current) => (previous ? [...current, previous].slice(-MAX_EDIT_HISTORY) : []));
      setRedoHistory([]);
      setSelectedNoteIndex(transcription.notes.length > 0 ? 0 : null);
      setTempoDraft(String(transcription.bpm));
      if (!previous) setHeardTempo(transcription.bpm);
      setAppliedAnalysisKey(analysisKey(options.sensitivity ?? 0.5, options.minNoteSteps ?? 1));
      setStatus('ready');
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      const message = error instanceof Error ? error.message : 'Transcription failed.';
      if (previous) {
        setSourceMessage(`${message} Your notes are unchanged.`);
        setStatus('ready');
        return;
      }
      setErrorMessage(message);
      setStatus('error');
    }
  }, [cancelAnalysis, stopPhrasePreview]);

  const ingestAudio = useCallback(async (
    blob: Blob,
    label: string,
    kept: boolean,
    requestedInputId?: number,
  ) => {
    const inputRequestId = requestedInputId ?? inputRequestIdRef.current + 1;
    inputRequestIdRef.current = inputRequestId;
    cancelAnalysis();
    stopPhrasePreview();
    setSourceLabel(label);
    setLaneName(`${sourceName(label)} melody`.slice(0, 48));
    setStatus('decoding');
    setErrorMessage('');
    setResult(null);
    setEditHistory([]);
    setRedoHistory([]);
    setSelectedNoteIndex(null);
    setShelfSaved(false);
    setSourceMessage(null);
    setSourceAudio({ blob, kept });
    decodedBufferRef.current = null;
    replaceSourceUrl(URL.createObjectURL(blob));
    try {
      const data = await blob.arrayBuffer();
      const AudioContextClass = window.AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error('This browser cannot decode audio.');
      const context = new AudioContextClass();
      let buffer: AudioBuffer;
      try {
        buffer = await context.decodeAudioData(data);
      } finally {
        void context.close();
      }
      if (inputRequestId !== inputRequestIdRef.current) return;
      decodedBufferRef.current = buffer;
      try {
        setPeaks(extractPeaks(mixToMono(buffer), 160));
      } catch {
        setPeaks([]);
      }
      await runTranscription(buffer, { minNoteSteps, sensitivity });
    } catch (error) {
      if (inputRequestId !== inputRequestIdRef.current) return;
      setErrorMessage(error instanceof Error ? error.message : 'Could not read that audio.');
      setStatus('error');
    }
  }, [cancelAnalysis, minNoteSteps, replaceSourceUrl, runTranscription, sensitivity, stopPhrasePreview]);

  const handleFileChosen = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const inputRequestId = inputRequestIdRef.current + 1;
    inputRequestIdRef.current = inputRequestId;
    if (file.size === 0) {
      setErrorMessage('That audio file is empty. Choose a different file.');
      setStatus('error');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setErrorMessage('That file is over 100 MB. Trim it or export a smaller audio file first.');
      setStatus('error');
      return;
    }
    if (file.type && !file.type.startsWith('audio/')) {
      setErrorMessage('Choose an audio file such as WAV, MP3, M4A, or WebM.');
      setStatus('error');
      return;
    }
    try {
      await ingestAudio(file, file.name, true, inputRequestId);
    } catch (error) {
      if (inputRequestId !== inputRequestIdRef.current) return;
      setErrorMessage(error instanceof Error ? error.message : 'Could not open that file.');
      setStatus('error');
    }
  }, [ingestAudio]);

  // Runs once per recording handed over. The dialog is keyed to its source.
  const receiveSource = useEffectEvent((next: TranscriberSource) => {
    void ingestAudio(next.blob, next.name, true);
  });
  useEffect(() => {
    if (!open || !source) return undefined;
    const timer = window.setTimeout(() => receiveSource(source), 0);
    return () => window.clearTimeout(timer);
  }, [open, source]);

  const startMeter = useCallback((stream: MediaStream) => {
    const AudioContextClass = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    source.connect(analyser);
    meterContextRef.current = context;
    meterSourceRef.current = source;
    const samples = new Float32Array(analyser.fftSize);
    const update = () => {
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      let framePeak = 0;
      for (const sample of samples) {
        energy += sample * sample;
        framePeak = Math.max(framePeak, Math.abs(sample));
      }
      const rms = Math.sqrt(energy / samples.length);
      setInputLevel(Math.min(1, rms * 8));
      setInputPeak((current) => Math.max(current, framePeak));

      const now = performance.now();
      if (now - meterLastPitchCheckRef.current >= 90) {
        const checkInterval = meterLastPitchCheckRef.current > 0
          ? Math.min(160, now - meterLastPitchCheckRef.current)
          : 0;
        meterLastPitchCheckRef.current = now;
        const reading = detectPitchYin(samples, context.sampleRate, {
          maxHz: 2200,
          minHz: 35,
          silenceRms: 0.004,
          threshold: 0.2,
        });
        if (reading && reading.clarity >= 0.28) {
          setLivePitch(midiToNoteName(frequencyToMidi(reading.hz)));
          meterPitchedMsRef.current += checkInterval;
          setPitchedSeconds(meterPitchedMsRef.current / 1000);
        } else {
          setLivePitch(null);
        }
      }
      meterFrameRef.current = window.requestAnimationFrame(update);
    };
    update();
  }, []);

  const startRecording = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMessage('Microphone recording is not available here. Upload an audio file instead.');
      setStatus('error');
      return;
    }
    stopPhrasePreview();
    cancelAnalysis();
    cancelRecording();
    const recordingRequestId = recordingRequestIdRef.current + 1;
    recordingRequestIdRef.current = recordingRequestId;
    setStatus('requesting');
    setErrorMessage('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: false,
          echoCancellation: false,
          noiseSuppression: false,
        },
      });
      if (recordingRequestId !== recordingRequestIdRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      // Fires only when the device goes away. The recorder then stops by itself
      // and hands over what it has.
      stream.getAudioTracks()[0]?.addEventListener('ended', () => {
        onNotify?.('info', 'Microphone disconnected', 'Everything recorded up to that point was kept.');
      });
      recordedChunksRef.current = [];
      const mimeType = chooseRecorderMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        mediaRecorderRef.current = null;
        stopStream();
        const chunks = recordedChunksRef.current;
        recordedChunksRef.current = [];
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size === 0) {
          setErrorMessage('No audio was captured. Check the microphone and try again.');
          setStatus('error');
          return;
        }
        await ingestAudio(blob, 'Recording', false);
      };
      recorder.start(250);
      recordingStartedAtRef.current = Date.now();
      meterLastPitchCheckRef.current = 0;
      meterPitchedMsRef.current = 0;
      setRecordingElapsed(0);
      setInputPeak(0);
      setLivePitch(null);
      setPitchedSeconds(0);
      setResult(null);
      setSourceAudio(null);
      setSourceMessage(null);
      setEditHistory([]);
      setRedoHistory([]);
      setSelectedNoteIndex(null);
      setErrorMessage('');
      setShelfSaved(false);
      setStatus('recording');
      startMeter(stream);
    } catch (error) {
      if (recordingRequestId !== recordingRequestIdRef.current) return;
      stopStream();
      setErrorMessage(microphoneErrorMessage(error));
      setStatus('error');
    }
  }, [cancelAnalysis, cancelRecording, ingestAudio, onNotify, startMeter, stopPhrasePreview, stopStream]);

  const stopRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    setStatus('decoding');
    recorder.requestData();
    recorder.stop();
  }, []);

  // Keep the tempo already chosen; only a first reading works one out.
  const analyzeAgain = (nextSensitivity: number, nextMinNoteSteps: number) => {
    const buffer = decodedBufferRef.current;
    if (!buffer) return;
    void runTranscription(buffer, {
      bpm: result?.notes.length ? result.bpm : undefined,
      minNoteSteps: nextMinNoteSteps,
      sensitivity: nextSensitivity,
    }, result?.notes.length ? result : null);
  };

  const rescueQuietTake = () => {
    const rescueSensitivity = Math.max(0.85, sensitivity);
    setSensitivity(rescueSensitivity);
    setMinNoteSteps(1);
    analyzeAgain(rescueSensitivity, 1);
  };

  const cancelCurrentAnalysis = () => {
    if (!result) {
      leaveWith(resetState);
      return;
    }
    cancelAnalysis();
    setStatus('ready');
  };

  const keepSource = async (): Promise<boolean> => {
    if (!sourceAudio || sourceAudio.kept) return true;
    setIsKeeping(true);
    setSourceMessage(null);
    try {
      await saveVocalTake({
        blob: sourceAudio.blob,
        clarity: result?.confidence ?? 0,
        durationSeconds: result?.durationSeconds ?? recordingElapsed,
        name: sourceName(sourceLabel),
        note: null,
      });
      setSourceAudio({ ...sourceAudio, kept: true });
      return true;
    } catch (error) {
      setSourceMessage(`${error instanceof Error ? error.message : 'The recording could not be saved.'} Download it if you want to keep it.`);
      return false;
    } finally {
      setIsKeeping(false);
    }
  };

  const commitEdit = useCallback((
    nextNotes: TranscriptionNote[],
    nextSelection = selectedNoteIndex,
    resultPatch: Partial<Pick<TranscriptionResult, 'bpm'>> = {},
  ) => {
    if (!result) return;
    stopPhrasePreview();
    setEditHistory((current) => [...current, result].slice(-MAX_EDIT_HISTORY));
    setRedoHistory([]);
    setResult({ ...result, ...resultPatch, notes: nextNotes });
    if (resultPatch.bpm !== undefined) setTempoDraft(String(resultPatch.bpm));
    setSelectedNoteIndex(nextNotes.length === 0
      ? null
      : Math.max(0, Math.min(nextSelection ?? 0, nextNotes.length - 1)));
    setShelfSaved(false);
  }, [result, selectedNoteIndex, stopPhrasePreview]);

  /** Lay the notes over a different tempo. No audio is read again. */
  const applyTempo = (text: string) => {
    const bpm = parseTempo(text);
    if (!result || bpm === null || bpm === result.bpm) {
      setTempoDraft(result ? String(result.bpm) : '');
      return;
    }
    commitEdit(placeNotesOnGrid(result.notes, result.bpm, bpm, minNoteSteps), selectedNoteIndex, { bpm });
  };

  const updateSelectedNote = useCallback((updater: (note: TranscriptionNote) => TranscriptionNote) => {
    if (!result || selectedNoteIndex === null || !result.notes[selectedNoteIndex]) return;
    commitEdit(
      result.notes.map((note, index) => (index === selectedNoteIndex ? updater(note) : note)),
      selectedNoteIndex,
    );
  }, [commitEdit, result, selectedNoteIndex]);

  const deleteSelectedNote = useCallback(() => {
    if (!result || selectedNoteIndex === null) return;
    commitEdit(result.notes.filter((_, index) => index !== selectedNoteIndex), selectedNoteIndex);
  }, [commitEdit, result, selectedNoteIndex]);

  const undoEdit = useCallback(() => {
    const previous = editHistory.at(-1);
    if (!previous || !result) return;
    stopPhrasePreview();
    setRedoHistory((current) => [...current, result].slice(-MAX_EDIT_HISTORY));
    setResult(previous);
    setTempoDraft(String(previous.bpm));
    setEditHistory((current) => current.slice(0, -1));
    setSelectedNoteIndex((current) => previous.notes.length === 0
      ? null
      : Math.min(current ?? 0, previous.notes.length - 1));
    setShelfSaved(false);
  }, [editHistory, result, stopPhrasePreview]);

  const redoEdit = useCallback(() => {
    const next = redoHistory.at(-1);
    if (!next || !result) return;
    stopPhrasePreview();
    setEditHistory((current) => [...current, result].slice(-MAX_EDIT_HISTORY));
    setRedoHistory((current) => current.slice(0, -1));
    setResult(next);
    setTempoDraft(String(next.bpm));
    setSelectedNoteIndex((current) => next.notes.length === 0
      ? null
      : Math.min(current ?? 0, next.notes.length - 1));
    setShelfSaved(false);
  }, [redoHistory, result, stopPhrasePreview]);

  const transposeAll = useCallback((semitones: number) => {
    if (!result) return;
    commitEdit(result.notes.map((note) => transposeNote(note, semitones)));
  }, [commitEdit, result]);

  const addManualNote = useCallback(() => {
    if (!result) return;
    const previous = selectedNoteIndex !== null
      ? result.notes[selectedNoteIndex]
      : result.notes.at(-1);
    const startStep = result.notes.reduce(
      (max, note) => Math.max(max, note.startStep + note.durationSteps),
      0,
    );
    const midi = previous?.midi ?? 60;
    const nextNotes: TranscriptionNote[] = [
      ...result.notes,
      {
        durationSteps: Math.max(1, previous?.durationSteps ?? 2),
        midi,
        note: midiToNoteName(midi),
        startStep,
        velocity: previous?.velocity ?? 0.78,
      },
    ];
    commitEdit(
      nextNotes,
      result.notes.length,
      result.notes.length === 0 ? { bpm: currentSession.project.transport.bpm } : undefined,
    );
  }, [commitEdit, currentSession.project.transport.bpm, result, selectedNoteIndex]);

  const movePhraseToStart = useCallback(() => {
    if (!result?.notes.length) return;
    const firstStep = Math.min(...result.notes.map((note) => note.startStep));
    if (firstStep <= 0) return;
    commitEdit(result.notes.map((note) => asPlacedByHand({ ...note, startStep: note.startStep - firstStep })));
  }, [commitEdit, result]);

  const clearNotes = useCallback(() => {
    if (!result?.notes.length) return;
    commitEdit([], null);
  }, [commitEdit, result]);

  const songBpm = currentSession.project.transport.bpm;
  // Exactly the notes that will be placed. The preview plays these too.
  const notesToPlace = result ? fitNotesToSong(result, songBpm, timing) : [];

  const previewPhrase = async () => {
    if (!notesToPlace.length) return;
    stopPhrasePreview();
    setPreviewingPhrase(true);
    const token = previewTokenRef.current;
    const phrase = [...notesToPlace].sort((left, right) => left.startStep - right.startStep);
    const firstStep = phrase[0].startStep;
    const stop = await auditionPhrase(
      inferMelodyTrackType(phrase),
      phrase.map((note) => ({ ...note, startStep: note.startStep - firstStep })),
    );
    if (token !== previewTokenRef.current) {
      stop();
      return;
    }
    stopPreviewNotesRef.current = stop;
    const lastStep = Math.max(...phrase.map((note) => note.startStep + note.durationSteps));
    previewEndTimerRef.current = window.setTimeout(
      stopPhrasePreview,
      (lastStep - firstStep) * (60_000 / songBpm / 4) + 250,
    );
  };

  const auditionSelected = useCallback(() => {
    if (!result || selectedNoteIndex === null) return;
    const note = result.notes[selectedNoteIndex];
    if (!note) return;
    void auditionInstrumentNote(inferMelodyTrackType(result.notes), note.note, note.velocity);
  }, [auditionInstrumentNote, result, selectedNoteIndex]);

  // The original recording is kept whenever its notes are used. If storage
  // refuses it, stay open so it can still be downloaded.
  const closeKeepingSource = async () => {
    if (await keepSource()) handleClose();
  };

  const addLaneToSong = () => {
    if (!result?.notes.length) return;
    const options = { laneName, startPattern: placementPattern, timing };
    const appended = appendTranscriptionToSession(currentSession, result, options);
    if (!appended) {
      onNotify?.('error', 'Phrase does not fit', 'Start it as a new project, or place it on an earlier pattern.');
      return;
    }
    commitSession((session) => appendTranscriptionToSession(session, result, options)?.session ?? session);
    onNotify?.(
      'success',
      `${laneName.trim() || 'Melody'} added`,
      `${appended.placedNoteCount} notes from Pattern ${appended.startPattern + 1}${appended.addedPatternCount ? `, with ${appended.addedPatternCount} pattern${appended.addedPatternCount === 1 ? '' : 's'} added to fit` : ''}.`,
    );
    void closeKeepingSource();
  };

  const startNewProject = () => {
    if (!result?.notes.length) return;
    const session = buildSessionFromTranscription(result, sourceName(sourceLabel));
    session.project.tracks[0].name = laneName.trim() || 'Transcribed melody';
    loadTranscribedSession(session);
    void closeKeepingSource();
  };

  const saveToShelf = useCallback(() => {
    if (!result?.notes.length) return;
    const updated = captureNoteStringFromTranscription(result.notes, {
      name: laneName.trim() || sourceName(sourceLabel),
    });
    if (!updated) {
      onNotify?.('error', 'Nothing to save', 'The transcription did not produce any notes for the shelf.');
      return;
    }
    const saved = updated[0];
    const noteCount = saved.tokens.filter((token) => token !== null).length;
    setShelfSaved(true);
    onNotify?.('success', 'Saved to capture shelf', `${noteCount} notes are ready in Piano roll.`);
  }, [laneName, onNotify, result, sourceLabel]);

  const draftAnalysisKey = analysisKey(sensitivity, minNoteSteps);
  const analysisDirty = status === 'ready' && draftAnalysisKey !== appliedAnalysisKey;
  const confidencePercent = result ? Math.round(result.confidence * 100) : 0;
  const selectedNote = result && selectedNoteIndex !== null ? result.notes[selectedNoteIndex] ?? null : null;
  const firstPhraseStep = result?.notes.length
    ? Math.min(...result.notes.map((note) => note.startStep))
    : 0;
  const phraseStepCount = notesToPlace.reduce(
    (max, note) => Math.max(max, note.startStep + note.durationSteps),
    1,
  );
  const startPattern = placementPattern;
  const requiredPatternCount = Math.ceil(
    ((startPattern * currentSession.project.transport.stepsPerPattern) + phraseStepCount)
    / currentSession.project.transport.stepsPerPattern,
  );
  const canAppend = requiredPatternCount <= MAX_PATTERN_COUNT;
  const addedPatternCount = Math.max(
    0,
    requiredPatternCount - currentSession.project.transport.patternCount,
  );
  const tempoMismatch = Boolean(
    result?.notes.length && result.bpm !== currentSession.project.transport.bpm,
  );
  const working = status === 'decoding' || status === 'analyzing';
  const signalQuality = result?.diagnostics?.quality ?? 'unpitched';
  const recordingSignal = inputPeak >= 0.985
    ? { label: 'Lower the input', tone: 'text-[var(--danger)]' }
    : livePitch
      ? { label: `${livePitch} locked`, tone: 'text-[var(--success)]' }
      : inputLevel < 0.035
        ? { label: 'Move closer', tone: 'text-[var(--warning)]' }
        : { label: 'Hold one pitch', tone: 'text-[var(--accent)]' };

  if (!open) return null;

  return (
    <div
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(4,7,11,0.78)] p-2 backdrop-blur-sm sm:p-4"
      aria-label="Transcribe a melody"
      onClick={() => leaveWith(handleClose)}
      role="dialog"
    >
      <div
        ref={transcriberDialogRef}
        className="surface-panel-strong flex max-h-[94vh] w-[min(1100px,98vw)] flex-col overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.52)]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="shrink-0 border-b border-[var(--border-soft)] px-4 py-4 sm:px-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[var(--accent)]">
                <AudioWaveform className="h-4 w-4" />
                <span className="section-label text-[var(--accent)]">Transcribe a melody</span>
              </div>
              <p className="mt-1.5 max-w-[68ch] text-[13px] leading-5 text-[var(--text-secondary)]">
                Turns one sung or played line into notes you can edit. Chords and full songs do not read well. Audio stays on this device.
              </p>
            </div>
            <button
              aria-label="Close transcriber"
              className="ghost-icon-button flex h-9 w-9 shrink-0 items-center justify-center"
              data-ui-sound="nav"
              onClick={() => leaveWith(handleClose)}
              type="button"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <section className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <button
              className="group flex min-h-[74px] items-center gap-3 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-4 py-3 text-left transition-colors hover:border-[rgba(114,217,255,0.35)] hover:bg-[rgba(114,217,255,0.05)] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={working || status === 'recording' || status === 'requesting'}
              onClick={() => leaveWith(() => fileInputRef.current?.click())}
              type="button"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.03)] text-[var(--accent)]">
                <Upload className="h-4 w-4" />
              </span>
              <span>
                <span className="block text-[12px] font-semibold text-[var(--text-primary)]">Upload audio</span>
                <span className="mt-1 block text-[11px] leading-4 text-[var(--text-tertiary)]">WAV, MP3, M4A, or WebM · up to 100 MB</span>
              </span>
            </button>
            {status === 'recording' ? (
              <button
                className="flex min-h-[74px] items-center gap-3 rounded-[3px] border border-[rgba(248,113,113,0.4)] bg-[rgba(248,113,113,0.08)] px-4 py-3 text-left"
                onClick={stopRecording}
                type="button"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] border border-[rgba(248,113,113,0.35)] text-[var(--danger)]">
                  <Square className="h-4 w-4 fill-current" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-3 text-[12px] font-semibold text-[var(--text-primary)]">
                    <span>Stop recording</span>
                    <span className="font-mono text-[var(--danger)]">{formatDuration(recordingElapsed)} / 1:30</span>
                  </span>
                  <span className="mt-2 block h-1.5 overflow-hidden rounded-[2px] bg-[rgba(255,255,255,0.08)]">
                    <span
                      className="block h-full rounded-[2px] bg-[var(--danger)] transition-[width] duration-75"
                      style={{ width: `${Math.max(2, inputLevel * 100)}%` }}
                    />
                  </span>
                  <span className={`mt-1.5 block font-mono text-[9px] uppercase tracking-[0.12em] ${recordingSignal.tone}`}>
                    {recordingSignal.label}
                  </span>
                </span>
              </button>
            ) : (
              <button
                className="group flex min-h-[74px] items-center gap-3 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-4 py-3 text-left transition-colors hover:border-[rgba(248,113,113,0.35)] hover:bg-[rgba(248,113,113,0.05)] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={working || status === 'requesting'}
                onClick={() => leaveWith(() => void startRecording())}
                type="button"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.03)] text-[var(--danger)]">
                  <Mic className="h-4 w-4" />
                </span>
                <span>
                  <span className="block text-[12px] font-semibold text-[var(--text-primary)]">{status === 'requesting' ? 'Waiting for microphone…' : 'Record a phrase'}</span>
                  <span className="mt-1 block text-[11px] leading-4 text-[var(--text-tertiary)]">Up to 90 seconds</span>
                </span>
              </button>
            )}
            <input
              accept="audio/*"
              className="hidden"
              onChange={handleFileChosen}
              ref={fileInputRef}
              type="file"
            />
          </section>

          {status === 'requesting' ? (
            <button className="control-chip mt-3 px-3 py-2 text-[11px]" onClick={resetState} type="button">Cancel</button>
          ) : null}

          {status === 'idle' || status === 'error' ? (
            <div className="mt-5">
              <SavedRecordings onTranscribe={(blob, name) => leaveWith(() => void ingestAudio(blob, name, true))} />
            </div>
          ) : null}

          {status === 'recording' ? (
            <section className="mt-4 rounded-[3px] border border-[rgba(248,113,113,0.25)] bg-[rgba(248,113,113,0.04)] px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--text-primary)]">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--danger)]" />
                    Listening for one melody line
                  </div>
                  <p className="mt-2 text-[11px] leading-5 text-[var(--text-secondary)]">
                    Sing, hum, whistle, or play a single lead part. A steady room level and a small pause between notes give the cleanest result.
                  </p>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                  <Clock3 className="h-3.5 w-3.5" />
                  {Math.max(0, Math.ceil(MAX_RECORDING_SECONDS - recordingElapsed))}s left
                </div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2">
                <RecordingStat
                  label="Input peak"
                  tone={inputPeak >= 0.985 ? 'danger' : inputPeak >= 0.08 ? 'good' : 'warning'}
                  value={`${Math.round(inputPeak * 100)}%`}
                />
                <RecordingStat
                  label="Pitch"
                  tone={livePitch ? 'good' : 'neutral'}
                  value={livePitch ?? 'Searching'}
                />
                <RecordingStat
                  label="Pitched audio"
                  tone={pitchedSeconds >= 0.6 ? 'good' : 'neutral'}
                  value={`${pitchedSeconds.toFixed(1)}s`}
                />
              </div>
            </section>
          ) : null}

          {working ? (
            <section className="mt-4 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-4 py-8 text-center">
              <Loader className="mx-auto h-5 w-5 animate-spin text-[var(--accent)]" />
              <div className="mt-3 text-[13px] font-medium text-[var(--text-primary)]">
                {status === 'decoding' ? 'Preparing the audio' : 'Mapping pitch onto the note grid'}
              </div>
              <p className="mt-2 text-[11px] leading-5 text-[var(--text-tertiary)]">
                {status === 'analyzing' ? 'The analyzer is running in the background, so the rest of the studio stays responsive.' : 'Reading the source and building a local waveform preview.'}
              </p>
              <button className="control-chip mt-3 px-3 py-2 text-[11px]" onClick={cancelCurrentAnalysis} type="button">Cancel</button>
            </section>
          ) : null}

          {status === 'error' ? (
            <section className="mt-4 flex items-start gap-3 rounded-[3px] border border-[rgba(248,113,113,0.3)] bg-[rgba(248,113,113,0.07)] px-4 py-4 text-[12px] leading-5 text-[var(--danger)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-semibold">That did not work</div>
                <div className="mt-1 text-[var(--text-secondary)]">{errorMessage}</div>
                {sourceAudio ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button className="control-chip min-h-9 px-3 py-1.5 text-[11px]" onClick={() => void ingestAudio(sourceAudio.blob, sourceLabel, sourceAudio.kept)} type="button">Try again</button>
                    <button className="control-chip min-h-9 px-3 py-1.5 text-[11px]" onClick={() => downloadBlob(sourceAudio.blob, recordingFileName(sourceName(sourceLabel), sourceAudio.blob.type))} type="button">Download the audio</button>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {status === 'ready' && result ? (
            <div className="mt-4 grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]">
              <div className="grid content-start gap-3">
                <section className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] p-4">
                  <div className="flex items-center gap-2">
                    <FileAudio className="h-4 w-4 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="section-label">Original audio</div>
                      <div className="mt-1 truncate text-[12px] font-medium text-[var(--text-primary)]">{sourceLabel}</div>
                    </div>
                  </div>
                  {peaks.length > 0 ? (
                    <div className="mt-3">
                      <WaveformStrip
                        peaks={peaks}
                        strength={result.diagnostics ? Math.min(1, result.diagnostics.peakLevel * 8) : 1}
                      />
                    </div>
                  ) : null}
                  {sourceUrl ? <audio className="mt-3 h-9 w-full" controls preload="metadata" src={sourceUrl} /> : null}
                  {sourceAudio && !sourceAudio.kept ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button className="control-chip flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-[11px]" disabled={isKeeping} onClick={() => void keepSource()} type="button">
                        <Check className="h-3.5 w-3.5" /> {isKeeping ? 'Saving…' : 'Keep recording'}
                      </button>
                      <button className="control-chip flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-[11px]" onClick={() => downloadBlob(sourceAudio.blob, recordingFileName(laneName, sourceAudio.blob.type))} type="button">
                        <Download className="h-3.5 w-3.5" /> .{recordingExtension(sourceAudio.blob.type)}
                      </button>
                    </div>
                  ) : null}
                  {sourceMessage ? <p className="mt-2 text-[12px] leading-5 text-[var(--warning)]" role="alert">{sourceMessage}</p> : null}
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <ResultStat label="Notes" value={String(result.notes.length)} />
                    <ResultStat label="Tempo" value={result.notes.length > 0 ? `${result.bpm}` : '—'} />
                    <ResultStat label="Read" value={`${confidencePercent}%`} />
                    <ResultStat label="Signal" value={formatSignalQuality(signalQuality)} />
                  </div>
                  <p className="mt-3 text-[11px] leading-5 text-[var(--text-secondary)]">{result.summary}</p>
                  {result.polyphonic ? (
                    <div className="mt-3 flex items-start gap-2 rounded-[3px] border border-[rgba(245,158,11,0.28)] bg-[rgba(245,158,11,0.07)] px-3 py-2 text-[10px] leading-4 text-[var(--text-secondary)]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                      <span>A layered mix was detected. This preview follows its strongest melody, so review the note row before placing it.</span>
                    </div>
                  ) : null}
                </section>

                <section className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
                      <span className="section-label">Adjust the reading</span>
                    </div>
                    {analysisDirty ? <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-[var(--warning)]">Not applied yet</span> : null}
                  </div>
                  <label className="mt-3 grid gap-1.5">
                    <span className="flex items-center justify-between text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                      <span>Tempo</span>
                      <button
                        className="text-[var(--accent)] hover:text-[var(--text-primary)]"
                        onClick={() => applyTempo(String(songBpm))}
                        type="button"
                      >
                        Use song {songBpm}
                      </button>
                    </span>
                    <div className="flex gap-2">
                      <input
                        aria-label="Transcription tempo"
                        className="control-field h-9 min-w-0 flex-1 px-3 text-xs"
                        inputMode="numeric"
                        max={220}
                        min={40}
                        onBlur={() => applyTempo(tempoDraft)}
                        onChange={(event) => setTempoDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') applyTempo(tempoDraft);
                        }}
                        value={tempoDraft}
                      />
                      <button className="control-chip px-3 text-[10px] uppercase tracking-[0.12em]" disabled={heardTempo === null || heardTempo === result.bpm} onClick={() => applyTempo(String(heardTempo ?? ''))} type="button">Heard{heardTempo ? ` ${heardTempo}` : ''}</button>
                    </div>
                  </label>
                  <label className="mt-3 grid gap-1.5">
                    <span className="flex items-center justify-between text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
                      <span>Sensitivity</span>
                      <span>{Math.round(sensitivity * 100)}%</span>
                    </span>
                    <input
                      aria-label="Transcription sensitivity"
                      max={1}
                      min={0}
                      onChange={(event) => setSensitivity(Number(event.target.value))}
                      step={0.05}
                      type="range"
                      value={sensitivity}
                    />
                  </label>
                  <div className="mt-3">
                    <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--text-tertiary)]">Shortest note</div>
                    <div className="mt-2 grid grid-cols-3 gap-1.5">
                      {[{ label: '1/16', steps: 1 }, { label: '1/8', steps: 2 }, { label: '1/4', steps: 4 }].map((option) => (
                        <button
                          aria-pressed={minNoteSteps === option.steps}
                          className="control-chip h-8 px-2 text-[10px] font-semibold uppercase tracking-[0.12em]"
                          data-active={minNoteSteps === option.steps ? 'true' : 'false'}
                          key={option.steps}
                          onClick={() => setMinNoteSteps(option.steps)}
                          type="button"
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    className="control-chip mt-3 flex h-9 w-full items-center justify-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em]"
                    data-active={analysisDirty ? 'true' : 'false'}
                    disabled={!analysisDirty}
                    onClick={() => analyzeAgain(sensitivity, minNoteSteps)}
                    type="button"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Read the audio again
                  </button>
                </section>
              </div>

              <section className="min-w-0 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="section-label">Notes heard</div>
                    <p className="mt-1 text-[11px] leading-5 text-[var(--text-secondary)]">Click a note to hear it. Drag to move it, or drag its right edge to change its length.</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      aria-pressed={previewingPhrase}
                      className="control-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]"
                      data-active={previewingPhrase ? 'true' : 'false'}
                      disabled={result.notes.length === 0}
                      onClick={previewingPhrase ? stopPhrasePreview : () => void previewPhrase()}
                      title="Plays the notes on a synth, exactly as they will be placed"
                      type="button"
                    >
                      {previewingPhrase ? <Square className="h-3 w-3 fill-current" /> : <Play className="h-3 w-3 fill-current" />}
                      {previewingPhrase ? 'Stop' : 'Play notes'}
                    </button>
                    <button className="control-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]" onClick={addManualNote} type="button">
                      <Plus className="h-3 w-3" /> Add note
                    </button>
                    <button
                      className="control-chip px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]"
                      disabled={result.notes.length === 0 || firstPhraseStep === 0}
                      onClick={movePhraseToStart}
                      type="button"
                    >
                      Move to start
                    </button>
                    <button className="control-chip px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]" disabled={result.notes.length === 0} onClick={() => transposeAll(-12)} type="button">Oct -</button>
                    <button className="control-chip px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]" disabled={result.notes.length === 0} onClick={() => transposeAll(12)} type="button">Oct +</button>
                    <button
                      className="control-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]"
                      disabled={editHistory.length === 0}
                      onClick={undoEdit}
                      type="button"
                    >
                      <Undo2 className="h-3 w-3" /> Undo edit
                    </button>
                    <button
                      className="control-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em]"
                      disabled={redoHistory.length === 0}
                      onClick={redoEdit}
                      type="button"
                    >
                      <Redo2 className="h-3 w-3" /> Redo
                    </button>
                    <button
                      className="control-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em] text-[var(--danger)]"
                      disabled={result.notes.length === 0}
                      onClick={clearNotes}
                      type="button"
                    >
                      <Trash2 className="h-3 w-3" /> Clear
                    </button>
                  </div>
                </div>

                {result.notes.length > 0 ? (
                  <div className="mt-4">
                    <TranscriptionTimeline
                      notes={result.notes}
                      onDelete={(index) => commitEdit(result.notes.filter((_, candidate) => candidate !== index), index)}
                      onUndo={undoEdit}
                      onRedo={redoEdit}
                      onEdit={(index, pitch, start, duration) => commitEdit(result.notes.map((note, candidate) => candidate === index
                        ? asPlacedByHand({ ...transposeNote(note, pitch), startStep: Math.max(0, note.startStep + start), durationSteps: Math.max(1, Math.min(NOTE_GATE_MAX, note.durationSteps + duration)) })
                        : note), index)}
                      onSelect={(index) => {
                        setSelectedNoteIndex(index);
                        const note = result.notes[index];
                        if (note) void auditionInstrumentNote(inferMelodyTrackType(result.notes), note.note, note.velocity);
                      }}
                      selectedIndex={selectedNoteIndex}
                    />
                    {selectedNote ? (
                      <NoteInspector
                        note={selectedNote}
                        noteNumber={(selectedNoteIndex ?? 0) + 1}
                        onAudition={auditionSelected}
                        onDelete={deleteSelectedNote}
                        onDurationChange={(steps) => updateSelectedNote((note) => asPlacedByHand({ ...note, durationSteps: Math.max(1, Math.min(NOTE_GATE_MAX, note.durationSteps + steps)) }))}
                        onPitchChange={(semitones) => updateSelectedNote((note) => transposeNote(note, semitones))}
                        onStartChange={(steps) => updateSelectedNote((note) => asPlacedByHand({ ...note, startStep: Math.max(0, note.startStep + steps) }))}
                      />
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-4 rounded-[3px] border border-dashed border-[var(--border-soft)] px-4 py-8 text-center">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">No clear notes yet</div>
                    <p className="mx-auto mt-2 max-w-[56ch] text-[11px] leading-5 text-[var(--text-tertiary)]">
                      {signalQuality === 'silent'
                        ? 'The source is nearly silent. Record again and wait until the pitch readout locks before stopping.'
                        : signalQuality === 'quiet'
                          ? 'A melody may be hiding in this quiet take. Run the recovery pass, then remove any extra notes it catches.'
                          : 'Sound was present, but it did not hold one pitch long enough. Try recovery or begin the lane manually.'}
                    </p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      <button
                        className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em]"
                        onClick={signalQuality === 'silent' ? () => leaveWith(() => void startRecording()) : rescueQuietTake}
                        type="button"
                      >
                        {signalQuality === 'silent' ? <Mic className="h-3.5 w-3.5" /> : <Wand2 className="h-3.5 w-3.5" />}
                        {signalQuality === 'silent' ? 'Record again' : 'Recover this take'}
                      </button>
                      <button className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.12em]" onClick={addManualNote} type="button">
                        <Plus className="h-3.5 w-3.5" /> Add C4 manually
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-4 grid gap-4 border-t border-[var(--border-soft)] pt-4 sm:grid-cols-[minmax(0,1fr)_220px]">
                  <label className="grid content-start gap-1.5">
                    <span className="section-label">Lane name</span>
                    <input
                      className="control-field h-10 px-3 text-sm"
                      maxLength={48}
                      onChange={(event) => setLaneName(event.target.value)}
                      value={laneName}
                    />
                  </label>
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="section-label">Place in song</span>
                      {placementPattern !== currentSession.project.transport.currentPattern ? (
                        <button
                          className="font-mono text-[9px] uppercase tracking-[0.12em] text-[var(--accent)]"
                          onClick={() => setPlacementPattern(currentSession.project.transport.currentPattern)}
                          type="button"
                        >
                          Use current
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-1.5 flex h-10 items-center justify-between rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] px-1.5">
                      <button
                        aria-label="Place one pattern earlier"
                        className="ghost-icon-button flex h-7 w-7 items-center justify-center"
                        disabled={placementPattern <= 0}
                        onClick={() => setPlacementPattern((current) => Math.max(0, current - 1))}
                        type="button"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">Pattern {placementPattern + 1}</span>
                      <button
                        aria-label="Place one pattern later"
                        className="ghost-icon-button flex h-7 w-7 items-center justify-center"
                        disabled={placementPattern >= currentSession.project.transport.patternCount - 1}
                        onClick={() => setPlacementPattern((current) => Math.min(currentSession.project.transport.patternCount - 1, current + 1))}
                        type="button"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-1.5 text-[9px] leading-4 text-[var(--text-tertiary)]">
                      {addedPatternCount > 0
                        ? `Placement adds ${addedPatternCount} pattern${addedPatternCount === 1 ? '' : 's'} to fit the ending.`
                        : 'The existing song length can hold this phrase.'}
                    </p>
                  </div>
                </div>

                {tempoMismatch ? (
                  <fieldset className="mt-4">
                    <legend className="section-label">You performed at about {result.bpm} BPM. The song is {songBpm}.</legend>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {([
                        ['recorded-speed', 'Keep my speed', 'Sounds as you performed it. Notes snap to the song’s grid.'],
                        ['song-tempo', `Follow the song at ${songBpm}`, `Keeps your beats. Plays ${songBpm > result.bpm ? 'faster' : 'slower'} than you performed it.`],
                      ] as const).map(([value, label, detail]) => (
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-[3px] border border-[var(--border-soft)] px-3 py-2.5 has-[:checked]:border-[var(--accent)]" key={value}>
                          <input
                            checked={timing === value}
                            className="mt-1"
                            name="transcription-timing"
                            onChange={() => {
                              stopPhrasePreview();
                              setTiming(value);
                            }}
                            type="radio"
                          />
                          <span>
                            <span className="block text-[12px] font-medium text-[var(--text-primary)]">{label}</span>
                            <span className="mt-0.5 block text-[11px] leading-4 text-[var(--text-secondary)]">{detail}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
              </section>
            </div>
          ) : null}
        </div>

        {status === 'ready' ? <footer className="shrink-0 border-t border-[var(--border-soft)] bg-[var(--bg-panel-strong)] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {status === 'ready' ? (
                <button className="control-chip px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em]" onClick={() => leaveWith(resetState)} type="button">Start over</button>
              ) : null}
            </div>
            <div className="flex flex-1 flex-wrap justify-end gap-2">
              <button
                className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em]"
                disabled={status !== 'ready' || !result?.notes.length || shelfSaved || analysisDirty}
                onClick={saveToShelf}
                type="button"
              >
                {shelfSaved ? <Check className="h-3.5 w-3.5" /> : <ListPlus className="h-3.5 w-3.5" />}
                {shelfSaved ? 'Saved to shelf' : 'Save to shelf'}
              </button>
              <button
                className="control-chip flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.14em]"
                disabled={status !== 'ready' || !result?.notes.length || analysisDirty}
                onClick={startNewProject}
                type="button"
              >
                <Wand2 className="h-3.5 w-3.5" />
                Start new project
              </button>
              <button
                className="control-chip flex items-center gap-2 px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.14em]"
                data-active={status === 'ready' && Boolean(result?.notes.length) && canAppend && !analysisDirty ? 'true' : 'false'}
                disabled={status !== 'ready' || !result?.notes.length || !canAppend || analysisDirty}
                onClick={addLaneToSong}
                title={analysisDirty
                  ? 'Read the audio again first, or put the settings back'
                  : canAppend
                    ? `Add at Pattern ${startPattern + 1} without replacing the song`
                    : 'The phrase is too long to fit after this pattern'}
                type="button"
              >
                <Plus className="h-3.5 w-3.5" />
                Add lane at P{startPattern + 1}
              </button>
            </div>
          </div>
          {!canAppend && status === 'ready' && result?.notes.length ? (
            <div className="mt-2 text-right text-[10px] text-[var(--warning)]">This phrase extends past Pattern {MAX_PATTERN_COUNT}; start it as a new project or shorten the source.</div>
          ) : null}
        </footer> : null}
        {pendingLeave ? (
          <KeepRecordingPrompt
            detail={hasUnkeptRecording
              ? (hasUnusedEdits ? 'Your note changes are not saved with it.' : undefined)
              : 'They have not been added to a song.'}
            isSaving={isKeeping}
            onDiscard={() => {
              setPendingLeave(null);
              pendingLeave.next();
            }}
            onKeep={sourceAudio && !sourceAudio.kept ? () => {
              void keepSource().then((kept) => {
                setPendingLeave(null);
                if (kept) pendingLeave.next();
              });
            } : undefined}
            onStay={() => setPendingLeave(null)}
            title={status === 'recording' ? 'Stop and discard this recording?' : hasUnkeptRecording ? 'Keep this recording?' : 'Discard your changed notes?'}
          />
        ) : null}
      </div>
    </div>
  );
};

const ResultStat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.02)] px-2.5 py-2">
    <div className="font-mono text-[8px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{label}</div>
    <div className="mt-1 font-mono text-xs font-semibold text-[var(--text-primary)]">{value}</div>
  </div>
);

const formatSignalQuality = (quality: NonNullable<TranscriptionResult['diagnostics']>['quality']) => ({
  clipping: 'Too hot',
  good: 'Good',
  quiet: 'Quiet',
  silent: 'Silent',
  unpitched: 'Unpitched',
}[quality]);

const RecordingStat = ({
  label,
  tone,
  value,
}: {
  label: string;
  tone: 'danger' | 'good' | 'neutral' | 'warning';
  value: string;
}) => {
  const color = tone === 'danger'
    ? 'var(--danger)'
    : tone === 'good'
      ? 'var(--success)'
      : tone === 'warning'
        ? 'var(--warning)'
        : 'var(--text-secondary)';
  return (
    <div className="min-w-0 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.28)] px-3 py-2">
      <div className="truncate font-mono text-[8px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{label}</div>
      <div className="mt-1 truncate font-mono text-[10px] font-semibold" style={{ color }}>{value}</div>
    </div>
  );
};

const WaveformStrip = ({ peaks, strength = 1 }: { peaks: number[]; strength?: number }) => (
  <div aria-hidden="true" className="flex h-14 items-center gap-[1px] overflow-hidden rounded-[3px] border border-[var(--border-soft)] bg-[rgba(6,9,13,0.4)] px-2">
    {peaks.map((peak, index) => (
      <span
        className="min-w-0 flex-1 rounded-[1px] bg-[var(--accent)]"
        key={index}
        style={{
          height: `${Math.max(3, Math.round(peak * strength * 100))}%`,
          opacity: 0.2 + peak * strength * 0.65,
        }}
      />
    ))}
  </div>
);

const TranscriptionTimeline = ({
  notes,
  onEdit,
  onDelete,
  onUndo,
  onRedo,
  onSelect,
  selectedIndex,
}: {
  notes: TranscriptionNote[];
  onEdit: (index: number, pitch: number, start: number, duration: number) => void;
  onDelete: (index: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSelect: (index: number) => void;
  selectedIndex: number | null;
}) => {
  const totalSteps = Math.max(16, notes.reduce((max, note) => Math.max(max, note.startStep + note.durationSteps), 0));
  const gesture = useRef<{ index: number; x: number; y: number; resize: boolean; pitch: number; steps: number } | null>(null);
  const [dragPreview, setDragPreview] = useState<{ index: number; pitch: number; steps: number; resize: boolean } | null>(null);
  const suppressClick = useRef(false);
  const minMidi = Math.min(...notes.map((note) => note.midi));
  const maxMidi = Math.max(...notes.map((note) => note.midi));
  const pitchSpan = Math.max(6, maxMidi - minMidi + 4);
  const timelineWidth = Math.max(620, totalSteps * 18);
  const gridSteps = Array.from({ length: Math.floor(totalSteps / 4) + 1 }, (_, index) => index * 4);

  return (
    <div className="overflow-x-auto rounded-[3px] border border-[var(--border-soft)] bg-[rgba(5,8,12,0.58)]">
      <div className="relative h-[210px]" style={{ width: `${timelineWidth}px` }}>
        {gridSteps.map((step) => (
          <span
            className="absolute inset-y-0 border-l border-[rgba(255,255,255,0.055)]"
            key={step}
            style={{ left: `${(step / totalSteps) * 100}%` }}
          >
            <span className="absolute left-1 top-1 font-mono text-[8px] text-[var(--text-tertiary)]">{step + 1}</span>
          </span>
        ))}
        {[0, 1, 2, 3].map((row) => (
          <span className="absolute inset-x-0 border-t border-[rgba(255,255,255,0.035)]" key={row} style={{ top: `${25 * (row + 1)}%` }} />
        ))}
        {notes.map((note, index) => {
          const top = 12 + ((maxMidi + 2 - note.midi) / pitchSpan) * 166;
          const left = (note.startStep / totalSteps) * timelineWidth;
          const width = Math.max(18, (note.durationSteps / totalSteps) * timelineWidth - 2);
          const selected = selectedIndex === index;
          return (
            <button
              aria-label={`${note.note}, step ${note.startStep + 1}, length ${note.durationSteps}`}
              aria-pressed={selected}
              className="absolute flex h-7 items-center overflow-hidden rounded-[2px] border px-2 text-left font-mono text-[9px] font-semibold transition-colors"
              key={index}
              onClick={() => {
                if (suppressClick.current) { suppressClick.current = false; return; }
                onSelect(index);
              }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const box = event.currentTarget.getBoundingClientRect();
                gesture.current = { index, x: event.clientX, y: event.clientY, resize: event.clientX >= box.right - Math.min(10, box.width / 3), pitch: 0, steps: 0 };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const current = gesture.current;
                if (!current || current.index !== index) return;
                current.pitch = current.resize ? 0 : Math.max(24 - note.midi, Math.min(108 - note.midi, Math.round((current.y - event.clientY) * pitchSpan / 166)));
                const steps = Math.round((event.clientX - current.x) * totalSteps / timelineWidth);
                current.steps = current.resize ? Math.max(1 - note.durationSteps, Math.min(NOTE_GATE_MAX - note.durationSteps, steps)) : Math.max(-note.startStep, steps);
                setDragPreview({ index, pitch: current.pitch, steps: current.steps, resize: current.resize });
              }}
              onPointerUp={() => {
                const current = gesture.current;
                gesture.current = null;
                setDragPreview(null);
                if (!current || (!current.pitch && !current.steps)) return;
                suppressClick.current = true;
                onEdit(index, current.pitch, current.resize ? 0 : current.steps, current.resize ? current.steps : 0);
              }}
              onPointerCancel={() => { gesture.current = null; setDragPreview(null); }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.shiftKey) onRedo(); else onUndo();
                  return;
                }
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key === 'Delete' || event.key === 'Backspace') {
                  event.preventDefault();
                  event.stopPropagation();
                  onDelete(index);
                  return;
                }
                const direction = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1;
                if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
                onEdit(index, vertical ? direction * (event.shiftKey ? 12 : 1) : 0,
                  !vertical && !event.shiftKey ? direction : 0,
                  !vertical && event.shiftKey ? direction : 0);
              }}
              style={{
                background: selected ? 'rgba(114,217,255,0.3)' : 'rgba(114,217,255,0.13)',
                borderColor: selected ? 'rgba(181,238,255,0.95)' : 'rgba(114,217,255,0.35)',
                color: selected ? 'rgb(226,248,255)' : 'var(--text-secondary)',
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                touchAction: 'none',
                cursor: 'grab',
                transform: dragPreview?.index === index && !dragPreview.resize ? `translate(${dragPreview.steps * timelineWidth / totalSteps}px, ${-dragPreview.pitch * 166 / pitchSpan}px)` : undefined,
                ...(dragPreview?.index === index && dragPreview.resize ? { width: `${Math.max(18, width + dragPreview.steps * timelineWidth / totalSteps)}px` } : {}),
              }}
              title={`${note.note}. Drag to move; drag the right edge to resize. Arrow keys change pitch and timing. Shift with arrows changes octave or length.`}
              type="button"
            >
              {width >= 34 ? note.note : ''}
              <span aria-hidden="true" className="absolute inset-y-1 right-0 w-2 cursor-ew-resize border-r-2 border-current opacity-60" />
            </button>
          );
        })}
      </div>
    </div>
  );
};

const NoteInspector = ({
  note,
  noteNumber,
  onAudition,
  onDelete,
  onDurationChange,
  onPitchChange,
  onStartChange,
}: {
  note: TranscriptionNote;
  noteNumber: number;
  onAudition: () => void;
  onDelete: () => void;
  onDurationChange: (steps: number) => void;
  onPitchChange: (semitones: number) => void;
  onStartChange: (steps: number) => void;
}) => (
  <div className="mt-3 grid gap-3 rounded-[3px] border border-[rgba(114,217,255,0.2)] bg-[rgba(114,217,255,0.045)] p-3 lg:grid-cols-[150px_minmax(0,1fr)_auto] lg:items-center">
    <div className="flex items-center gap-3">
      <button aria-label={`Play ${note.note}`} className="ghost-icon-button flex h-9 w-9 shrink-0 items-center justify-center text-[var(--accent)]" onClick={onAudition} type="button">
        <Play className="h-3.5 w-3.5 fill-current" />
      </button>
      <div>
        <div className="section-label">Note {noteNumber}</div>
        <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">{note.note}</div>
      </div>
    </div>
    <div className="grid gap-2 sm:grid-cols-3">
      <Stepper label="Pitch" onDecrease={() => onPitchChange(-1)} onIncrease={() => onPitchChange(1)} value="1 semi" />
      <Stepper label="Start" onDecrease={() => onStartChange(-1)} onIncrease={() => onStartChange(1)} value={`Step ${note.startStep + 1}`} />
      <Stepper label="Length" onDecrease={() => onDurationChange(-1)} onIncrease={() => onDurationChange(1)} value={`${note.durationSteps} step${note.durationSteps === 1 ? '' : 's'}`} />
    </div>
    <button className="control-chip flex h-9 items-center justify-center gap-2 px-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--danger)]" onClick={onDelete} type="button">
      <Trash2 className="h-3.5 w-3.5" /> Delete
    </button>
  </div>
);

const Stepper = ({
  label,
  onDecrease,
  onIncrease,
  value,
}: {
  label: string;
  onDecrease: () => void;
  onIncrease: () => void;
  value: string;
}) => (
  <div className="min-w-0 rounded-[3px] border border-[var(--border-soft)] bg-[rgba(255,255,255,0.025)] p-2">
    <div className="truncate text-center font-mono text-[8px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">{label}</div>
    <div className="mt-1 flex items-center justify-between gap-1">
      <button aria-label={`Decrease ${label.toLowerCase()}`} className="ghost-icon-button flex h-7 w-7 shrink-0 items-center justify-center" onClick={onDecrease} type="button"><Minus className="h-3 w-3" /></button>
      <span className="truncate text-center font-mono text-[9px] text-[var(--text-secondary)]">{value}</span>
      <button aria-label={`Increase ${label.toLowerCase()}`} className="ghost-icon-button flex h-7 w-7 shrink-0 items-center justify-center" onClick={onIncrease} type="button"><Plus className="h-3 w-3" /></button>
    </div>
  </div>
);
