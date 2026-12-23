import { describe, expect, it } from 'vitest';

import { createSessionFromTemplate } from '../project/storage';
import {
  appendTranscriptionToSession,
  fitNotesToSong,
  placeNotesOnGrid,
  type TranscriptionNote,
  type TranscriptionResult,
} from './songTranscription';

const note = (startStep: number, durationSteps: number, midi = 60): TranscriptionNote => ({
  durationSteps, midi, note: 'C4', startStep, velocity: 0.8,
});
const secondsAt = (step: number, bpm: number) => (step * 60) / bpm / 4;

const phrase: TranscriptionResult = {
  bpm: 96,
  confidence: 1,
  durationSeconds: 5,
  notes: [note(0, 4), note(4, 12), note(16, 4), note(20, 4)],
  polyphonic: false,
  summary: '',
};

describe('placing a performance into a song at another tempo', () => {
  it.each([60, 100, 124, 180])('keeps the recorded speed in a %i BPM song', (songBpm) => {
    const placed = fitNotesToSong(phrase, songBpm, 'recorded-speed');
    const halfStep = secondsAt(0.5, songBpm) + 1e-9;
    placed.forEach((entry, index) => {
      const played = phrase.notes[index];
      expect(Math.abs(secondsAt(entry.startStep, songBpm) - secondsAt(played.startStep, 96))).toBeLessThanOrEqual(halfStep);
      expect(Math.abs(secondsAt(entry.durationSteps, songBpm) - secondsAt(played.durationSteps, 96))).toBeLessThanOrEqual(halfStep);
    });
  });

  it('keeps the beats when the phrase should follow the song', () => {
    expect(fitNotesToSong(phrase, 150, 'song-tempo')).toEqual(phrase.notes);
  });

  it('returns every note to its place after trying another tempo', () => {
    const steps = (notes: TranscriptionNote[]) => notes.map((entry) => [entry.startStep, entry.durationSteps]);
    const there = placeNotesOnGrid(phrase.notes, 96, 151);
    expect(steps(placeNotesOnGrid(there, 151, 96))).toEqual(steps(phrase.notes));
  });

  it('imports a long note at its full length and leaves the song tempo alone', () => {
    const session = createSessionFromTemplate('night-transit');
    const held = { ...phrase, bpm: session.project.transport.bpm, notes: [note(0, 28)] };
    const added = appendTranscriptionToSession(session, held, { startPattern: 0 });
    const lane = added?.session.project.tracks.at(-1);
    expect(lane?.patterns[0][0][0].gate).toBe(28);
    expect(added?.session.project.transport.bpm).toBe(session.project.transport.bpm);
  });
});
