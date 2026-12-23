// Pure edits that put a capture into a project. Each returns a whole new
// session, so the caller can apply it as one undo step.

import {
  createArrangerClip,
  createStepEvent,
  createTrack,
  defaultNoteForTrack,
  getTrackVoicePresetDefinitions,
  type StudioSession,
  type Track,
} from '../project/schema';
import { clampNoteGate } from '../utils/noteEditing';
import {
  captureSuggestionControlsToTrackParams,
  captureSuggestionControlsToTrackSource,
  type CaptureSuggestion,
} from './audioRecording';
import type { RecordedInstrument } from './recordingInstrument';

const withSuggestedVoice = (track: Track, suggestion: CaptureSuggestion): Track => {
  const preset = getTrackVoicePresetDefinitions(track.type)
    .find((candidate) => candidate.id === suggestion.presetId);
  return {
    ...track,
    params: {
      ...track.params,
      ...preset?.params,
      ...captureSuggestionControlsToTrackParams(suggestion.controls),
    },
    source: {
      ...track.source,
      ...preset?.source,
      ...captureSuggestionControlsToTrackSource(suggestion.controls),
    },
  };
};

const withNewLane = (
  session: StudioSession,
  track: Track,
  note: string,
  gate: number,
): StudioSession => {
  const { project, ui } = session;
  const { currentPattern, mode, stepsPerPattern } = project.transport;
  track.patterns[currentPattern][0].push(createStepEvent(note, { gate: clampNoteGate(gate), velocity: 0.82 }));
  return {
    project: {
      ...project,
      arrangerClips: mode === 'SONG'
        ? [...project.arrangerClips, createArrangerClip(track.id, project.transport, {
            beatLength: stepsPerPattern,
            patternIndex: currentPattern,
            startBeat: 0,
          })]
        : project.arrangerClips,
      tracks: [...project.tracks, track],
    },
    ui: { ...ui, activeView: 'SEQUENCER', selectedTrackId: track.id },
  };
};

/** Give an existing lane the suggested voice. Its notes are left alone. */
export const applySuggestedVoice = (
  session: StudioSession,
  trackId: string,
  suggestion: CaptureSuggestion,
): StudioSession => ({
  project: {
    ...session.project,
    tracks: session.project.tracks.map((track) => (
      track.id === trackId ? withSuggestedVoice(track, suggestion) : track
    )),
  },
  ui: { ...session.ui, selectedTrackId: trackId },
});

/** A new synth lane with the suggested voice and the captured note on step 1. */
export const addSuggestedLane = (
  session: StudioSession,
  suggestion: CaptureSuggestion,
  note: string | null,
): StudioSession => {
  const { patternCount, stepsPerPattern } = session.project.transport;
  const track = withSuggestedVoice(
    createTrack(suggestion.trackType, { patternCount, stepsPerPattern }),
    suggestion,
  );
  return withNewLane(session, track, note ?? suggestion.note ?? defaultNoteForTrack(track), 1.5);
};

/** A new sampler lane that plays the recording itself, once, from step 1. */
export const addRecordingLane = (
  session: StudioSession,
  instrument: RecordedInstrument,
  name: string,
): StudioSession => {
  const { bpm, patternCount, stepsPerPattern } = session.project.transport;
  const rootNote = instrument.rootNote ?? 'C4';
  const track = createTrack(instrument.rootNote ? 'lead' : 'fx', {
    name: name.trim().slice(0, 40) || 'My recording',
    // Start clean. The lane should sound like what was recorded.
    params: {
      attack: 0.001,
      bitCrush: 0,
      chorusSend: 0,
      cutoff: 18_000,
      delaySend: 0,
      distortion: 0,
      filterEnvAmount: 0,
      resonance: 0.1,
      reverbSend: 0,
      vibratoDepth: 0,
    },
    patternCount,
    source: {
      customSampleDataUrl: instrument.dataUrl,
      customSampleName: name.trim() || 'My recording',
      customSampleRootNote: rootNote,
      engine: 'sample',
      octaveShift: 0,
      sampleEnd: 1,
      sampleGain: 1,
      samplePlayback: instrument.rootNote ? 'pitched' : 'oneshot',
      sampleStart: 0,
    },
    stepsPerPattern,
  });
  return withNewLane(session, track, rootNote, instrument.durationSeconds / (60 / bpm / 4));
};
