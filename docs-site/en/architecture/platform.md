---
title: Web & Tauri Platforms
description: Web baseline, Tauri native enhancements, capability matrix, zero platform branching in core, responsive UI, external packages, and trust store architecture.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/platform) as the authoritative reference.
:::

# Web & Tauri Platforms

The framework contains a single core codebase. **The web version provides the vast majority of functionality supported by standard browsers, while Tauri exclusively bridges platform gaps**—this represents an immutable architectural stance. The core layer never evaluates runtime environments; platform variations exist solely within host adaptation layers.

Related interfaces: [Platform Plugin Reference](/en/plugins/platform); cross-platform asset reading: [Asset Pipeline](/en/architecture/asset); installation & build: [Installation & Build](/en/guide/install).

## Six Hard Rules

| Identifier | Rule |
| --- | --- |
| R1 | Core layer (Kernel and all Large Plugin business logic) **must** run fully in standard browsers; importing Tauri or Node APIs is strictly prohibited |
| R2 | Platform differences may surface only via `caps:*`, `host:backend@1`, or host bindings; missing capabilities must trigger graceful degradation or explicit disabling, **crashing is strictly prohibited** |
| R3 | Any feature achievable within browsers **must** be implemented in the web version first; Tauri exclusively supplements differences |
| R4 | Platform-locked code is prohibited; host variations are **restricted solely** to `host/` and `src-tauri/`; core layers forbid compile-time conditional branching |
| R5 | Tauri release artifacts target all supported platforms, compiled identically from the exact same core codebase |
| R6 | Host adaptation layers must pass the identical contract test suite, executed on both web and Tauri runtimes |

## Zero Platform Branching in Core Layers

| Location | Permitted Responsibilities | Prohibited Actions |
| --- | --- | --- |
| `src/core/`, `src/shared/` | Rely exclusively on standard browser capabilities | Importing Tauri/Node APIs, branching on environment checks, compile-time feature flags |
| `src/boot/` | The **sole** location checking runtime environments, evaluated once at boot | Scattering environment detection across modules |
| `src/host/web/`, `src/host/tauri/` | Host-specific adaptations for Web and Tauri | Being directly imported by core layers |
| `src-tauri/` | Native routes, file access, trust store, and sensitive capabilities | Delegating credentials or sensitive decisions to web layer discretion |

Startup invokes `hasTauri()` once within `src/boot/main.ts` (`src/host/tauri/ipc.ts` checks `'__TAURI_INTERNALS__' in globalThis || '__ADV_HOST_INVOKE__' in globalThis` so custom-scheme `trust://localhost` sub-origins on WebKitGTK/macOS also detect the native host): web pathways initialize `createWebHost()`, while Tauri pathways perform a handshake before mounting `createTauriHost(tier)`. Downstream Kernel, Large Plugins, and extension units observe an identical host interface.

Contract tests leverage the same test suites: web regressions drive system Edge by default; Windows and Android debug builds connect via CDP (9437) to execute the shared bundle; Linux native WebKitGTK windows execute shared contracts and smoke tests via `test:tauri:linux*` (W3C WebDriver: `WebKitWebDriver` + `tauri-driver`); Playwright browser checks are logged separately, and results across runtimes or tools never substitute for one another.

## Capability Matrix

| Capability Domain | Web (Baseline) | Tauri (Extension) | Current Status |
| --- | --- | --- | --- |
| **Positioning** | Functional baseline | Supplements capabilities browsers cannot provide | Completed |
| **Rendering** | Canvas 2D default; PixiJS (WebGL) loaded on demand | Identical to Web, running within system WebView | Testing |
| **Audio** | Web Audio; unlocked upon first user interaction | Identical to Web | Testing |
| **Save & Progression** | IndexedDB | Identical to Web, utilizing IndexedDB | Completed |
| **External Package Sources** | HTML file picker (directory or ZIP); drag-and-drop; enumerates OPFS artifacts | Scans application data directory `packs/`; native desktop file picker; drag-and-drop | Completed |
| **Translation Emission** | Writes to OPFS when OPFS and Web Locks are available; writes completion marker last | Staged to `packs-staging/`, atomically renamed to `packs/` | Completed |
| **Interface Language** | Host reports browser locale via `platform:host`; falls back to `und` | Identical interface, reported by WebView host | Completed |
| **Font Installation** | Provided when host supports font installation; omitted otherwise | Identical interface, provided by WebView host | Completed |
| **Package Code Execution** | Dynamic `import()` via `blob:` URLs | Single-use custom protocol module URLs, revoked upon retrieval | Completed |
| **Trust Store** | Isolated-origin IndexedDB hosted on trust page origin | JSON file in application data storage, managed by Rust | Completed |
| **File Ownership** | Uninferred; provides modification timestamps only | Windows reports SID and account; Unix reports UID and username | Testing |
| **Native IPC Routes** | None | Static whitelist; verifies origins and per-origin tokens | Completed |

