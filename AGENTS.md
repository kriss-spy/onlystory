# Onlystory

Shared visual-novel reader for Girls' Frontline 1/2, Project SEKAI and Blue Archive.

## Where to look

- Vocabulary (event, story, passage): `GLOSSARY.md`.
- Design and pipeline notes: `docs/`.
- Changing any reader, catalog or management UI: read `docs/UI-ANTI-PATTERNS.md` first.
- Blue Archive import, catalog art and school labels: `docs/blue-archive-pipeline.md`.
- For repeated queries on a synced BA database, keep `node scripts/inspect-ba.mjs jp` or `gl` open in a TTY. See [snapshot inspection](docs/blue-archive-pipeline.md#inspect-a-local-snapshot).

## Development

Delegate clearly independent work to subagents, such as separate game audits, and consolidate their evidence in the parent task.

Always keep the live development server running in psmux during development so changes can be reviewed in the browser. Use `psmux.exe -L codex` and reuse the `onlystory-dev` session after inspecting its pane output. Run `npm run dev` from this repository; Vite also serves the local library backend. Verify the server responds and leave it running when finished. Share the local URL and `psmux -L codex attach -t onlystory-dev`. Use this live server for routine review; build Windows executables when requested or needed to verify packaging.

## Checks

For Android development, use the T3 Code environment named by `git config --local --get onlystory.androidHost` when configured. Prefer a host with KVM for a full WebView run. Test download fixes on a disposable emulator before requesting a phone install.

Run `npm run verify:android -- --avd Medium_Phone_API_36.0` on the accelerated host. To test a pair built elsewhere, supply both `--apk <path>` and `--test-apk <path>` so the device host needs no signing key. On a VPS without KVM, use `npm run verify:android -- --avd onlystory35 --split` to check Android native code and the packaged reader separately. Use `--cn` for authorized Aliyun Hangzhou checks. See [Android testing](docs/android.md#check-a-debug-apk-without-a-phone) for commands and coverage. Report mainland source checks, emulator behavior and physical playback separately.

Run `npm run check` before committing (format, unit tests, import tests, type-check/build). The `.githooks/pre-commit` hook runs it automatically and `scripts/setup-hooks.mjs` enables it on `npm ci`. `npm run verify` adds the browser suite, which needs Chrome.

For repeated Playwright runs against the same UI, build once with `npm run build -- --mode browser-test --outDir .cache/browser-dist`, then run `ONLYSTORY_BROWSER_DIST=.cache/browser-dist npm run test:browser -- startup.spec.ts` with the desired specs. This reuses the built UI while source-module probes still read the checkout. Rebuild after app changes and leave the variable unset for fresh verification.

For desktop prereleases, run `npm run verify:release` against the packaged candidate and `npm run verify:upgrade -- <previous-executable> <candidate-executable>` to check existing profiles. See `docs/standalone-app.md` for the offline Electron regression test and release checks.

Derive catalog-spec counts from `scripts/ba-library.json` or `src/ba-catalog.json`; `scripts/check-spec-literals.mjs` (part of `check`) rejects hardcoded collection counts in `tests/ba-*.spec.ts`.
