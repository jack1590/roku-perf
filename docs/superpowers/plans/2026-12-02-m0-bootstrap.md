# M0 bootstrap: headless profiler and Resource Monitor capture

## Why

Roku's BSProfiler and Resource Monitor are desktop apps. A proof of concept (2026-12-02) found both can run without their UI:

- **BSProfiler 6.1.0** reads `GET :8090/bsprof/channel.bsprof-status` from a channel whose manifest has `bsprof_enable=1` and `bsprof_data_dest=network`. On RCE the same path goes through `<instance>/api/v0/ports/8090/http/…` with the Bearer token. The device ends the stream when the channel exits; cutting it earlier leaves no CPU totals or duration.
- **Resource Monitor 5.1.0** has a `--headless` CLI (`--device-ip` or `--emulator-url`, `--channel-id`, `--output-file`, `--panels`, `--polling-interval`; token via `ROKU_CLOUD_EMULATOR_TOKEN`). It writes the output only on a 60 s backup timer and does no save on exit. It refuses devices whose `ecp-setting-mode` is `limited`.

Both were checked live on an RCE Cloud Device (fw 16.0.4).

## Steps (test-first)

1. `target.ts`: URLs for LAN and RCE; token header only after `assertTokenUrl`; path and key guards. Tests: URL shapes, token refused off rce.roku.com, `..` refused.
2. `manifest.ts`: `withBsprof`. Tests: defaults, replaces existing lines, options, ratio bounds.
3. `bsprof.ts`: `captureBsprof` with Home at the end (`device` / `forced` / `cut` / `aborted`). Tests against a fake device server.
4. `rrm.ts`: `rrmArgs`, `findResourceMonitor`, `captureResourceMonitor` (wait for the first flush after `seconds`, then kill the process tree). Tests with `test/fixtures/fake-rrm.mjs`: token only in the environment, early exit redacted, no output.
5. CI on ubuntu and windows; README; live smoke script that never starts a Run.

## Out of scope

Profiler pause/resume over 8080, on-device profile download, a native ECP poller (see ROADMAP "Later").