"Testing" indicates functionality is implemented, but Phase 2 content re-runs or target platform validations remain pending; web pass records do not substitute for host verification.

## Capabilities and Degradation

Currently, both runtimes declare identical capability sets:

| Capability | Sensitivity | Available | Description |
| --- | --- | --- | --- |
| `caps:raw-bytes` | T3 | Yes | Raw byte streams, reserved for isolated translators |
| `caps:fs-read` | T2 | Yes | Framework proxy reads of user-selected local input |
| `caps:net-fetch` | T2 | No | Network fetching scheduled for subsequent phases |

`platform:host.info()` returns an isolated snapshot:

```ts
{
  backend: string,
  tier: 'web' | 'tauri-desktop' | 'tauri-mobile',
  capabilities: Array<{ name, sensitivity, available }>
}
```

- Mutating the returned array or capability objects does not affect the host's underlying table.
- **Unavailable capabilities represent reported facts**, not an indicator that the host provides fallbacks; callers must degrade or disable features explicitly.
- `select(name)` picks a registered host backend, reserved exclusively for the framework control plane; extensions cannot choose on behalf of users. Unknown names throw `SlotError`, preserving active selections.
- Host backend resolution order: explicit selection → earliest registered entry matching host tier → default entry. Users can pick and persist a backend in the "Host & Platform" section of Standalone Settings (stored as a local shell preference, excluded from saves); scenario-level backend declarations remain disallowed by design, while UI screen defaults are detailed below.
- Currently neither runtime **hands capability handles to units**: `createCap` throws explicit errors; capabilities serve as authorization records, and the framework proxies reads on behalf of isolated units.
- `host:backend@1` is `single`, defaults to `builtin`, falling back to default on unload; Platform itself does not branch on Tauri, OS, or browser types.

Switching hosts broadcasts `platform:on-capability-change`. Active units retain original capability objects without migration or recreation; subsequent loads bind to the new active backend. Inability to acquire an active backend rejects loading with `GUARD_INDETERMINATE`.

## Responsive UI Architecture

**Desktop and mobile runtimes are supported simultaneously with no primary/secondary bias.** The baseline design is landscape: visual novel content naturally fits landscape canvases, and modern mobile browsers support fullscreen landscape orientation.

| Scenario | Behavior |
| --- | --- |
| Desktop Landscape | Full playback viewport, header, sidebar, and progress tracker |
| Compact Landscape (Phone horizontal) | Compresses header, sidebar, and progress bar, preserving playback stage |
| Portrait or Narrow Viewports | Width < 600px wraps header items; settings drawer rises from bottom; translations stack vertically |
| Landscape Settings Drawer | Slides out from right edge without pausing storyline playback |

Implementation lives in `src/shell/shell.css`, `src/shell/playback.css`, and `src/shell/translate.css`, utilizing orientation and height media queries without evaluating host platform flags.

The shell integrates `ui:screen@1` (multi, dispatched by screen ID), `ui:navigator`, and `ui:skins`, with `core:home` as navigation base, and settings and narrative using `core:settings` and `core:story`. Screen resolution follows user selection → data pack `ui:screen-defaults` declaration → built-in implementation; user selections persist across unmounts, falling back temporarily if the chosen implementation is absent. See [Platform Plugin Reference](/en/plugins/platform).

Standalone settings provide six core sections—Audio Channels, Text & Reading, Display & Skins, Story Keyboard (with `input:scheme@1`), Storage & Cleanup (orphan GC, auto-save toggle, cloud sync & bundle import/export), and Host & Platform (`host:backend@1`)—and unlock Download Routes and Account automatically when `Online` is active (showing "Currently unavailable" otherwise). Locale, screen implementation, theme, scaling, skin, input scheme, and host backend selections persist in local shell settings. Entering settings hides sidebars and docks while preserving top and bottom bars.

Android physical Back button events translate to Escape key events in the host layer, mapping to web routing: modals close first, hidden narrative dialogue un-hides next, active scenes open menus, non-narrative screens pop the stack, and stack base absorbs quietly. When the trust page is active, Back events route exclusively to that page, rejecting adjudication or dismissing the window without shell reaction. Emulator test runs cover 11 standard Back key scenarios and 12 trust page/orientation scenarios; see [Current Status & Tests](/en/phases/status).

Android handles font size, display density, and other common configuration changes in place. Each new WebView gets its own native bridge and Back handler. Returning to a task whose background Activity was released opens the shell, where the player can load an existing save.

