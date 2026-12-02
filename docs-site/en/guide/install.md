---
title: "Installation, Running & Building"
description: "Commands matching package.json for installation, development, building, editor targets, testing, type-checking, native testing, and release scanning."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/install) as the authoritative reference.
:::

# Installation, Running & Building

The commands on this page derive directly from `package.json` and the repository README. Ensure your environment satisfies [Requirements](/en/guide/requirements) before proceeding in the order below.

## Application Identifier & Existing Data

Weftale uses the application identifier `io.weftale.app`, along with dedicated namespaces for application and web storage. Existing application directories, save files, trust records, and web data remain in their legacy locations and will not be automatically migrated or deleted; the first launch of a new build will not automatically inherit prior state.

## Commands Overview

| Command | Purpose | Expected Outcome |
| :--- | :--- | :--- |
| `pnpm install` | Install frontend dependencies | Generates or updates `node_modules/`; add `--frozen-lockfile` to require the existing lockfile |
| `pnpm run dev` | Start dev server (shell + trust page origins) | Shell runs on 5173, trust page origin on 5174 |
| `pnpm run dev:editor` | Start dev server targeting authoring editor | Opens `/editor.html`, RPM includes Author |
| `pnpm run build:debug` | Build debug frontend | Artifacts written to `dist/`, channel set to debug |
| `pnpm run build:release` | Build release frontend | Artifacts written to `dist/`, debug channels stripped |
| `pnpm run build:web -- --shell-origin=… --trust-origin=…` | Build web production release | Requires two distinct HTTPS origins; outputs relative base and two CSP files |
| `pnpm run build:editor` | Build editor artifacts | Artifacts written to `dist-editor/`, defaults to debug channel |
| `pnpm run build:editor -- --release` | Build editor artifacts for release channel | Artifacts written to `dist-editor/`, channel set to release |
| `pnpm test` | Run both Node and browser test suites | All pass; browser-only suites skipped under Node |
| `pnpm run test:node` | Run Node test suite only | Unit and contract tests pass |
| `pnpm run test:web` | Run browser test suite only | Contract and UI tests pass |
| `pnpm run test:tauri` | Run native contract tests against Windows/Android debug host | Requires pre-launched debug host exposing port 9437 |
| `pnpm run test:tauri:linux` | Run Linux WebKitGTK native W3C WebDriver contract tests | Requires `webkit2gtk-driver` and `tauri-driver` |
| `pnpm run typecheck` | Check both TypeScript configurations | No output indicates success |
| `cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel` | Run host Rust tests | Tests pass |
| `cargo test --manifest-path acgcore/Cargo.toml --offline` | Run `acgcore` tests offline | Tests pass |
| `pnpm run scan:release -- dist/` | Scan release artifacts for debug markers | Outputs "No debug markers detected", exit code 0 |

## Installing Dependencies

Navigate into the framework root directory and install:

```bash
cd weftale
pnpm install
```

The repository provides `pnpm-lock.yaml`. If version drift or non-reproducible behavior occurs after installing dependencies, reinstall from the lockfile rather than upgrading packages individually:

```bash
pnpm install --frozen-lockfile
```

`pnpm install --frozen-lockfile` installs from the existing lockfile and fails if the lockfile would need to be created or updated; it does not automatically delete all of `node_modules/`. Choose the installation mode you need and use pnpm consistently, without mixing npm or yarn.

## Development Server

```bash
pnpm run dev
```

`build/dev.mjs` spawns two Vite servers simultaneously, both configured with `strictPort`:

| Port | Content | Notes |
| :---: | :--- | :--- |
| 5173 | Shell | Primary development entrypoint; opens startup verification and main UI |
| 5174 | Trust Page Origin | Isolated origin; embedded by shell via iframe, not used standalone |

Terminal output resembles:

```text
Shell: http://localhost:5173/   Trust Origin: http://localhost:5174/
```

