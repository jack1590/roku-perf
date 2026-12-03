# roku-perf

Headless performance capture for Roku channels, on LAN devices and [Roku Cloud Emulator](https://developer.roku.com/) (RCE) Cloud Devices:

- **BrightScript Profiler:** streams a `.bsprof` from the device, the same stream Roku's BSProfiler Visualization Tool reads, and ends it cleanly.
- **Roku Resource Monitor:** runs the installed Resource Monitor app in its `--headless` mode for a set time and returns the session JSON.

Agents, CI jobs and scripts can then capture profiles without anyone clicking through the desktop tools. Analyze the output with [bsprof-cli](https://www.npmjs.com/package/bsprof-cli) or [roku-mcp](https://github.com/jack1590/RokuMCP).

> **Not affiliated with Roku.** The ports, paths and CLI flags come from Roku's own desktop tools (BSProfiler 6.1.0, Resource Monitor 5.1.0).

## Install

```sh
npm install roku-perf
```

Node 22 or later (the version CI tests). The Resource Monitor capture also needs Roku Resource Monitor installed (Windows, macOS or Linux).

## Quick start

```js
import { readFileSync, writeFileSync } from 'node:fs';
import { withBsprof, captureBsprof, captureResourceMonitor } from 'roku-perf';

// 1. Enable profiler streaming in the channel manifest, then sideload the channel.
writeFileSync('app/manifest', withBsprof(readFileSync('app/manifest', 'utf8')));

// 2. A LAN device, or a running Cloud Device (instance URL from roku-rce: running_device.instance_api_url).
const target = { host: '192.168.1.50' };
// const target = { instanceUrl: 'https://device.rce.roku.com/instance/…', token: process.env.ROKU_RCE_TOKEN };

// 3. Profile for 60 s. At the end, Home is pressed so the channel exits and the device closes the profile.
const prof = await captureBsprof({ target, out: 'out/run.bsprof', seconds: 60 });
// { path, bytes, endedBy: 'device', homeStatus: 200 }

// 4. Relaunch the dev channel (step 3 exited it), give it a few seconds, then capture a Resource Monitor session.
await fetch('http://192.168.1.50:8060/launch/dev', { method: 'POST' });
// RCE: POST `${instanceUrl}/api/v0/ports/8060/http/launch/dev` with `Authorization: Bearer <token>`
await new Promise((r) => setTimeout(r, 5000));
const rrm = await captureResourceMonitor({ target, outFile: 'out/session.json', seconds: 120, panels: ['cpu', 'memory'] });
// { path, bytes, flushed: true }
```

## BrightScript Profiler

`withBsprof(manifest, options?)` returns the manifest with `bsprof_enable=1` and `bsprof_data_dest=network`, replacing any `bsprof_*` lines already there.

| Option | Manifest key | Default |
|---|---|---|
| `memory` | `bsprof_enable_mem` | `true` |
| `lines` | `bsprof_enable_lines` | `true` |
| `pauseOnStart` | `bsprof_pause_on_start` | not written |
| `sampleRatio` | `bsprof_sample_ratio`, in (0, 1] | not written |

`captureBsprof(options)` reads `GET :8090/bsprof/channel.bsprof-status` (on RCE, through the port proxy `…/api/v0/ports/8090/http/…`) into `out`.

| Option | Meaning |
|---|---|
| `target` | `{ host }` or `{ instanceUrl, token }` |
| `out` | File to write; folders are created |
| `seconds` | Capture length. Omitted: until the channel exits on its own |
| `exitChannel` | Default `true`: press Home at the end so the device finishes the profile. `false` cuts the stream instead (partial last record, no CPU totals) |
| `closeTimeoutMs` | After Home, how long to wait for the device to end the stream. Default 15000 |
| `connectTimeoutMs` | Default 10000 |
| `signal` | `AbortSignal` to stop early |

`endedBy` says how the file ended: `device` (complete), `forced` (Home sent, device didn't close in time), `cut` (`exitChannel: false`) or `aborted`. On RCE, Home goes through the Instance API, so it works even when the device is in the default "Limited" ECP mode.

## Roku Resource Monitor

`captureResourceMonitor(options)` starts `roku-resource-monitor --headless` and returns its session JSON.

| Option | Meaning |
|---|---|
| `target` | `{ host }` or `{ instanceUrl, token }`. The token goes to the app through `ROKU_CLOUD_EMULATOR_TOKEN`, never on the command line |
| `outFile` | `.json` file to write |
| `seconds` | Requested length (see below) |
| `channelId` | Default `dev` |
| `panels` | Subset of `RRM_PANELS`: `memory`, `graphics_memory`, `cpu`, `scenegraph_nodes`, `frame_rate`, `registry_usage`, `sgrendezvous`, `object_byte_count`. Default all |
| `pollingIntervalSec` | 1 to 10. Default 1 |
| `command` | Executable and leading args. Default `resourceMonitorCommand(findResourceMonitor())` |
| `flushTimeoutMs` | Default 75000 |
| `signal` | `AbortSignal` to stop early: the app's process tree is killed and the call rejects with `aborted` |

**How long a run takes.** Headless Resource Monitor writes `outFile` only on a 60 s backup timer and does no final save when stopped. So `captureResourceMonitor` waits for the first flush after `seconds`, then stops the app. A run takes `seconds` plus up to `flushTimeoutMs` (75 s by default), and the file covers whole 60 s blocks. `flushed: false` means no flush landed after `seconds` (the file holds an earlier one, if any).

**Finding the app.** `findResourceMonitor()` checks `ROKU_RRM_EXE`, then the newest `%LOCALAPPDATA%\roku_resource_monitor\app-*\roku-resource-monitor.exe` on Windows, then `/Applications/roku-resource-monitor.app` on macOS, then `LINUX_RRM_EXE` (`/opt/roku-resource-monitor/roku_resource_monitor`) on Linux.

**Linux.** Roku ships a headless-ready Linux build. `resourceMonitorCommand(exe)` adds `--no-sandbox --disable-gpu`, and wraps the app in `xvfb-run -a` when `DISPLAY` is unset. At the end of a capture the app gets SIGTERM, then SIGKILL after 2 s, so Xvfb can remove its display lock. For full control (your own wrapper, a stale `DISPLAY`), pass `command`. Install it once, for example on an `ubuntu-24.04` CI runner (Roku's docs give the URL as `…-linux64.tar.gz`, which answers 404):

```sh
sudo apt-get install -y xvfb dbus-x11 libgtk-3-0t64 libnss3 libgbm1 libasound2t64
mkdir -p rrm-dl && curl -fsSL -o rrm-dl/rrm.tar.gz https://devtools.web.roku.com/roku-resource-monitor/app/roku-resource-monitor-linux-x64.tar.gz
sudo mkdir -p /opt/roku-resource-monitor && sudo tar -xzf rrm-dl/rrm.tar.gz --strip-components=1 -C /opt/roku-resource-monitor
```

**Limited mode.** Resource Monitor refuses a device whose `ecp-setting-mode` is `limited` (the RCE default): `rrm_exit` with exit code 2. On the device: Settings > System > Advanced system settings > Control by mobile apps > Network access > Permissive. On RCE, save a Snapshot afterwards so later Runs keep it.

## Errors

Every failure is a `PerfError` with a stable `code`:

| Code | When |
|---|---|
| `bad_option` | Invalid option |
| `bad_path` | A path or key name that could leave its URL prefix |
| `connect` | Device unreachable, or the profiler stream broke |
| `write` | The output file cannot be opened or written |
| `aborted` | The signal was aborted: before the bsprof stream opened, or at any point of a Resource Monitor capture |
| `stream_http` | The profiler port answered non-200 (no profiling dev channel running) |
| `rrm_not_found` | Resource Monitor not installed or not startable |
| `rrm_exit` | Resource Monitor exited early (`exitCode`: 1 bad arguments, 2 connection or session failure) |
| `rrm_no_output` | No session file after the flush window |
| `rrm_bad_output` | The session file is not valid JSON |

## Security

- The RCE token is only sent over https to `rce.roku.com` hosts on port 443 (checked with roku-rce's `assertTokenUrl` before every request). Redirects are never followed.
- Paths and key names cannot leave their URL prefix (`.`/`..` segments, also percent-encoded, are refused).
- The token is passed to Resource Monitor through its environment (never the command line), only for an instance URL that passes the same check, and is redacted from error messages. A LAN run removes any inherited `ROKU_CLOUD_EMULATOR_TOKEN`.

## Develop

```sh
npm ci
npm test            # build + node:test
npm run lint        # type check including tests
npm run live        # against a running device; see scripts/live-smoke.mjs
```

## License

MIT
