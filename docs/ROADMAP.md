# Roadmap

The product we're building, and the order we build it in. The PO owns this file and revises it through `po/roadmap-*` PRs.

## The product

Roku developers, and the agents and CI jobs working for them, need profiler and resource data from a channel without opening Roku's desktop tools. roku-perf captures it headless on LAN devices and Roku Cloud Emulator. It beats the alternative (clicking through BSProfiler and Resource Monitor) when a capture starts and ends from one call, the files are complete, and no secret leaks.

## How quality is measured

- **Complete captures:** on a live device, a `.bsprof` from `captureBsprof` ends with `endedBy: 'device'` and parses with bsprof-cli with 0 errors and a non-zero duration; a Resource Monitor session has `flushed: true` and every requested panel.
- **Safety:** tests prove the RCE token never leaves `rce.roku.com` over https, and never appears on a command line or in an error message.
- **Portability:** CI green on ubuntu and windows, and the `rrm-linux` job runs Roku's real Linux Resource Monitor build headless and leaves no process or display lock behind.

## Milestones

### M0 — Bootstrap
- **Goal:** the library, its tests and CI exist, and it captures both kinds of data on a real Cloud Device.
- **Done when:** CI is green on `main`, and the live smoke run passes on an RCE Cloud Device.

### M1 — roku-mcp integration
- **Goal:** roku-mcp exposes the captures as tools and `rokuctl` commands.
- **Done when:** an agent can deploy a channel with `withBsprof`, capture both, and analyze them through roku-mcp alone.
- **Steps:** 1a publish 0.1.0 to npm; 1b roku-mcp tools (`roku_bsprof_capture`, `roku_rrm_capture`) and a manifest option on deploy; 1c fix roku-mcp's bsprof docs (`bs_prof_enabled`, port 8080).

### M2 — Perf gate on Linux CI
- **Goal:** a channel team's CI job captures both kinds of data for each release candidate on a GitHub-hosted ubuntu runner, with no self-hosted machine. First consumer: the ViX channel's per-release-candidate perf job.
- **Done when:** that job, on ubuntu, gets a Resource Monitor session with `flushed: true` and every requested panel, and a complete `.bsprof`, from a live device, using a published roku-perf release.
- **Steps:** 2a Resource Monitor on Linux under `xvfb-run` (PR #4), released as 0.3.0; 2b the first green consumer run on a live device, and any fixes it needs.

## Later

- **Profiler control:** `bsprof-pause` / `bsprof-resume` / `bsprof-status` over the port 8080 console (an RCE WebSocket bridge).
- **On-device profiles:** `bsprof_data_dest=local`, downloaded through `/plugin_inspect` (`dloadProf`) and `/pkgs/channel.bsprof` with digest auth.
- **Native resource poller:** poll the ECP endpoints Resource Monitor uses (`query/chanperf`, `r2d2-bitmaps`, `sgnodes/counts`, `graphics-frame-rate`, …) and write the same session JSON, so no Electron app or Xvfb is needed. Unknown: whether the `…/secret` queries answer without Roku's tool.

## Parked
