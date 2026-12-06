---
title: "Requirements"
description: "Prerequisites for running, building, and testing Weftale: Node, Rust, wasm32 target, browsers, Tauri prerequisites, as well as disk and network considerations."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/requirements) as the authoritative reference.
:::

# Requirements

This page details what is needed to "run locally" versus what is required to "build and test". The shortest path requires only Node.js and Rust; if you also intend to build the Tauri desktop host, you will additionally need the platform-specific toolchain.

## Overview Table

| Component | Requirement | Purpose | Verification Command |
| :--- | :--- | :--- | :--- |
| Node.js | 24.x; verified on 24.21 in dev and testing | Vite dev server, build scripts, Node test project | `node --version` |
| pnpm | Fast, disk space efficient package manager; uses repository `pnpm-lock.yaml` | Install dependencies, execute scripts | `pnpm --version` |
| Rust | Stable 1.82 or higher | Tauri host, `acgcore`, WASM compilation | `rustc --version` |
| Cargo | Provided with Rust toolchain | Build `src-tauri` and `acgcore` | `cargo --version` |
| wasm32 Target | `wasm32-unknown-unknown` | Compiles `acgcore` to WASM for isolated runtime environments | `rustup target list --installed` |
| Browser | Modern browser; tests default to system Edge | Access shell during dev; browser test project | Open `http://localhost:5173/` |
| Tauri Prerequisites | Platform C/C++ toolchains and WebView runtimes | Build desktop or mobile hosts | See below |

::: tip Rust is Required Even for Web-Only Development
The web build compiles `acgcore` into WASM via `build/acgcore-plugin.ts`. Therefore, even if you are not building the Tauri host, Rust and the `wasm32-unknown-unknown` target are still mandatory. Merely reading documentation or running pre-built artifacts is exempt from this requirement.
:::

## Node.js

Development and testing utilize Node.js 24.x; the repository is verified on Windows and Linux using 24.21. Dependency versions are pinned in `pnpm-lock.yaml`. Do not mix other package managers when installing, and never delete the lockfile without prior impact assessment.

```bash
node --version
pnpm --version
```

If your Node.js version is below 24, `pnpm install` may still succeed, but build and test results are unsupported, and any encountered issues cannot be reproduced against the documented baseline. Switch to 24.x using a version manager before reinstalling dependencies.

All repository scripts are executed through pnpm; do not invoke global versions of `vite`, `vitest`, or `tsc` directly, as they may resolve to mismatched major versions.

## Rust and wasm32

Host code utilizes `Option::is_none_or`, setting the minimum Rust requirement to 1.82; use the stable toolchain without requiring nightly. During builds, `acgcore` is compiled offline to `wasm32-unknown-unknown`, so this target must be installed in advance.

```bash
rustc --version
cargo --version
rustup target list --installed
```

The output of `rustup target list --installed` must include:

```text
wasm32-unknown-unknown
```

If it is missing, run:

```bash
rustup target add wasm32-unknown-unknown
```

Then re-run the build. If the target is missing, initial builds will fail during the `acgcore` compilation step with an error indicating `wasm32-unknown-unknown` is needed; this is not a frontend dependency problem, and reinstalling `node_modules` will not resolve it. For resolution steps, see [Troubleshooting](/en/guide/troubleshooting).

::: warning Offline Compilation Relies on Local Cargo Cache
The build command for `acgcore` includes `--offline`, fetching dependencies strictly from `Cargo.lock` and the local Cargo cache. When building on a fresh machine for the first time, if the cache lacks required crates, you must first complete a dependency fetch in a connected environment before stable offline builds are possible.
:::

## Browsers and Test Environments

The development server only requires a modern browser. The test configuration includes a specific default path: the browser project in `pnpm test` uses headless system Edge (`channel: 'msedge'`). Consequently:

- Windows environments typically have Edge installed by default, requiring no extra setup;
- Environments without system Edge (e.g., certain WSL images) must switch to Playwright's bundled browsers;
- If you only want to manually experience the web app, no special browser preparations are needed for testing.

| Environment Variable | Allowed Values | Purpose |
| :--- | :--- | :--- |
| `ADV_TEST_BROWSER` | `webkit`, `chromium`, `firefox` | Switch to Playwright's bundled corresponding browser |
| `ADV_TEST_HOST` | `localhost` or loopback address (e.g., `127.0.0.2`) | Rebind web test server to specified loopback address |
| `http_proxy` / `https_proxy` | Unset | Local tests must not access loopback addresses through a proxy |

