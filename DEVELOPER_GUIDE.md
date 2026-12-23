# Developer guide

Read `ARCHITECTURE.md` first for how the pieces fit.

## Set up

Node.js 20 or newer.

```bash
npm install
npm run dev
```

The studio opens at `http://localhost:3000/`. Browsers allow the microphone on `localhost` and HTTPS pages only.

## Where things go

| Path | Contents |
|---|---|
| `src/project` | The project shape, defaults, templates, migrations, storage |
| `src/context/editor` | Reducer, actions, controllers |
| `src/audio` | Tone.js engine, sample library, workers, WAV encoding |
| `src/services` | Recording, transcription, rendering, stored libraries |
| `src/components` | Interface |
| `src/utils` | Small pure helpers |

Tests sit beside the file they cover.

## Making a change

**Adding something a person can edit.** Add the field to the type in `schema.ts`, give it a default, and handle it in the matching normalizer. Older projects will not have it. Then add an action type, a reducer case, and a dispatcher.

**Making several edits at once.** Write a pure function that takes a session and returns one, then pass it to `commitSession`. `src/services/captureLanes.ts` has three short examples. The result is one undo step and is easy to test.

**Opening another project.** Use a function from `sessionController.ts`. It protects the open project.

**Asking before something is lost.** Undoable changes do not need a question. Recordings and unsaved transcriptions do. See `components/capture/KeepRecordingPrompt.tsx`.

## Checks

```bash
npm run lint
npm test
npm run build
```

Lint reports 14 existing React hooks warnings and should report no errors.

Two scripts drive a real browser against the dev server:

```bash
node scripts/check-transcription-workflow.mjs
node scripts/check-recording-workflow.mjs
```

Set `SONIC_BROWSER_CHANNEL=chrome` to use an installed Chrome instead of Playwright's Chromium, and `SONIC_TEST_URL` for another address. The recording check plays a generated hum into a simulated microphone. It exercises the browser's recorder and decoder. It cannot tell you how a real microphone, room, or phone behaves.

## Changing the transcriber

`src/services/songTranscription.accuracy.test.ts` checks generated melodies for missed notes, invented notes, octave errors, start times, and lengths. Look at all of them. Improving pitch alone can still drop repeated notes or place them late. Add a fixture when you find a recording that fails.

## Words used in the interface

| Word | Meaning |
|---|---|
| Capture | Record a sound with the microphone |
| Transcribe | Turn a melody into notes |
| Record mix | Record what the studio is playing |
| Saved session | A named copy of a whole project |
| Lane | One track |
| SuperSonic | A mode with quick edits for the selected lane |

Say what a control does in plain words. Prefer fixing the control to explaining it.
