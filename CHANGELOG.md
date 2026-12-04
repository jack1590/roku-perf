# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (0.x until v1.0.0).

## [Unreleased]

## [0.3.1] - 2026-12-03

### Fixed
- The 0.3.0 package on npm had no compiled code (`dist/` was missing), so it could not be imported. 0.3.1 has the same code as 0.3.0.

## [0.3.0] - 2026-12-03

### Added
- Resource Monitor on Linux: `findResourceMonitor` finds `LINUX_RRM_EXE` (`/opt/roku-resource-monitor/roku_resource_monitor`), and the new `resourceMonitorCommand` runs it with `--no-sandbox --disable-gpu`, under `xvfb-run -a` when there is no display. `captureResourceMonitor` uses it by default.

### Changed
- On Linux, a `ROKU_RRM_EXE` app now gets `--no-sandbox --disable-gpu`, and runs under `xvfb-run -a` when `DISPLAY` is unset. Pass `command` to run it exactly as given.
- On macOS and Linux, a finished capture stops Resource Monitor with SIGTERM to its process group, then SIGKILLs whatever still runs after 2 s, instead of SIGKILL at once. An abort still kills at once.

## [0.2.0] - 2026-12-02

### Added
- `captureResourceMonitor` takes `signal?: AbortSignal`: an abort kills the Resource Monitor process tree right away and rejects with `PerfError('aborted')`; an already-aborted signal rejects before the app starts.

### Fixed
- A Node parent that exits, or gets SIGINT or SIGTERM, during a Resource Monitor capture no longer leaves the app running (on macOS and Linux it ran detached). The parent still exits as it would have; a signal the host handles itself is left to the host.
- Stopping Resource Monitor while it rewrites the session file no longer gives `rrm_bad_output`: the last complete session is written back.

## [0.1.0] - 2026-12-02

### Added
- `captureBsprof`: streams a BrightScript Profiler `.bsprof` from a LAN device or a Roku Cloud Emulator Cloud Device, and presses Home at the end so the device finishes the profile.
- `withBsprof`: enables profiler streaming in a channel manifest.
- `captureResourceMonitor`, `findResourceMonitor`, `rrmArgs`: run Roku Resource Monitor headless and return its session JSON.

### Security
- The RCE token is sent only to https `rce.roku.com` URLs (roku-rce `assertTokenUrl`), also when Resource Monitor sends it; it never goes on a command line and is redacted from errors.
- A fragment of the RCE token (a cut-off or partly printed token, or one split across stdout and stderr) is masked in Resource Monitor error messages too.
