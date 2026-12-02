# M1 step 1b: abortable Resource Monitor capture

## Why

roku-mcp's `roku_rrm_capture` tool needs to cancel a capture, and a Node parent that exits mid-capture
must not leave `roku-resource-monitor` running. On POSIX the child is spawned `detached`, so its process
group outlives the parent.

## What

1. `captureResourceMonitor` takes `signal?: AbortSignal`.
   - Already aborted: reject with `PerfError('aborted')` before spawning (no file touched).
   - Aborted mid-capture: kill the process tree right away (`killTree`), reject with `PerfError('aborted')`.
   - The abort listener is removed in `finally`.
2. Parent exit: one module-level registry of live Resource Monitor pids.
   - The first live capture adds one `process.on('exit')`, `'SIGINT'` and `'SIGTERM'` handler; the last one
     to end removes them. Concurrent captures share them, so no MaxListeners warnings.
   - `exit` kills every live tree. When ours is the only listener, a signal kills every live tree, removes
     the handlers and re-raises the signal, so the parent exits as it would have without us. A signal the
     host also listens for is left to the host; the `exit` hook covers its `process.exit()`.
3. Version 0.2.0; CHANGELOG entries under `## [Unreleased]` (the PO cuts 0.2.0); README documents `signal`.

## Tests (test-first, each fails before the code)

- Abort mid-capture rejects with `aborted` and the fake's pid is gone (fixture now records its pid).
- A pre-aborted signal rejects with `aborted` and the fake never starts (no `.argv.json`).
- `process.listenerCount` for `exit`, `SIGINT`, `SIGTERM` is +1 during two concurrent captures and back to
  the baseline after.
- A parent that calls `process.exit()` mid-capture leaves no fake running.
- A parent that gets `SIGTERM` kills the fake and still exits (a real signal on POSIX; emitted in-process on
  Windows, where a real one terminates without running handlers).
- A `SIGTERM` the host handles itself leaves the capture running (we act only as the last listener).
- A capture that starts while another one is ending does not register the handlers twice.
