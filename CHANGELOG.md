# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (0.x until v1.0.0).

## [Unreleased]

### Added
- `captureBsprof`: streams a BrightScript Profiler `.bsprof` from a LAN device or a Roku Cloud Emulator Cloud Device, and presses Home at the end so the device finishes the profile.
- `withBsprof`: enables profiler streaming in a channel manifest.
- `captureResourceMonitor`, `findResourceMonitor`, `rrmArgs`: run Roku Resource Monitor headless and return its session JSON.

### Security
- The RCE token is sent only to https `rce.roku.com` URLs (roku-rce `assertTokenUrl`), also when Resource Monitor sends it; it never goes on a command line and is redacted from errors.