The skin engine implements design tokens, 9-slice scaling, and control properties, supporting light and dark modes, with control-level `ui:skins` coverage across playback, save/load, standalone settings, navigation, and online modals; coordinates use CSS pixels directly, with overall shell scaling applied separately. Built-in default skins register via data packs and deliver via asset packs, applied automatically on first launch; explicitly choosing "Built-in styles (No skin)" retains that preference. Phase 3 UI foundations are **Completed**; Phase 4 control-level skinning, input schemes, gamepad polling, and six multi-touch gestures are software-landed (physical gamepad feel and touchscreen hardware gestures remain pending final hardware checks).

## Security-Critical UI Immune to Asset Packs

| Constraint | Implementation |
| --- | --- |
| Security UI uses embedded fonts and styles only | Trust pages, admission dialogues, and signature alerts bypass the asset pipeline entirely |
| Reserved Namespace | Files under `assets/sui/` are prohibited; units containing such files fail load evaluation with `GUARD_SECURE_UI_OVERRIDE` |
| Permitted Skin Scope | Shell chrome, built-in dialogues, options, history, settings; trust pages, adjudication modals, and stage compositors are strictly excluded |
| Control Property Limits | Adjusts whitelisted position, size, styling, and z-index; list items reject arbitrary positioning; out-of-bounds positions clamp to container bounds; scripts prohibited |
| Minimum Hit Target | Visual dimensions retain selected sizes, augmented by transparent hit-testing margins ensuring at least 44×44 CSS pixels; control opacity must be ≥ 0.6 |

Skin JSON files are declarative configs interpreted by the framework, with asset packs supplying assets; all properties undergo validation before application. Skinning never permits replacing security UI or executing code. See [Asset Pipeline](/en/architecture/asset) and [Trust & Signatures](/en/concepts/trust).

## External Package Sources and Trust Store Placement

| Dimension | Web | Tauri | Critical Constraint |
| --- | --- | --- | --- |
| External Package Selection | User-gesture triggered file picker: directory or ZIP; drag-and-drop; lists OPFS artifacts | Scans `packs/` directory; native file picker; drag-and-drop | Web pickers must open synchronously inside user click events; paths derive from picker; checks OPFS and Web Locks |
| Package Reading | User-authorized directory or ZIP, read file-by-file | Native handle reads; verifies paths stay within registered pack root; chunks large files up to 64 MiB | Prohibits reopening by path after checks to prevent symlink substitution; file size mutations during read abort immediately |
| Translation Artifacts | Emits to OPFS + Web Locks; completion marker written last | Staged to `packs-staging/` → atomically renamed to `packs/`; files created beneath validated staging handle | Web completion marker ≤4 KiB, list ≤10,000; Tauri staging ≤16 items, 4 GiB total, 1h idle cleanup; handles expire after 24h idle; artifacts never auto-load |
| Trust Page | Independent origin; web release builds inject configured shell/trust origins with loopback guards, while version-scoped Service Worker isolation for custom-headerless static hosts has passed 3-engine inert-fixture feasibility checks | Independent custom protocol origin | Shell and extension code run on separate origins, incapable of accessing trust store |
| Trust Store | IndexedDB on isolated trust origin | Rust-managed JSON file in application data storage | Accessible only by routes on trust page origin; unexposed via Cordis |
| Native Routes | None | Static whitelist in `src-tauri/src/routes.rs` | Every route restricts callers (shell vs. trust origin) and channels; verifies origins and tokens separately |

Supplementary rules:

- The trust store is unmanaged by effects, excluded from hot reload, and permanently immune to GC; extensions cannot read or write it.
- Tauri startup handshake verifies build ID and manifest hashes; mismatches shut down native routes immediately without partial startup.
- Debug routes register only in debug builds; release builds register no debug handlers or ports.
- Android JSON bridge requests verify limits against UTF-8 byte lengths of `args`; raw binary requests check encoded length, then verify decoded length. Only module staging permits 256 MiB, other endpoints enforce 1 MiB limits; JSON routes cannot borrow large ceilings.
- Tauri request pool caps queued and active requests at 1 GiB cumulative; Android bridge meters in-flight string message lengths against this quota. Overflows reject that specific request; Android WebView dismissal cancels queued tasks.
- Startup shares a 60-second timeout from reading RPM to built-in pack readiness; timeouts fail with `GUARD_INDETERMINATE`, tearing down allocated resources in reverse order.
- File ownership is provided only on Tauri: Windows reports SID and username, Unix reports UID and username; web runtimes provide modification timestamps only.

### Production Web Builds

Web production builds must supply shell and trust origins explicitly:

```bash
pnpm run build:web -- --shell-origin=https://game.example --trust-origin=https://trust.example
```