Under WSL mirrored network mode, processes might fail to connect to their own `127.0.0.1`; in such cases, set `ADV_TEST_HOST=127.0.0.2`. If your environment sets proxy variables, remove them before running tests, otherwise browsers may fail to connect to local test servers. For concrete commands, see [Installation & Build](/en/guide/install) and [Troubleshooting](/en/guide/troubleshooting).

## Additional Prerequisites for Tauri Desktop Builds

Building Tauri 2 desktop apps requires platform toolchains in addition to Node and Rust. The table below outlines generic requirements; consult official Tauri 2 documentation for specific package names and versions.

| Platform | Additional Prerequisites | Notes |
| :--- | :--- | :--- |
| Windows | MSVC C++ Build Tools; WebView2 Runtime | Windows 11 usually bundles WebView2; lite/stripped editions require manual installation |
| Linux | `webkit2gtk` 4.1 development libraries and common build tools; running `test:tauri:linux*` requires `webkit2gtk-driver` (`WebKitWebDriver`) and `tauri-driver` | Distribution packages such as GTK, Soup, etc., are also required |
| macOS | Xcode Command Line Tools | Desktop builds and signing chains rely on system tools |
| Android | Android SDK, NDK, JDK | Used by Tauri 2 Android project |
| iOS | Xcode and corresponding SDKs | Requires macOS and valid signing configurations |

Frontend artifacts for desktop debug builds must match the host build channel. Build the debug frontend first, then run the host with the `debug-channel` feature:

```bash
pnpm run build:debug
cargo run --manifest-path src-tauri/Cargo.toml --features debug-channel
```

`src-tauri/build.rs` verifies that the `buildChannel` in frontend `rpm.json` matches the compilation features; a mismatch causes compilation to fail immediately, preventing the application from launching with inconsistent channels at runtime. Production builds must use `pnpm run build:release` and must not include `debug-channel`.

## Disk and Network Considerations

### Disk Space

Reserve several gigabytes of disk space; actual usage varies depending on platform, Rust target, and browser caches. Primary disk consumers include:

| Directory or Cache | Content |
| :--- | :--- |
| `node_modules/` | Frontend dependencies and build tools |
| `src-tauri/target/` | Compilation artifacts for Tauri host and Rust dependencies |
| `acgcore/target/` | WASM build artifacts and Rust dependency cache |
| Playwright browser cache | Only required when switching via `ADV_TEST_BROWSER` |

Never place external packages into the repository. The web client only writes translation artifacts to site-private storage (OPFS) when OPFS, Web Locks, and the file handle’s `createWritable` method are all available; the Tauri client writes to `packs/` in the application data directory, using `packs-staging/` as the temporary staging area. The repository itself contains zero third-party content, with test fixtures strictly using self-authored minimal datasets.

### Network Access

- `pnpm install` requires access to the npm registry; initial Cargo builds for `src-tauri` need to download crates specified in the lockfile.
- The build command for `acgcore` is offline, but initial runs still require local cache; fresh environments can complete dependency fetching while connected.
- When switching to Playwright bundled browsers, download the corresponding browser engines via standard Playwright workflows.
- Remove `http_proxy` / `https_proxy` before running local tests; loopback addresses should not traverse a proxy.
- Built-in samples and local loading workflows do not rely on external content services. `Online` client protocols and the isolated credential channel are implemented; account, live-ops, payment, and other online features require a compatible external service configured by the operator. The framework does not include an operations backend.

::: danger Never Commit Content or Private Keys to Repository
The repository hosts only framework source code and original samples. Never commit third-party scripts, images, audio, distribution packages, private keys, or access credentials. Root key tools must write to paths outside the repository; private keys must never be printed or uploaded.
:::

## Version Matrix and Common Misconceptions

| Misconception | Reality |
| :--- | :--- |
| "Node 22 runs fine, it should be okay" | Untested against 24.x baseline; switch back to 24.x first if encountering build or test anomalies |
| "`pnpm run dev` works without Rust" | It will not; initial builds compile `acgcore` to WASM |
| "5174 is a second application window" | It is an isolated-origin trust page embedded by the shell via iframe |
| "System Edge is strictly required to run the framework" | No; it is merely the default browser for the test configuration |
| "`debug` and `release` artifacts can be mixed" | No; the host checks the channel and rejects mismatched handshakes |
| "Built-in samples contain only script data" | Built-in samples include original framework story data and the `framework.battle` graphics resource pack; third-party work content is not distributed with the repository |

## Next Steps

- Install dependencies, launch dev server, build, and test: [Installation & Build](/en/guide/install)
- What you see on first launch: [First Run](/en/guide/first-run)
- Environment troubleshooting: [Troubleshooting](/en/guide/troubleshooting)
- Frequent installation and testing issues: [FAQ](/en/guide/faq)
