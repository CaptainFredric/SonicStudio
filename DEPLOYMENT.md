# Deployment

SonicStudio builds to static files. It needs no server process, database, or secrets.

## GitHub Pages

Pushing to `main` runs `.github/workflows/deploy-gh-pages.yml`. It installs dependencies, runs `npm run build:pages`, and publishes `dist/` to the `gh-pages` branch. **Merging to `main` publishes the live site.**

The workflow type-checks and builds. It does not run ESLint or the tests, so run these before merging:

```bash
npm run lint
npm test
```

To undo a release, revert the commit on `main`. The workflow publishes again.

## Any other static host

```bash
npm run build
```

This uses relative asset paths, so `dist/` works from any folder. To look at the result:

```bash
npm run serve:dist
```

It opens at `http://localhost:5500/`. `build:pages` is only for sites served under `/SonicStudio/`.

## Things to know

- Microphone recording needs HTTPS, or `localhost`.
- The production build registers a service worker. Online visits load the latest version. Offline visits get the last one they opened.
- People's projects belong to the site address. Moving to another domain leaves their saved work behind, so ask them to export session files first.
