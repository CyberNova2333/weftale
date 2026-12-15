---
title: "Troubleshooting"
description: "Symptom-driven troubleshooting guide covering ports, dependencies, wasm32, test browsers, WebView2 remote debugging, Cargo offline builds, release scanning, and documentation site ports."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/troubleshooting) as the authoritative reference.
:::

# Troubleshooting

Collect three items of information first: full error output with exit codes, executed command and build channel, and Node/pnpm/Rust/Cargo versions along with any test environment variables. The top bar "Logs" provides loading outcomes, rejection reasons, and the last 300 telemetry events; terminal output and browser DevTools expose build and runtime exceptions. When reporting issues, never include private keys, access credentials, or identity-revealing local paths.

## Quick Symptom Reference

| Symptom | Common Cause | Resolution |
| :--- | :--- | :--- |
| `pnpm run dev` exits immediately citing port in use | 5173 or 5174 already occupied | Terminate occupying process; do not alter only one port |
| `pnpm install` fails, malformed dependency tree | Node version mismatch, mixed package managers, registry or proxy issues | Switch to Node 24.x; reinstall cleanly via lockfile |
| Build fails during `acgcore` compilation | Missing `wasm32-unknown-unknown` target or incomplete offline cache | Add target; fetch dependencies online first if needed |
| Tests fail to find system Edge | System lacks Edge | Set `ADV_TEST_BROWSER` and install Playwright browser |
| Browser tests cannot connect to local service | WSL mirrored networking, proxy environment variables | Set `ADV_TEST_HOST=127.0.0.2`, unset proxy variables |
| `test:tauri` fails with shell not found | Host not running or port 9437 not open | Launch debug host first, then connect via CDP |
| Immediate "Startup Refused" upon launch | Channel, RPM, or entrypoint hash mismatch | Rebuild artifacts matching the host channel |
| Extension unit load rejected | Manifest, signature, policy, or contract version unmet | Diagnose against reason code |
| Trust page blank or hangs awaiting connection | 5174 not running, iframe blocked, font failed | Check both dev servers and trust page origin |
| Settings lack "UI Implementation" option | Currently only one candidate per UI and no uninstalled choice | Normal behavior; inspect after loading additional implementations |
| Skin applied but some elements unchanged | Field rejected, image missing, selector mismatch, or browser lacks selector support | Inspect logs; check skin directory, control names, and property scope |
| Skin reverts to built-in styles | Explicitly chose No Skin, provider uninstalled, or skin failed to load | Inspect Display settings selection and source; check logs and package load |
| Release scan detects debug markers | Artifact built with debug channel or source scanned | Rebuild in release mode; scan only target artifacts |

## Port Conflicts

The development server occupies two fixed ports: 5173 for the shell, and 5174 for the isolated-origin trust page; the documentation site uses 5175. `build/dev.mjs` configures `strictPort` for 5173/5174; if occupied, it exits immediately without port hunting—the trust page origin forms part of the isolated-origin security relationship, and port drift breaks the shell's connection to it.

In Windows PowerShell, inspect occupied ports:

```powershell
Get-NetTCPConnection -LocalPort 5173 -State Listen |
  Select-Object LocalPort, OwningProcess
Get-Process -Id <Occupying Process PID>
```

Once confirmed to be an orphaned dev server, terminate it and retry:

```powershell
Stop-Process -Id <PID>
```

Do not bypass conflicts by modifying 5173 to 5176. Changing one port breaks Vite configurations, trust page origins, and test assumptions simultaneously; changing ports requires synchronized updates across all references and re-verification. The documentation site is fixed at 5175 (see below).

## Dependency Installation Failures

Verify `node --version` is 24.x and pnpm is used exclusively. Common causes:

| Cause | Resolution |
| :--- | :--- |
| Node is not 24.x | Switch version, remove `node_modules/`, reinstall via lockfile |
| Mixed package managers (npm / yarn) | Use pnpm exclusively; remove other lockfiles |
| Dependency tree broken by manual upgrades | Rebuild strictly with `pnpm install --frozen-lockfile` via `pnpm-lock.yaml` |
| Registry unreachable or certificate error | Check registry and network; do not echo proxies containing credentials |
| Proxy intercepts loopback addresses | Remove `http_proxy` / `https_proxy` before running local tests |

```bash
pnpm install --frozen-lockfile
```

`pnpm install --frozen-lockfile` installs from the existing lockfile and fails if it must be created or updated. It does not automatically wipe `node_modules/` or resolve Node version and registry connectivity issues.

## Missing wasm32 Target

A typical compilation failure in `build/acgcore-plugin.ts` indicates `wasm32-unknown-unknown` is missing. This is not a frontend dependency problem; reinstalling `node_modules/` will not resolve it.

```bash
rustup target add wasm32-unknown-unknown
rustup target list --installed
```

The output must include `wasm32-unknown-unknown`. Then verify `acgcore` independently:

```bash
cargo build --offline --release --target wasm32-unknown-unknown --manifest-path acgcore/Cargo.toml
```