Both values must be distinct, pathless HTTPS origins that reject loopback or local development hosts (`localhost`, `*.localhost`, `127.*`, `::1`, `0.0.0.0`, `::`, and IPv4-mapped loopback addresses); missing, malformed, or identical origins fail the build. They can also be passed via `ADV_WEB_SHELL_ORIGIN` and `ADV_WEB_TRUST_ORIGIN`. Outputs use relative deployment base paths, emitting `web-shell.csp` and `web-trust.csp` for web server header deployment. `build:release` targets Tauri; attempting to deploy it as a web build fails at boot.

## Code Locations

| Path | Responsibility |
| --- | --- |
| `src/boot/main.ts` | The sole location checking runtime environments; selects host, trust channel, and package picker |
| `src/host/web/backend.ts` | Web host: capability table, artifact emission, `blob:` module execution |
| `src/host/web/pack-picker.ts` | Web package picker: directory, ZIP, OPFS artifact listing |
| `src/host/web/trust-store.ts` | Isolated-origin storage for web trust page |
| `src/host/tauri/backend.ts` | Tauri host: capability table, artifact emission, custom protocol module execution |
| `src/host/tauri/pack-source.ts` | Tauri package enumeration, streaming, and native file pickers |
| `src/host/tauri/trust-store.ts` | Tauri trust store bindings |
| `src-tauri/src/routes.rs` | Static whitelist for native routes and origin verification |
| `src-tauri/src/fsguard.rs` | Handle-based path verification preventing time-of-check to time-of-use (TOCTOU) link attacks |
| `src/core/platform/` | Contracts, host services, UI screens, and skin validation; environment agnostic |

## Current Status

| Component | Status | Description |
| --- | --- | --- |
| Web & Tauri host skeleton | Completed | Delivered in Phase 0; shared contract test suite |
| External package loading & emission | Completed | Directory, ZIP, OPFS, and `packs/` paths integrated |
| Trust page & trust store | Completed | Isolated origins, Rust storage, monotonic anti-rollback |
| UI screens & skinning | Completed (Phase 3); control-level coverage Completed (Phase 4) | Navigation stack, Home/Settings/Story screens, screen defaults, and default skin verified across Web and native hosts; control-level skinning covers playback, save/load, settings, and online modals (final hardware verification pending) |
| Story input routing, tiered camera shake, and reduced motion | Completed | Initial Phase 4 scope |
| Application-wide offline mode | Completed | Initial Phase 4 scope; offline cold start, local packs, and save/resume verified on the web and native Linux, Windows 11, Android 14, and macOS 15.8.3 hosts |
| Gamepad, multi-touch gestures & input schemes | Web and native contracts passed | Directional navigation, confirm/cancel, gamepad polling, six multi-touch story gestures, and `input:scheme@1` switching are software-landed; physical controller and mobile touchscreen hardware checks remain pending. |
| Windows WebView2 | Passed | Windows 11 WebView2 157 passes 511 shared contracts with 4 skips, plus 25 host smoke and 10 pack-writer smoke checks; real chapter 409 and sprite switching 86 verified |
| Android | Passed (WebView >= 109) | Android 14 (API 34, WebView `113.0.5672.136`) emulator passes 511 shared contracts with 4 skips, 25/10 smoke checks, and UI render verification; MuMu Android 15 / WebView 110 and Android 13 / WebView 109 verified; Android 11 API 30 verified APK install/startup (stock AOSP WebView 83 predates ES2022); all 4 ABIs pass `cargo check` |
| Linux Native Desktop | WebDriver Automation Passed | `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests pass; via `WebKitWebDriver` + `tauri-driver` (`pnpm run test:tauri:linux*`), authentic Linux WebKitGTK windows pass 503 shared contracts with 12 skips (515 total), 27/27 host smoke checks, and 10/10 pack-writer smoke checks |
| macOS and iOS | macOS native verification in progress | macOS 15.8.3 passed all 6 offline cold-start, normal-hold trust approval, pack-resume, and real-WKWebView cloud-queue checks. Three historical Pixi WebGL cases (quality tiering, stage reconstruction, and battle-stage reduced motion) await a Mac with stable WebGL. iOS device testing is pending. See [platform coverage](/en/phases/status) |

For complete platform coverage matrices, see [Current Status & Tests](/en/phases/status) and [Phase 4–6](/en/phases/phase-4-6).

Related Reading: [Platform Plugin Reference](/en/plugins/platform), [Asset Pipeline](/en/architecture/asset), [Isolated Execution](/en/architecture/isolation), [Translation Layer](/en/concepts/translation), [Loading Pipeline & Guard](/en/architecture/loader-guard).
