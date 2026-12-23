import { describe, expect, it } from 'vitest';

import {
  addRoom,
  FIXTURE_RATE,
  PHRASES,
  randomPhrase,
  scoreTranscription,
  synthesize,
  VOICES,
  type HeardNote,
  type Score,
  type TrueNote,
  type Voice,
} from './__fixtures__/melodies';
import { transcribeSamples } from './songTranscription';

const listen = (samples: Float32Array): HeardNote[] => {
  const result = transcribeSamples(samples, FIXTURE_RATE, { bpm: 120 });
  return result.notes.map((note) => ({
    duration: note.durationSeconds ?? 0,
    midi: note.midi,
    start: (note.startSeconds ?? 0) + (result.leadInSeconds ?? 0),
  }));
};

const summarize = (scores: Score[]) => {
  const total = (key: keyof Score) => scores.reduce((sum, score) => sum + score[key], 0);
  const matched = total('matched');
  return {
    lengthErrorMs: (1000 * total('lengthErrorTotal')) / matched,
    octaveErrors: total('octaveErrors'),
    onsetErrorMs: (1000 * total('onsetErrorTotal')) / matched,
    precision: matched / (matched + total('invented')),
    recall: matched / (matched + total('missed')),
  };
};

describe('transcription accuracy on generated melodies', () => {
  it.each(Object.keys(VOICES))('finds the right notes at the right times: %s', (voice) => {
    const result = summarize(Object.values(PHRASES).map((phrase) => (
      scoreTranscription(phrase, listen(synthesize(phrase, VOICES[voice])))
    )));

    expect(result.recall).toBeGreaterThanOrEqual(0.97);
    expect(result.precision).toBeGreaterThanOrEqual(0.97);
    expect(result.octaveErrors).toBe(0);
    expect(result.onsetErrorMs).toBeLessThan(25);
    expect(result.lengthErrorMs).toBeLessThan(60);
  });

  const unseen: Array<{ gap: number; high: number; low: number; name: string; room?: boolean; voice: Voice }> = [
    { gap: 0.05, high: 90, low: 76, name: 'whistle', voice: { attack: 0.03, harmonics: [1, 0.05], noise: 0.01, release: 0.05, vibratoCents: 25 } },
    { gap: 0.05, high: 58, low: 43, name: 'low voice', voice: { attack: 0.05, harmonics: [0.4, 1, 0.8, 0.5, 0.3], noise: 0.01, release: 0.06, scoopCents: 120, vibratoCents: 40 } },
    { gap: 0.02, high: 72, low: 55, name: 'barely separated notes', voice: { harmonics: [1, 0.4, 0.2], noise: 0.003, release: 0.02, vibratoCents: 20 } },
    { gap: 0.06, high: 72, low: 55, name: 'echoing room', room: true, voice: { attack: 0.03, harmonics: [1, 0.5, 0.3], noise: 0.004, release: 0.05, vibratoCents: 20 } },
    { gap: 0.05, high: 72, low: 55, name: 'noisy room', voice: { attack: 0.03, harmonics: [1, 0.5, 0.3], noise: 0.06, release: 0.05, vibratoCents: 20 } },
  ];
  it.each(unseen)('holds up on phrases it was not tuned on: $name', ({ gap, high, low, room, voice }) => {
    const result = summarize([11, 23, 47].map((seed) => {
      const phrase = randomPhrase(seed, low, high, gap);
      const dry = synthesize(phrase, voice, seed);
      return scoreTranscription(phrase, listen(room ? addRoom(dry) : dry));
    }));

    expect(result.recall).toBeGreaterThanOrEqual(0.9);
    expect(result.precision).toBeGreaterThanOrEqual(0.9);
    expect(result.onsetErrorMs).toBeLessThan(35);
  });

  it('keeps one held note whole through vibrato and changing loudness', () => {
    const held: TrueNote[] = [{ duration: 3, midi: 62, start: 0.1 }];
    for (const [depth, rate] of [[0, 5], [0.3, 5.5], [0.45, 5.5], [0.6, 0.5]]) {
      const samples = synthesize(held, { attack: 0.05, harmonics: [1, 0.4], noise: 0.003, release: 0.05, vibratoCents: 50 });
      for (let index = 0; index < samples.length; index += 1) {
        samples[index] *= 1 - depth * (0.5 + 0.5 * Math.sin((2 * Math.PI * rate * index) / FIXTURE_RATE));
      }
      expect(listen(samples)).toHaveLength(1);
    }
  });

  it('reports nothing for noise, silence, or an empty recording', () => {
    let seed = 1;
    const noise = Float32Array.from({ length: FIXTURE_RATE * 2 }, () => {
      seed = (seed * 16807) % 2147483647;
      return ((seed / 2147483647) * 2 - 1) * 0.1;
    });
    expect(listen(noise)).toEqual([]);
    expect(listen(new Float32Array(FIXTURE_RATE))).toEqual([]);
    expect(listen(new Float32Array(0))).toEqual([]);
  });

  it('works out the tempo of a steady phrase', () => {
    const { bpm } = transcribeSamples(synthesize(PHRASES.scale, VOICES.hum), FIXTURE_RATE);
    expect(Math.abs(bpm - 120)).toBeLessThanOrEqual(2);
  });
});
