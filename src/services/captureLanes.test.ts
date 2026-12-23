import { describe, expect, it } from 'vitest';

import { editorReducer } from '../context/editor/reducer/editorReducer';
import type { EditorState } from '../context/editor/editorTypes';
import { sampleFingerprint } from '../audio/sampleLibrary';
import { cloneProject, normalizeProject, type StudioSession } from '../project/schema';
import { createSessionFromTemplate } from '../project/storage';
import { buildCaptureSuggestions } from './audioRecording';
import { addRecordingLane, addSuggestedLane, applySuggestedVoice } from './captureLanes';

const instrument = {
  dataUrl: `data:audio/wav;base64,${'UklGR'.repeat(4000)}`,
  durationSeconds: 1.5,
  rootNote: 'A3',
  shortened: false,
};
const [suggestion] = buildCaptureSuggestions({
  brightness: 0.3, clarity: 0.9, durationSeconds: 1.4, pitchHz: 220, rmsDb: -18, transientDensity: 0.1,
});
const stateFrom = (session: StudioSession): EditorState => ({
  history: { future: [], past: [], present: session.project },
  ui: session.ui,
});
const commit = (state: EditorState, edit: (session: StudioSession) => StudioSession) => (
  editorReducer(state, { type: 'COMMIT_SESSION', edit })
);

describe('putting a capture into a project', () => {
  it('adds a recording as a lane that one undo removes', () => {
    const start = stateFrom(createSessionFromTemplate('night-transit'));
    const added = commit(start, (session) => addRecordingLane(session, instrument, 'Kettle'));
    const lane = added.history.present.tracks.at(-1)!;

    expect(lane.name).toBe('Kettle');
    expect(lane.source).toMatchObject({ customSampleRootNote: 'A3', engine: 'sample', samplePlayback: 'pitched' });
    const pattern = added.history.present.transport.currentPattern;
    expect(lane.patterns[pattern][0][0].note).toBe('A3');
    const stepSeconds = 60 / added.history.present.transport.bpm / 4;
    expect(lane.patterns[pattern][0][0].gate * stepSeconds).toBeCloseTo(1.5, 1);
    expect(added.history.past).toHaveLength(1);

    const undone = editorReducer(added, { type: 'UNDO' });
    expect(undone.history.present.tracks).toHaveLength(start.history.present.tracks.length);
  });

  it('plays an unpitched recording as it is', () => {
    const session = createSessionFromTemplate('blank-grid');
    const lane = addRecordingLane(session, { ...instrument, rootNote: null }, 'Clap').project.tracks.at(-1)!;
    expect(lane.source.samplePlayback).toBe('oneshot');
  });

  it('changes a voice without touching any notes, in one undo step', () => {
    const start = stateFrom(createSessionFromTemplate('night-transit'));
    const target = start.history.present.tracks.find((track) => track.type === suggestion.trackType)
      ?? start.history.present.tracks[0];
    const changed = commit(start, (session) => applySuggestedVoice(session, target.id, suggestion));
    const after = changed.history.present.tracks.find((track) => track.id === target.id)!;

    expect(after.patterns).toEqual(target.patterns);
    expect(after.params).not.toEqual(target.params);
    expect(changed.history.past).toHaveLength(1);
  });

  it('starts a new synth lane on the captured note', () => {
    const session = createSessionFromTemplate('blank-grid');
    const lane = addSuggestedLane(session, suggestion, 'A3').project.tracks.at(-1)!;
    expect(lane.patterns[session.project.transport.currentPattern][0][0].note).toBe('A3');
    expect(lane.source.customSampleDataUrl).toBeUndefined();
  });

  it('keeps the root note when a project is saved and loaded, and drops a bad one', () => {
    const { project } = addRecordingLane(createSessionFromTemplate('blank-grid'), instrument, 'Kettle');
    const saved = JSON.parse(JSON.stringify(project));
    expect(normalizeProject(saved)?.tracks.at(-1)?.source.customSampleRootNote).toBe('A3');
    saved.tracks.at(-1).source.customSampleRootNote = 'not a note';
    expect(normalizeProject(saved)?.tracks.at(-1)?.source.customSampleRootNote).toBeUndefined();
  });

  it('copies a project for undo without copying its audio', () => {
    const { project } = addRecordingLane(createSessionFromTemplate('blank-grid'), instrument, 'Kettle');
    const copy = cloneProject(project);
    expect(copy).toEqual(project);
    expect(copy.tracks.at(-1)).not.toBe(project.tracks.at(-1));
    copy.tracks.at(-1)!.source.sampleGain = 0.2;
    expect(project.tracks.at(-1)!.source.sampleGain).toBe(1);
  });

  it('tells two recordings of the same length apart', () => {
    const first = 'a'.repeat(60_000);
    const second = `${'a'.repeat(30_000)}${'b'.repeat(30_000)}`;
    expect(sampleFingerprint(first)).not.toBe(sampleFingerprint(second));
    expect(sampleFingerprint(first)).toBe(sampleFingerprint(first));
  });
});