If either port is already occupied, the server exits immediately instead of hunting for an alternate port. This is intentional: the trust page origin is pinned in build configurations, and port drift would break the isolated-origin relationship. For resolution steps, see [Troubleshooting](/en/guide/troubleshooting).

Targeting the Editor:

```bash
pnpm run dev:editor
```

The terminal output changes to:

```text
Editor: http://localhost:5173/editor.html   Trust Origin: http://localhost:5174/
```

This command sets `ADV_BUILD_TARGET=editor`, incorporating Author into the RPM root plugin set. It modifies the build target, not the listening port.

## Building

### Frontend Runtime

```bash
pnpm run build:debug
pnpm run build:release
```

Both commands write artifacts to `dist/`, differing only by channel:

| Command | Channel | Artifact Characteristics |
| :--- | :--- | :--- |
| `build:debug` | debug | Retains debug channels and dev mount markers; used for local host debugging |
| `build:release` | release | Strips debug channels and dev markers; intended for production |

The channel is determined by Vite's mode and injected as a compile-time constant. Host and frontend mutually verify channels; pairing debug artifacts with a release host (or vice versa) results in handshake failure or startup refusal.

### Web Release

Web production deployments must not use `build:release` as a substitute for dedicated web configuration; deployment origins for both the shell and trust page must be explicitly specified:

```bash
pnpm run build:web -- --shell-origin=https://game.example --trust-origin=https://trust.example
```

The two origins must be distinct, use HTTPS, contain no path components, and reject loopback or local development hosts (`localhost`, `*.localhost`, `127.*`, `::1`, `0.0.0.0`, `::`, and IPv4-mapped loopback addresses); they may also be supplied via `ADV_WEB_SHELL_ORIGIN` and `ADV_WEB_TRUST_ORIGIN` environment variables. The build sets the asset base to relative paths to support subpath hosting, and generates `web-shell.csp` and `web-trust.csp` within `dist/`; deployers must serve these as HTTP response headers. `build:release` targets Tauri only and does not bake web origins; mistakenly deploying it to the web will result in startup refusal.

Place `index.html`, the matching `offline-<revision>.js`, and `offline-app/<revision>/` in the same shell directory. Serve `offline-trust/` at the root of the independent trust origin. Publish both version directories and the worker before switching the home page. Apply `web-trust.csp` to the trust page, `web-shell.csp` to the shell, and `codec-sandbox.csp` to the versioned `codec-sandbox.html`. Retain files for releases still in use and serve workers as JavaScript. Online play remains available if the browser restricts workers or storage. An interrupted update preserves the last release prepared for offline use.

On the web, open the game online and check offline startup in the runtime information panel. Once ready, close all windows and reopen offline to play the built-in story or load a saved local pack. Select session-only directories or ZIPs again after restarting. The installed native app can start offline on its first launch.

### Editor

```bash
pnpm run build:editor
pnpm run build:editor -- --release
```

Defaults output to `dist-editor/`, with the entrypoint at `editor.html`. Without `--release`, it builds for the debug channel; with `--release`, it builds under release constraints. Never allow editor artifacts to overwrite runtime artifacts, nor deploy `dist-editor/` as the runtime web client.

### Tauri Desktop Debug

The Tauri host loads `../dist` as its frontend bundle. Build the debug frontend first, then run the host with the `debug-channel` feature:

```bash
pnpm run build:debug
cargo run --manifest-path src-tauri/Cargo.toml --features debug-channel
```

`src-tauri/build.rs` verifies that `buildChannel` in the frontend's `rpm.json` matches the `debug-channel` feature flag; a mismatch triggers compilation failure. For further host build and external package loading constraints, see `src-tauri/README.md`.

## Testing

### Two Test Suites

`pnpm test` runs the Node and browser projects defined in the configuration:

| Project | Coverage Scope | Execution Environment |
| :--- | :--- | :--- |
| node | `test/unit/` and `test/contract/` | Node |
| web | `test/contract/` and `test/ui/` | Headless browser, defaults to system Edge |

