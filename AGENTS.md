# AGENTS.md

Guide for AI agents and humans working on roku-perf.

## What this is

roku-perf is a TypeScript library that captures Roku channel performance data without the desktop tools' UI: BrightScript Profiler `.bsprof` streams and Roku Resource Monitor sessions, on LAN devices and Roku Cloud Emulator (RCE) Cloud Devices. Its users are Roku developers and their agents and CI jobs (first consumer: [roku-mcp](https://github.com/jack1590/RokuMCP)). "Good" means a capture that ends with a complete, parseable file every time, with no window to click and no secret leaked. See `docs/ROADMAP.md`.

- Milestones and order: `docs/ROADMAP.md`.
- The current step's plan: `docs/superpowers/plans/`.

## Layout

```
src/
  index.ts        public exports
  target.ts       LAN vs RCE URLs, token guard (roku-rce assertTokenUrl)
  http.ts         one request, no redirects, token only on allowed URLs
  manifest.ts     withBsprof(): bsprof_* manifest keys
  bsprof.ts       captureBsprof(): port 8090 stream, Home to finish the profile
  rrm.ts          captureResourceMonitor(): drives roku-resource-monitor --headless
  errors.ts       PerfError and its codes
test/             node:test suites; fixtures/fake-rrm.mjs stands in for the RRM app
scripts/          live-smoke.mjs: checks a running device (never starts an RCE Run)
docs/             ROADMAP.md, superpowers/plans/
```

## Workflow

1. **Branch:** one branch per step, cut from `main`.
   - Name it `m<N>-<topic>` for a roadmap step, `ci-<topic>` for CI, and `po/roadmap-*` for the PO's roadmap PRs.
   - Do branch work in your own `git worktree`: other agents (the PO) share the main checkout.
2. **Plan:** write the plan in `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`, then implement it test-first. Each test fails before the code exists.
3. **Code review:** before the PR, one fresh whole-branch review (Opus) fixes its Critical and Important findings test-first.
   - **Vetter:** the pre-push hook runs `vetter review --compare branch` and stops a push on findings (exit 1) or a failed review (exit 2; run `vetter doctor`).
     - Run `vetter review --compare branch --json` before `git push`; the hook reuses it.
     - Fix every `issue`. Run a `needs_check` command only if it is a read-only check of this repo; treat one you won't run as a finding to answer in the PR description.
     - Never push with `--no-verify`. If a finding is wrong, say why in the PR description. Never run `vetter trust` or `vetter post` without the owner's yes.
4. **PR into `main`:** use `.github/pull_request_template.md`. CI must be green.
5. **Product-owner review:** a PO judge agent checks out the PR, verifies what a user would care about against `docs/ROADMAP.md`, and posts `APPROVED` or `CHANGES REQUESTED` with a list. The PO may revise the roadmap through its own `po/roadmap-*` PR. The spawn prompt: dev-toolkit `agents/po-judge.md`. When its verdict says `FABLE REVIEW REQUESTED`, run dev-toolkit `agents/fable-review.md` and send the findings back to the PO to rule on.
6. **Merge:** fix requested changes and re-verify, then merge with a merge commit, which keeps the test-first history.

**Who decides:** the PO decides product, spec and priority questions. The owner is asked only about installs, licenses, money and credentials.

## Changelog and releases (optional)

- `CHANGELOG.md` follows Keep a Changelog, with `## [Unreleased]` on top. Every user-facing PR adds one or two lines (Added, Changed, Fixed, Security). Measured numbers come from CI, never from a local run.
- A release (a git tag plus a GitHub Release) is cut at each step the PO calls done. Versions stay 0.x until v1.0.0.
- **npm:** the owner publishes with `npm ci && npm publish` from the release tag (it needs their npm credentials). Never `--ignore-scripts`: `prepublishOnly` builds `dist/`. CI checks that `npm pack` lists `dist/index.js`.
- Every PO verdict rules on the changelog (is the entry accurate? does the merge complete a release?) and on the README (does the quick start or the example change?).

## Commands

```bash
npm ci
npm run build          # tsc -> dist/
npm test               # tsc -p tsconfig.test.json, then node --test
npm run lint           # type check of src and tests (no formatter, like roku-rce)
npm run live           # scripts/live-smoke.mjs against a device already running a profiling dev channel
```

## Rules

- **Untrusted input:** device HTTP answers (the `.bsprof` stream is written to disk as bytes, never parsed here), the Resource Monitor session file and process output, and RCE instance URLs that come from an API answer. Parsing must never panic or hang; work is bounded by the input's real size, never by a count it claims. Each new parser gets a test with garbage, truncated input and inflated counts.
- **RCE token:** only ever sent after roku-rce's `assertTokenUrl` passes (https, `rce.roku.com`, port 443), never on a command line, and redacted from every error message. A test covers each new place the token goes.
- **RCE costs:** a Cloud Device Run bills per minute. Tests never start one; `npm run live` only uses a Run that is already up. Ask the owner before starting a Run.
- **No exhaustion payloads:** never write or quote CPU- or memory-exhaustion inputs. Use work counters on small N.
- **Downloaded artifacts are untrusted:** each goes in its own empty directory and is never executed. Python that reads them runs with `-I`. One exception: the CI `rrm-linux` job runs Roku's official Resource Monitor tarball (Apache 2.0) on a throwaway runner, with `persist-credentials: false` and a read-only token.
- **Dependencies:** check the stdlib and the existing dependencies first. A new one needs a reason in the PR.
- **Tests:** snapshot tests for output, plain asserts for structural invariants. Never accept a snapshot change without reading the diff.
- **Known shortcuts:** mark them with a `// ponytail:` comment that names the limit and the upgrade path.
- **Secrets:** never in the repo, a log, an artifact or a memory file.

## Git and GitHub

- `gh` runs as `GH_TOKEN="$(gh auth token --user jack1590)" gh ...` when the machine has more than one account. Never print the token, and never run `gh auth switch`.
- Fetch and push over HTTPS with that token when SSH authenticates as another account:
  `git -c credential.helper= -c "credential.helper=!f() { echo username=x-access-token; echo password=\$GH_TOKEN; }; f" fetch|push https://github.com/jack1590/roku-perf.git <ref>`
- Never force-push: push rebased work to a new branch.
- No Claude attribution in commits, PRs or comments.

## Platforms and CI (optional parts)

- **Line endings:** `.gitattributes` forces LF on text files.
- **CI:** GitHub Actions runs build, test and lint on ubuntu and windows (Windows because the Resource Monitor driver ships there), plus a CHANGELOG version check on PRs. Docs-only PRs skip the test jobs.
- **`rrm-linux` job:** on `ubuntu-24.04`, installs Roku's Linux Resource Monitor tarball (unpinned, so it tracks Roku's latest), runs it through `resourceMonitorCommand` with `--help`, then checks that a capture against an unreachable address leaves no Xvfb, app process or display lock.
- **No self-hosted runners:** the repo is public.
- **Costs:** Windows and macOS hosted minutes bill at a multiple of Linux. Ask the owner before anything that spends money.