If the offline build errors on missing crates, your local Cargo cache is incomplete. Fetch dependencies in a connected environment first before returning to offline builds:

```bash
cargo fetch --manifest-path acgcore/Cargo.toml
```

Never delete `Cargo.lock` to force re-resolution; the lockfile is prerequisite for reproducible offline builds.

## Test Browsers

Browser page verification and compatibility testing use Playwright. The settings below configure repository regression scripts:

The browser project in `pnpm test` defaults to system Edge (`channel: 'msedge'`). Without Edge installed, tests fail at browser launch rather than within test suites.

| Environment Variable | Value | Notes |
| :--- | :--- | :--- |
| `ADV_TEST_BROWSER` | `webkit`, `chromium`, `firefox` | Switch to Playwright's bundled browser engine |
| `ADV_TEST_HOST` | `localhost` or loopback address | Bind web test server to specified address |
| `ADV_TEST_PORT` | Integer 1–65535 | Override web test project port when default is blocked or occupied |

PowerShell example:

```powershell
$env:ADV_TEST_BROWSER = 'chromium'
pnpm run test:web
```

When using a Playwright browser for the first time, install the engine first (e.g. `pnpm dlx playwright install chromium`).

Under WSL mirrored networking, processes may fail to connect to `127.0.0.1`; switch to `127.0.0.2` and clear proxy variables:

```powershell
$env:ADV_TEST_BROWSER = 'chromium'
$env:ADV_TEST_HOST = '127.0.0.2'
Remove-Item Env:http_proxy -ErrorAction SilentlyContinue
Remove-Item Env:https_proxy -ErrorAction SilentlyContinue
pnpm run test:web
```

`ADV_TEST_BROWSER` accepts only the three listed values; `ADV_TEST_HOST` accepts only `localhost` or loopback addresses; public IP addresses are rejected. Proxy variables will prevent browsers from reaching local test servers.

> Note: Native Linux WebKitGTK debug windows do not expose CDP port 9437; run `pnpm run test:tauri:linux` / `test:tauri:linux:smoke` / `test:tauri:linux:pack-writer` (driven via `WebKitWebDriver` + `tauri-driver`) instead.

## WebView2 Remote Debugging

Real host testing connects to an already-running host rather than spawning a new browser:

1. Build debug frontend: `pnpm run build:debug`;
2. Launch Windows host with `debug-channel` feature;
3. Verify host's automatically exposed WebView2 remote debugging port 9437 is reachable;
4. Run `pnpm run test:tauri`.

Repository scripts connect to:

```text
http://127.0.0.1:9437
```

`test/host/native-runner.js` inspects active browser contexts for pages with URLs starting with `http://tauri.localhost` or `tauri://localhost`. If not found, it errors: "No testable Tauri shell found; runs must start with a properly launched application." Do not attempt cold app launch via test scripts, nor run tests before the application achieves "Framework Ready".

Check port connectivity: `Test-NetConnection -ComputerName 127.0.0.1 -Port 9437`.

The Windows host automatically appends `--remote-debugging-port=9437` under `debug-channel` builds; release channels omit this parameter. If the port is closed, verify that the running host is the debug build. Never expose port 9437 to non-loopback addresses, as it grants full page debugging capabilities over the network.

## Startup Refused on First Run

When startup fails, the interface halts at "Startup Refused", presents a reason code, and cleans up scopes created during that run. Common causes:

| Reason Code | Likely Cause | Resolution |
| :--- | :--- | :--- |
| `GUARD_RPM_HASH_MISMATCH` | Frontend channel does not match host; `rpm.json` mismatch | Rebuild artifacts for matching channel; do not reuse old `dist/` |
| `GUARD_ROOT_ENTRY_MISMATCH` | Root plugin entrypoint bytes diverge from RPM record | Clean `dist/` and rebuild; verify generated files were not edited |
| `GUARD_INDETERMINATE` | Malformed `rpm.json`, read failure, or host backend missing | Verify build completeness; check terminal and logs |
| `GUARD_SIGNATURE_INVALID` | Signature manifest or unit signature invalid | Check signature files, public keys, and manifest sources |

Investigation sequence: ensure the build command matches the target channel; clean `dist/` and rebuild; ensure `rpm.json` was generated in the current build; on Tauri, verify handshake was not aborted due to channel or hash mismatch. If failure persists, preserve reason codes and logs, and report via [Feedback Channels](/en/project/feedback). For the complete error code inventory, see [Loader Pipeline & Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard).

## Cargo Offline Build Failures

`acgcore` testing and compilation mandate `--offline`:

```bash
cargo test --manifest-path acgcore/Cargo.toml --offline
cargo build --offline --release --target wasm32-unknown-unknown --manifest-path acgcore/Cargo.toml
```

Offline failures typically mean missing cache or mismatched lockfiles: verify `Cargo.lock` is unedited; run `cargo fetch` in a connected environment; re-run offline verification. If proxies block crates.io, resolve network configuration rather than copying crates manually into the repo.

