# SonicStudio architecture

SonicStudio is a static web app. React draws it, Tone.js makes the sound, and everything a person creates stays in their browser. There is no server, database, account system, or analytics.

## How an edit becomes sound

```
component -> action -> editor reducer -> new Project -> ToneEngine -> speakers
                                              |
                                              +-> saved to localStorage
```

- **Project** (`src/project/schema.ts`) is plain, serializable data: tracks, patterns, notes, arrangement, mixer, transport. `normalizeProject` repairs anything loaded from storage or a file. `migrations.ts` upgrades older versions first.
- **Editor state** (`src/context/editor`) holds the project inside `{ past, present, future }`, so undo is a matter of swapping snapshots. View state such as the selected track lives beside it and is not undoable.
- **ToneEngine** (`src/audio/ToneEngine.ts`) reads the current project and schedules it. It never edits it.

## Provider and controllers

`src/context/AudioContext.tsx` joins the pieces and exposes them as hooks. The work is in smaller controllers:

| File | Owns |
|---|---|
| `editor/reducer/*` | Every change to a project, grouped by area |
| `editor/editorDispatchers.ts` | Typed functions that send actions |
| `editor/sessionController.ts` | Opening, importing, restoring, and replacing projects |
| `editor/transportController.ts` | Play, stop, note previews, recording the mix |
| `editor/renderController.ts` | WAV bounces, stems, MIDI export, bounce history |
| `editor/keyboardShortcuts.ts` | Global shortcuts |

Two rules keep people's work safe:

1. **Every path that replaces the open project goes through `replaceProject` in `sessionController.ts`.** It saves a recovery point when there is work to lose and lets the interface offer "Bring it back". Do not dispatch `HYDRATE_SESSION` from a component.
2. **A change made of several edits uses `COMMIT_SESSION`.** Pass a function from session to session. It lands as one undo step.

## Recording and transcription

```
microphone -> AudioRecorder -> Blob --+-> saved recordings (IndexedDB)
                                      +-> recordingInstrument -> sample lane (the original sound)
                                      +-> songTranscription -> notes -> synth lane (a recreation)
```

| File | Purpose |
|---|---|
| `services/audioRecording.ts` | Records, measures, and suggests synth voices. Keeps the audio if the microphone disconnects |
| `services/recordingInstrument.ts` | Trims and levels a recording, finds its pitch, encodes it for a sample lane |
| `services/songTranscription.ts` | Turns one melody line into notes. Runs in `audio/songTranscription.worker.ts` |
| `services/captureLanes.ts` | Pure functions that add those results to a session |
| `services/vocalTakeLibrary.ts` | Stores recordings in IndexedDB |
| `components/AudioCapture.tsx`, `components/SongTranscriber.tsx` | The two dialogs |

The transcriber keeps when each note was heard in seconds. Steps are worked out from those seconds, so changing the tempo moves notes on the grid without listening again. `docs/pitch-accuracy-review.md` records how well it works and where it fails.

"Record mix" in the transport is separate. It records what the studio is playing and downloads it.

## What is stored, and where

| Data | Place |
|---|---|
| Open project, recovery points, saved sessions, captured notes, preferences | localStorage, keys starting `sonicstudio:` |
| Custom sample audio | Inside the project, as a data URL of up to 1.5 MB |
| Recordings kept from the microphone | IndexedDB, `sonicstudio-vocal-takes` |
| Shared project | Compressed into the link itself. Nothing is uploaded |

localStorage usually holds about 5 MB per site, so several embedded samples can fill it. Clearing site data deletes all of this. A session file is the only backup outside the browser. Kept recordings are not part of a session file, though a recording turned into an instrument is.

## Export

WAV (mix and stems), MIDI, and session JSON. `utils/export.ts` lists MP3, FLAC, and OGG as formats, but they return an "unsupported" result. "Record mix" saves in whatever format the browser records.

## Loading

The Library, dialogs, mixer, sequencer, and piano roll load when first opened. `src/app/routeController.ts` decides what a link or a returning visit opens. A service worker in `public/` caches the production build.
