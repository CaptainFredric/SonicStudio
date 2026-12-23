// Turns a recording into something a sampler lane can play.
//
// The original recording is never changed. This makes a separate, smaller copy:
// silence trimmed from both ends, one channel, levelled, and short enough that
// it can live inside the project file and browser storage.

import { encodePcmToWavBytes } from '../audio/wavCodec';
import { downsample, mixToMono, transcribeSamples } from './songTranscription';

/** Six seconds at 32 kHz is about 0.5 MB once stored in the project. */
export const MAX_INSTRUMENT_SECONDS = 6;
const INSTRUMENT_RATE = 32_000;
const LEAD_IN_SECONDS = 0.01;
const TAIL_SECONDS = 0.08;
const TARGET_PEAK = 0.8;
/** Past this the microphone's own hiss becomes the loudest thing in the sample. */
const MAX_GAIN = 16;

export interface InstrumentSample {
  durationSeconds: number;
  sampleRate: number;
  /** The held pitch, or null for claps, taps and other unpitched sounds. */
  rootNote: string | null;
  samples: Float32Array;
  /** True when the recording was longer than a sample may be. */
  shortened: boolean;
}

/** The longest steady note names a sample. Every other note is tuned from it. */
const findRootNote = (samples: Float32Array, sampleRate: number): string | null => {
  const heard = transcribeSamples(samples, sampleRate, { bpm: 120 }).notes;
  const longest = [...heard].sort((left, right) => (right.durationSeconds ?? 0) - (left.durationSeconds ?? 0))[0];
  return longest?.note ?? null;
};

/** Returns null when there is nothing audible to play. */
export const prepareInstrumentSample = (
  source: Float32Array,
  sourceRate: number,
): InstrumentSample | null => {
  const samples = downsample(source, sourceRate, INSTRUMENT_RATE);
  const sampleRate = Math.min(sourceRate, INSTRUMENT_RATE);

  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  if (peak < 0.004) return null;

  // The first and last moments that stand clear of the room.
  const threshold = Math.max(0.003, peak * 0.05);
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < threshold) first += 1;
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < threshold) last -= 1;

  const start = Math.max(0, first - Math.round(LEAD_IN_SECONDS * sampleRate));
  const soundEnd = Math.min(samples.length, last + Math.round(TAIL_SECONDS * sampleRate));
  const end = Math.min(soundEnd, start + MAX_INSTRUMENT_SECONDS * sampleRate);
  const trimmed = samples.slice(start, end);

  const gain = Math.min(MAX_GAIN, TARGET_PEAK / peak);
  const fade = Math.min(trimmed.length, Math.round(0.02 * sampleRate));
  for (let index = 0; index < trimmed.length; index += 1) {
    const tail = trimmed.length - index;
    trimmed[index] *= gain * (tail < fade ? tail / fade : 1);
  }

  return {
    durationSeconds: trimmed.length / sampleRate,
    rootNote: findRootNote(trimmed, sampleRate),
    sampleRate,
    samples: trimmed,
    shortened: soundEnd > end,
  };
};

export const encodeInstrumentSample = (sample: InstrumentSample): string => {
  const bytes = new Uint8Array(encodePcmToWavBytes({
    channels: [sample.samples],
    length: sample.samples.length,
    sampleRate: sample.sampleRate,
  }));
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
};

export const decodeRecording = async (blob: Blob): Promise<AudioBuffer> => {
  const AudioContextClass = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) throw new Error('This browser cannot decode audio.');
  const context = new AudioContextClass();
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void context.close().catch(() => undefined);
  }
};

/** The pitch an uploaded sample was played at, or null if none is clear. */
export const detectSampleRootNote = async (blob: Blob): Promise<string | null> => {
  const buffer = await decodeRecording(blob);
  return findRootNote(mixToMono(buffer), buffer.sampleRate);
};

export interface RecordedInstrument extends Omit<InstrumentSample, 'sampleRate' | 'samples'> {
  dataUrl: string;
}

export const buildRecordedInstrument = async (blob: Blob): Promise<RecordedInstrument> => {
  const buffer = await decodeRecording(blob);
  const sample = prepareInstrumentSample(mixToMono(buffer), buffer.sampleRate);
  if (!sample) throw new Error('That recording is silent, so there is nothing to play.');
  return {
    dataUrl: encodeInstrumentSample(sample),
    durationSeconds: sample.durationSeconds,
    rootNote: sample.rootNote,
    shortened: sample.shortened,
  };
};
