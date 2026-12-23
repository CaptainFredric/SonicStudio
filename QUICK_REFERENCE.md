# Quick reference

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Studio at `http://localhost:3000/` |
| `npm run lint` | TypeScript and ESLint |
| `npm test` | All tests |
| `npx vitest run src/services` | Tests in one folder |
| `npm run build` | Build for any static host |
| `npm run build:pages` | Build for GitHub Pages |
| `npm run serve:dist` | Serve the build at port 5500 |

## Shortcuts

Use Ctrl in place of ⌘ on Windows and Linux. Press `?` in the studio for the full list, including piano roll and arrangement gestures.

| Keys | Action |
|---|---|
| Space | Play or pause |
| ⌥ R | Start or stop recording the mix |
| M | Metronome |
| 1 to 8 | Jump to pattern A to H |
| ⌥ 1, ⌥ 2 | Sequencer, Mixer |
| ⌥ S | SuperSonic |
| ⌥ C | Quick capture |
| ⌘ S | Save |
| ⌘ Z, ⇧ ⌘ Z | Undo, redo |

## Links that open something

| Address | Opens |
|---|---|
| `?template=blank-grid` | Six empty lanes |
| `?template=night-transit` | A finished scene |
| `?demo=night-transit&view=song` | The scene in Song view |

## Limits

| Limit | Value |
|---|---|
| Recording in Capture | 12 seconds |
| Recording in Transcribe | 90 seconds |
| Audio read by the transcriber | First 150 seconds, files up to 100 MB |
| Recording used as an instrument | 6 seconds |
| Uploaded sample | 1.5 MB |
| Patterns | 16 |
| Recovery points | 8 |
| Saved sessions | 24 |
| Undo steps | 100 |

## Where to look

| Question | File |
|---|---|
| What does a project contain? | `src/project/schema.ts` |
| What happens when I press a key? | `src/context/editor/keyboardShortcuts.ts` |
| How is a sound made? | `src/audio/ToneEngine.ts` |
| How are notes found in audio? | `src/services/songTranscription.ts` |
| How does a link choose what to open? | `src/app/routeController.ts` |
