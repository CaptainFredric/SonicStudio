// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { recordingExtension } from '../utils/recordingFormat';
import { AudioRecorder } from './audioRecording';

// A stand-in for the browser's recorder. Real microphones are not involved.
class FakeMediaRecorder {
  static last: FakeMediaRecorder;
  static isTypeSupported = (type: string) => type.startsWith(FakeMediaRecorder.supported);
  static supported = 'audio/webm';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: (() => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';
  constructor(_stream: unknown, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? '';
    FakeMediaRecorder.last = this;
  }
  start() { this.state = 'recording'; }
  deliver(bytes: number) { this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) }); }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => this.onstop?.());
  }
}

const closeContext = vi.fn(async () => undefined);
const stopTrack = vi.fn();
let canDecode = true;

beforeEach(() => {
  canDecode = true;
  FakeMediaRecorder.supported = 'audio/webm';
  closeContext.mockClear();
  stopTrack.mockClear();
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('AudioContext', class {
    close = closeContext;
    createAnalyser = () => ({ connect: vi.fn(), disconnect: vi.fn(), fftSize: 2048, frequencyBinCount: 1024, getFloatFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() });
    createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
    decodeAudioData = async () => {
      if (!canDecode) throw new Error('cannot decode');
      const samples = Float32Array.from({ length: 44_100 }, (_, index) => 0.4 * Math.sin((2 * Math.PI * 220 * index) / 44_100));
      return { duration: 1, getChannelData: () => samples, length: samples.length, numberOfChannels: 1, sampleRate: 44_100 };
    };
    sampleRate = 44_100;
  });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
  });
  if (!Blob.prototype.arrayBuffer) {
    Blob.prototype.arrayBuffer = async () => new ArrayBuffer(8);
  }
});
afterEach(() => vi.unstubAllGlobals());

describe('AudioRecorder', () => {
  it('keeps what was captured when the microphone disconnects', async () => {
    const recorder = new AudioRecorder();
    const interrupted = vi.fn();
    recorder.onInterrupted(interrupted);
    await recorder.start();
    FakeMediaRecorder.last.deliver(500);
    FakeMediaRecorder.last.stop();
    await vi.waitFor(() => expect(interrupted).toHaveBeenCalledOnce());

    expect((await recorder.stop()).blob.size).toBe(500);
  });

  it('does not call an ordinary stop or cancel an interruption', async () => {
    const recorder = new AudioRecorder();
    const interrupted = vi.fn();
    recorder.onInterrupted(interrupted);
    await recorder.start();
    FakeMediaRecorder.last.deliver(500);
    await recorder.stop();
    await recorder.start();
    recorder.cancel();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(interrupted).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalledTimes(2);
  });

  it('explains an empty recording and still lets go of the microphone', async () => {
    const recorder = new AudioRecorder();
    await recorder.start();
    await expect(recorder.stop()).rejects.toThrow(/No sound reached the recorder/);
    expect(stopTrack).toHaveBeenCalled();
  });

  it('hands back the audio when its pitch cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    canDecode = false;
    const recorder = new AudioRecorder();
    await recorder.start();
    FakeMediaRecorder.last.deliver(300);
    const result = await recorder.stop();

    expect(result.analysisFailed).toBe(true);
    expect(result.blob.size).toBe(300);
    expect(closeContext).toHaveBeenCalled();
  });

  it('names files after the format the browser recorded', async () => {
    FakeMediaRecorder.supported = 'audio/mp4';
    const recorder = new AudioRecorder();
    await recorder.start();
    FakeMediaRecorder.last.deliver(10);
    expect(recordingExtension((await recorder.stop()).blob.type)).toBe('m4a');
    expect(recordingExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(recordingExtension('audio/wav')).toBe('wav');
  });
});