The browser project re-runs contract tests inside a real browser engine and executes additional UI tests that rely on DOM APIs. Because the Node project omits `test/ui/`, "skipped" items typically indicate test cases reserved for the browser project rather than broken tests.

```bash
pnpm test
pnpm run test:node
pnpm run test:web
```

The default browser is system Edge. When Edge is unavailable or another engine is required:

```bash
ADV_TEST_BROWSER=chromium pnpm run test:web
```

In PowerShell, execute:

```powershell
$env:ADV_TEST_BROWSER = 'chromium'
pnpm run test:web
```

Allowed values are `webkit`, `chromium`, and `firefox`; other values trigger an immediate error during configuration loading. Handling for WSL and proxy variables is documented in [Requirements](/en/guide/requirements).

### Type Checking

```bash
pnpm run typecheck
```

This command sequentially validates `tsconfig.json` and `tsconfig.node.json`. Success produces no output; failures list filenames, line numbers, and error codes. Type checking does not replace testing, and testing does not replace type checking.

### Rust Testing

```bash
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
cargo test --manifest-path acgcore/Cargo.toml --offline
```

The first command tests host routing, file guards, package export, and trust storage logic; `debug-channel` is a required feature for tests. The second runs `acgcore` offline, depending strictly on the lockfile and local cache.

### Real Host Testing

```bash
pnpm run test:tauri
# Linux WebKitGTK native W3C WebDriver contract, host smoke, and pack-writer smoke:
pnpm run test:tauri:linux
pnpm run test:tauri:linux:smoke
pnpm run test:tauri:linux:pack-writer
```

`test:tauri` connects via `test/host/native.config.ts` to an already-running debug host: Playwright attaches to WebView's remote debugging port 9437 and loads the contract test page into the host runtime; on Linux native desktop (where WebKitGTK exposes no Chromium CDP port), `test/host/linux-webdriver.mjs` drives the real debug window via `tauri-driver` + `WebKitWebDriver`. Before running `test:tauri`:

1. Build and launch the debug host;
2. On Windows, `debug-channel` builds automatically expose WebView2 remote debugging port 9437; other WebViews must prepare debugging connections per platform conventions; production channels never expose this port;
3. Ensure the application is in a launchable state before test scripts take control of the page.

If the script cannot find the host, it errors with "No testable Tauri shell found". Detailed scripts and constraints are described in `test/host/` and [Troubleshooting](/en/guide/troubleshooting).

## Release Scanning

Before release, scan frontend artifacts or host binaries to verify that debug markers have not leaked into release builds:

```bash
pnpm run build:release
pnpm run scan:release -- dist/
```

The scanner inspects two specific markers:

| Marker | Source |
| :--- | :--- |
| `__ADV_DEV_ONLY_MOUNT__` | Frontend development mount marker |
| `ADV-DEBUG-ROUTE-MARKER` | Rust debug route marker |

When clean, it prints "No debug markers detected" and exits with 0; if any marker is encountered, offending files and markers are printed to stderr and the command exits with 1. After building the host binary, pass the actual binary path to this same command; do not assume a release is clean after scanning `dist/` alone.

::: warning Do Not Mask Detections with Exclusions
If the scan detects markers, investigate why debug code leaked into artifacts (wrong channel, stale artifacts, manual copying, source maps, etc.) and rebuild. Adding exclusions to the scanner defeats the purpose of release verification.
:::

## Recommended Execution Sequence

```text
Daily Dev:    pnpm install -> pnpm run dev -> pnpm run typecheck -> pnpm test
Pre-Commit:   pnpm run typecheck -> pnpm test -> (if src-tauri changed) cargo test ... --features debug-channel
Pre-Release:  pnpm run build:release -> pnpm run scan:release -- dist/ -> build host binary -> scan binary
```

For detailed symptom diagnosis, see [Troubleshooting](/en/guide/troubleshooting); for non-command installation questions, consult [FAQ](/en/guide/faq).
