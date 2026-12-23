// Generated melodies with known answers, for measuring the transcriber.
//
// These are synthetic voices, not recordings of people. They catch regressions
// in timing, missed notes and invented notes. They do not prove how well the
// transcriber handles a real singer.

export interface TrueNote { duration: number; midi: number; start: number }

export interface Voice {
  attack?: number;
  gain?: number;
  harmonics: number[];
  noise?: number;
  release?: number;
  /** Starts this far below the note and slides up, as singers do. */
  scoopCents?: number;
  vibratoCents?: number;
}

export const FIXTURE_RATE = 44_100;

/** Seeded so every run hears exactly the same audio. */
const createRandom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

export const synthesize = (notes: TrueNote[], voice: Voice, seed = 7): Float32Array => {
  const end = Math.max(...notes.map((note) => note.start + note.duration)) + 0.4;
  const samples = new Float32Array(Math.ceil(end * FIXTURE_RATE));
  const attack = voice.attack ?? 0.02;
  const release = voice.release ?? 0.03;
  for (const note of notes) {
    const hz = 440 * 2 ** ((note.midi - 69) / 12);
    const start = Math.round(note.start * FIXTURE_RATE);
    const length = Math.round(note.duration * FIXTURE_RATE);
    let phase = 0;
    for (let index = 0; index < length && start + index < samples.length; index += 1) {
      const time = index / FIXTURE_RATE;
      const cents = (voice.vibratoCents ?? 0) * Math.sin(2 * Math.PI * 5.5 * time)
        - (voice.scoopCents ?? 0) * Math.exp(-time / 0.04);
      phase += (2 * Math.PI * hz * 2 ** (cents / 1200)) / FIXTURE_RATE;
      const envelope = Math.max(0, Math.min(1, time / attack, (note.duration - time) / release));
      voice.harmonics.forEach((level, harmonic) => {
        if (hz * (harmonic + 1) < FIXTURE_RATE / 2) {
          samples[start + index] += level * Math.sin(phase * (harmonic + 1)) * envelope * (voice.gain ?? 0.25);
        }
      });
    }
  }
  const random = createRandom(seed);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] += (random() * 2 - 1) * (voice.noise ?? 0);
  }
  return samples;
};

/** A few short reflections, like singing in a small hard-walled room. */
export const addRoom = (dry: Float32Array, wet = 0.6): Float32Array => {
  const result = dry.slice();
  for (const [delay, feedback] of [[0.031, 0.5], [0.047, 0.42], [0.073, 0.36], [0.11, 0.28]]) {
    const offset = Math.round(delay * FIXTURE_RATE);
    const echo = dry.slice();
    for (let index = offset; index < echo.length; index += 1) echo[index] += echo[index - offset] * feedback;
    for (let index = 0; index < result.length; index += 1) result[index] += (echo[index] * wet) / 4;
  }
  return result;
};

export const VOICES: Record<string, Voice> = {
  hum: { attack: 0.05, harmonics: [1, 0.35, 0.12], noise: 0.002, release: 0.06, vibratoCents: 20 },
  pluck: { attack: 0.004, harmonics: [1, 0.6, 0.4, 0.3], noise: 0.001, release: 0.08 },
  quiet: { attack: 0.05, gain: 0.02, harmonics: [1, 0.3], noise: 0.001, release: 0.06, vibratoCents: 15 },
  voice: { attack: 0.04, harmonics: [0.7, 1, 0.6, 0.4, 0.2], noise: 0.004, release: 0.05, scoopCents: 80, vibratoCents: 35 },
};

const even = (midis: number[], spacing: number, gap: number, lead = 0): TrueNote[] => (
  midis.map((midi, index) => ({ duration: spacing - gap, midi, start: lead + index * spacing }))
);

export const PHRASES: Record<string, TrueNote[]> = {
  bass: even([40, 43, 45, 40, 38, 40], 0.5, 0.08),
  fastEighths: even([67, 69, 71, 72, 74, 72, 71, 69, 67, 65], 0.2, 0.03),
  leadIn: even([60, 64, 67, 72, 67, 64], 0.5, 0.08, 0.43),
  legatoScale: even([60, 62, 64, 65, 67, 69, 71, 72], 0.4, 0),
  mixedRhythm: ([[60, 0, 1], [62, 1, 0.25], [64, 1.25, 0.25], [65, 1.5, 0.5], [67, 2, 2], [64, 4, 0.5], [60, 4.5, 1.5]] as const)
    .map(([midi, start, length]) => ({ duration: length - 0.05, midi, start: start + 0.2 })),
  octaveLeaps: even([57, 69, 57, 69, 64, 76], 0.5, 0.08),
  repeatedNotes: even([64, 64, 64, 67, 67, 62, 62, 62], 0.4, 0.06),
  scale: even([60, 62, 64, 65, 67, 69, 71, 72], 0.5, 0.06),
};

/** Phrases the detector was not tuned on, with uneven rhythm and leaps. */
export const randomPhrase = (seed: number, low: number, high: number, gap: number): TrueNote[] => {
  const random = createRandom(seed);
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
  let start = 0.3 * random();
  let midi = low + Math.floor(random() * (high - low));
  return Array.from({ length: 12 }, () => {
    const spacing = pick([0.2, 0.25, 0.4, 0.5, 0.75]);
    const note = { duration: Math.max(0.12, spacing - gap), midi, start };
    start += spacing;
    midi = Math.max(low, Math.min(high, midi + pick([0, 0, 1, -1, 2, -2, 3, -4, 5, 7, -7, 12])));
    return note;
  });
};

export interface HeardNote { duration: number; midi: number; start: number }

export interface Score {
  /** Notes reported that were never played. */
  invented: number;
  matched: number;
  missed: number;
  /** Right moment and note name, wrong octave. */
  octaveErrors: number;
  lengthErrorTotal: number;
  onsetErrorTotal: number;
}

/** A note counts only with the exact pitch and a start within 80 ms. */
export const scoreTranscription = (truth: TrueNote[], heard: HeardNote[]): Score => {
  const used = new Set<number>();
  const score: Score = { invented: 0, lengthErrorTotal: 0, matched: 0, missed: 0, octaveErrors: 0, onsetErrorTotal: 0 };
  for (const note of truth) {
    let best = -1;
    let bestDistance = 0.08;
    heard.forEach((candidate, index) => {
      const distance = Math.abs(candidate.start - note.start);
      if (!used.has(index) && candidate.midi === note.midi && distance <= bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    if (best >= 0) {
      used.add(best);
      score.matched += 1;
      score.onsetErrorTotal += bestDistance;
      score.lengthErrorTotal += Math.abs(heard[best].duration - note.duration);
      continue;
    }
    score.missed += 1;
    if (heard.some((candidate) => (
      candidate.midi !== note.midi
      && (candidate.midi - note.midi) % 12 === 0
      && Math.abs(candidate.start - note.start) <= 0.08
    ))) score.octaveErrors += 1;
  }
  score.invented = heard.length - score.matched;
  return score;
};
