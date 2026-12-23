import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Records, reuses, and recovers audio in a real browser. The microphone is
// simulated: a generated three-note hum is played into a MediaStream. The
// recorder, decoder, storage, and analysis are the browser's own.
const url = process.env.SONIC_TEST_URL || 'http://127.0.0.1:3000/';
const browser = await chromium.launch({ channel: process.env.SONIC_BROWSER_CHANNEL });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(10000);
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

await page.addInitScript(() => {
  if (!navigator.mediaDevices) return;
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext();
    const output = context.createMediaStreamDestination();
    [293.66, 329.63, 392].forEach((hz, index) => {
      const start = context.currentTime + 0.3 + index * 0.6;
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.frequency.value = hz;
      level.gain.setValueAtTime(0, start);
      level.gain.linearRampToValueAtTime(0.3, start + 0.03);
      level.gain.setValueAtTime(0.3, start + 0.48);
      level.gain.linearRampToValueAtTime(0, start + 0.53);
      tone.connect(level).connect(output);
      tone.start(start);
      tone.stop(start + 0.55);
    });
    window.unplugMicrophone = () => {
      const [track] = output.stream.getAudioTracks();
      track.stop();
      track.dispatchEvent(new Event('ended'));
    };
    return output.stream;
  };
});

const dialog = page.getByRole('dialog');
const openCapture = () => page.getByRole('button', { name: /capture/i }).first().click();
const record = async (milliseconds) => {
  await dialog.getByRole('button', { name: 'Record', exact: true }).click();
  await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await page.waitForTimeout(milliseconds);
};
const savedTracks = () => page.evaluate(() => (
  JSON.parse(localStorage.getItem('sonicstudio:session:v1'))?.session.project.tracks ?? []
));
const waitForTracks = (count) => page.waitForFunction((expected) => (
  JSON.parse(localStorage.getItem('sonicstudio:session:v1') || 'null')?.session.project.tracks.length === expected
), count);

try {
  await page.goto(`${url}?template=night-transit`);

  await openCapture();
  await record(2600);
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await dialog.getByText('Your recording', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').waitFor();
  await page.getByRole('button', { name: 'Go back' }).click();
  await dialog.getByRole('button', { name: 'Play it as an instrument' }).click();
  await waitForTracks(7);
  const lane = (await savedTracks()).at(-1);
  assert.equal(lane.source.engine, 'sample');
  assert.ok(['D4', 'E4', 'G4'].includes(lane.source.customSampleRootNote), 'sample is tuned from a note that was played');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitForTracks(6);

  await openCapture();
  await dialog.getByRole('button', { name: /^Transcribe / }).first().click();
  const notes = dialog.getByRole('button', { name: /^[A-G]#?\d, step \d+, length \d+$/ });
  await notes.first().waitFor();
  const heard = await notes.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label').split(',')[0]));
  assert.deepEqual(heard, ['D4', 'E4', 'G4'], 'the kept recording is transcribed without uploading it again');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  await openCapture();
  await record(1500);
  await page.evaluate(() => window.unplugMicrophone());
  await dialog.getByText(/microphone disconnected/i).waitFor();
  await dialog.getByRole('button', { name: 'Keep for later' }).click();
  await dialog.getByRole('button', { name: 'Kept' }).waitFor();

  assert.deepEqual(pageErrors, []);
  console.log('Recording workflow passed: record, guard, instrument, undo, reuse, transcribe, disconnect.');
} finally {
  await browser.close();
}
