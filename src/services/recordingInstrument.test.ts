import { describe, expect, it } from 'vitest';

import { MAX_CUSTOM_SAMPLE_BYTES } from '../audio/sampleLibrary';
import { FIXTURE_RATE, synthesize, VOICES } from './__fixtures__/melodies';
import { encodeInstrumentSample, MAX_INSTRUMENT_SECONDS, prepareInstrumentSample } from './recordingInstrument';

const peakOf = (samples: Float32Array) => samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);

describe('turning a recording into an instrument', () => {
  it('finds the note, trims the silence, and lifts a quiet take', () => {
    const take = synthesize([{ duration: 1, midi: 57, start: 0.8 }], VOICES.quiet);
    const original = take.slice();
    const sample = prepareInstrumentSample(take, FIXTURE_RATE)!;

    expect(sample.rootNote).toBe('A3');
    expect(sample.durationSeconds).toBeGreaterThan(0.95);
    expect(sample.durationSeconds).toBeLessThan(1.25);
    expect(peakOf(sample.samples)).toBeGreaterThan(0.25);
    expect(sample.shortened).toBe(false);
    expect(take).toEqual(original);
  });

  it('has no root note for a sound without a pitch', () => {
    let seed = 5;
    const clap = Float32Array.from({ length: FIXTURE_RATE / 2 }, (_, index) => {
      seed = (seed * 16807) % 2147483647;
      return ((seed / 2147483647) * 2 - 1) * 0.6 * Math.exp(-index / 1500);
    });
    expect(prepareInstrumentSample(clap, FIXTURE_RATE)?.rootNote).toBeNull();
  });

  it('refuses a silent recording', () => {
    expect(prepareInstrumentSample(new Float32Array(FIXTURE_RATE), FIXTURE_RATE)).toBeNull();
    expect(prepareInstrumentSample(new Float32Array(0), FIXTURE_RATE)).toBeNull();
  });

  it('shortens a long take, says so, and stays small enough to store', () => {
    const take = synthesize([{ duration: 11, midi: 60, start: 0.1 }], VOICES.hum);
    const sample = prepareInstrumentSample(take, FIXTURE_RATE)!;
    const dataUrl = encodeInstrumentSample(sample);

    expect(sample.shortened).toBe(true);
    expect(sample.durationSeconds).toBeCloseTo(MAX_INSTRUMENT_SECONDS, 1);
    expect(dataUrl.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(dataUrl.length).toBeLessThan(MAX_CUSTOM_SAMPLE_BYTES);
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (char) => char.charCodeAt(0));
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(32_000);
  });
});