Host tests are not offline commands, but remain subject to Cargo cache and platform libraries:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
```

Missing system libraries (such as WebKitGTK development packages on Linux) manifest as linker errors rather than Rust code defects; install platform prerequisites per [Requirements](/en/guide/requirements).

## Release Scanner False Positives

The scanner checks two markers exclusively: frontend development mount marker `__ADV_DEV_ONLY_MOUNT__` and Rust debug route marker `ADV-DEBUG-ROUTE-MARKER`. Correct usage scans target artifacts only:

```bash
pnpm run build:release
pnpm run scan:release -- dist/
```

After building the host binary, pass the actual binary path to this same command. Common causes:

| Source | Resolution |
| :--- | :--- |
| Scanned source directory or `node_modules/` | Scan only `dist/` and final binary |
| Scanned debug artifacts | Rebuild using `build:release` before scanning |
| Stale files lingering in `dist/` | Clean output directory and rebuild |
| Debug code improperly imported into release entry | Fix source imports; do not add scanner exclusions |

When triggered, the command exits with 1, writing offending files and markers to stderr. Release check failures must block release; adding exclusions merely masks bugs.

## Documentation Site Port 5175

The documentation site is an independent project located in `docs-site/`, separate from the framework development server:

```bash
cd docs-site
pnpm install
pnpm run docs:dev
```

The dev server port is configured as 5175 to avoid conflicting with the framework's 5173 and 5174. If 5175 is occupied, free the port; never redirect it to 5173/5174, which would conflict with the shell or trust page. Build and preview commands:

```bash
pnpm run docs:build
pnpm run docs:preview
```

Artifacts reside in `.vitepress/dist/`. The official documentation site is served at <https://docs.cbnv.me/weftale/>; project Pages (`docs-site/public/CNAME` set to `weftale.cbnv.me`) hosts the public web preview and compiled documentation handoff, or you can host the built directory on any static server.

## Trust Page and Audio

If the trust page is blank or hangs: verify that both 5173 and 5174 appeared in the terminal; ensure the trust page was not opened standalone (without shell connection it will not enter the app); inspect browser console for iframe CSP blocks; check whether built-in fonts failed to load (failure locks write actions); check if visible viewport is below 300px width or 200px height, or if the tab is hidden. If the trust page fails to respond within 10 seconds, the shell reports "Trust page did not respond".

If audio produces no sound: click the "Click to unlock audio" capsule on stage or perform any click/key interaction; check master and channel volume sliders in standalone or playback settings; ensure the active story actually contains audio assets. The built-in sample "A Belated Letter" contains no audio and cannot be used to verify audio playback.

## Navigation, Settings, and Skins

| Symptom | Verification & Resolution |
| :--- | :--- |
| Home view shows no chapters | Verify whether loaded data pack registered chapters; empty state does not pre-populate gameplay entries |
| Chapter displays "Locked" | Reflects chapter availability; home view does not speculate on unlock criteria |
| UI reports failure to open view | Check logs for parameter or render errors; shell will attempt back navigation; clicking buttons repeatedly will not bypass |
| Runtime info and unit list disappear upon opening settings | Standalone settings temporarily hide these areas; returning home restores them |
| Selected implementation or skin marked "Uninstalled" | Preference is retained while falling back to default UI or built-in styles; re-loading the unit restores selection |
| Dark mode does not affect certain colors | Check if skin provides only `light`; unprovided themes retain built-in color palette |
| Skin layout differs from stage scaling | Skin positions and dimensions use CSS pixels directly, scaled by shell zoom; stage proportional scaling is not applied |
| Small buttons do not visually expand | The 44×44 CSS px minimum touch target is padded by transparent hitboxes, leaving visual layout unchanged |

Skin JSON read failures revert the entire skin to built-in styles; invalid properties are rejected individually; single missing images skip only dependent styling. Inspect top bar "Logs", then cross-check against [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation); never inject arbitrary CSS into skin JSON.

Clicking "Restore Group Defaults" in Display settings clears skin preferences, restores the light theme, 100% scale, and default UI implementation, and reapplies the default skin. To retain unskinned visuals, explicitly choose "Built-in Styles (No Skin)". On Android, back button events dispatched to the active trust page reject pending adjudications or close trust management, without approving or popping underlying routes.

Returning after Android releases the background Activity opens the home screen. Use the save panel to resume saved progress. Unsaved progress needs to be replayed. If Back stops responding or a slot fails to load, record the Android and WebView versions and the steps taken before returning to the app.

## Information to Collect Before Reporting

Before reporting issues, assemble: executed command, exit code, and complete error output; build channel and confirmation of frontend/host channel alignment; `node --version`, `pnpm --version`, `rustc --version`, and `cargo --version`; whether `ADV_TEST_BROWSER`, `ADV_TEST_HOST`, or proxy variables were set (list variable names only); error reason codes and unit IDs from the top bar log.

Never attach private keys, access tokens, complete trust stores, or local file paths revealing personal information. For broader categorization, see [FAQ](/en/guide/faq); for command references, see [Installation, Running & Building](/en/guide/install).
