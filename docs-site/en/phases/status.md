---
title: Current Status & Tests
description: Phase statuses, test records, evidence locations, uncovered platforms, and criteria for determining "Completed" status.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/status) as the authoritative reference.
:::

# Current Status & Tests

On 2026-11-22 the reduced-motion changes passed the web and native Linux regression suites. The Node and web run passed 1,488 tests and skipped 128. The Linux WebKitGTK window passed 544 and skipped 12. The Windows 11 VM (WebView2 157) and the Android 14 x86_64 emulator (WebView 113) each passed 17 stage tests, including all six new reduced-motion cases. Browser media emulation also switched the preference during a single shake. The camera returned to its base position, resumed shaking, and then accepted an interruption.

The native WKWebView on the Intel macOS 15.8.3 VM ran all six reduced-motion cases. Five passed and one failed. The passing cases covered preference lookup and fallback, read-only extension access, switching during a Canvas story shake, and equivalent story, battle, and save outcomes. The Pixi battle-stage case lost its WebGL context during renderer initialization, before the visual assertions ran. The VM reported zero Metal devices. This case and the two earlier full-suite failures (Pixi quality tiering and stage reconstruction) await a rerun on a Mac with stable WebGL.

On 2026-11-22, the debug app built from `2ddec349` opened on an Intel macOS 15.8.3 VM. The native bridge confirmed startup and the return to the home screen. Across 76 contract files its WKWebView passed 534 tests, failed 10, and skipped 4. Eight web pack-writing tests encountered a missing `FileSystemFileHandle.createWritable` method. Two Pixi tests lost the WebGL context during initialization. The VM reported zero Metal devices. The separate tiering suite passed 10 of 11 tests, with the same Pixi camera-shake failure. The native Tauri file API wrote, listed, and read back six matching bytes.

After the web pack-writing capability fix, each host ran the same 19 tests.

| Environment | Passed | Skipped | Write coverage |
| --- | ---: | ---: | --- |
| Native Linux window (WebKitGTK) | 11 | 8 | The session lacked writable origin-private storage. The eight tests that write files were skipped. All ten separate native file checks passed, including a byte-for-byte disk readback |
| Windows 11 VM (WebView2 157) | 19 | 0 | The native window wrote, committed, and read back packs in origin-private storage |
| Android 14 x86_64 emulator (WebView 113) | 19 | 0 | The app completed the same write, commit, and readback checks |
| macOS 15.8.3 VM (WKWebView) | 11 | 8 | File handles lacked the write method. The eight tests that write files were skipped |
| Desktop browser with writable origin-private storage | 19 | 0 | All web pack-writing cases passed |

The full macOS rerun passed 536, failed 2, and skipped 12. Pixi camera shake and stage reconstruction await a rerun on a Mac with stable WebGL support.

On 2026-11-22, all 11 camera-shake tiering tests passed on each of four hosts: web, native Linux, a Windows 11 VM (WebView2 157), and an Android 14 x86_64 emulator (WebView 113).

2026-11-18 (Phase 4 Round 2): Save cloud host contracts and cloud orphan deletion propagation have landed—adding the `save:cloud` service (`status`/`conflicts`/`queue`/`pendingTombstones` `public`, `syncNow`/`exportBundle`/`importBundle` `ask-on-use`, `resolveConflict` `trusted`), `save:on-sync` and `save:on-conflict` notifications, and the `save:cloud@1` single implementation slot (`onUnload: 'vacant'`); bumping IndexedDB to `DB_VERSION = 4` (`'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'`); implementing conflict detection using the base revision and content digests, with choices to keep the local save, use the remote save, or keep both, JCS + SHA-256 verified cross-host `SaveBundle` (`format: 1`, `bundle: 'weftale-save-bundle'`) interchange, and cloud orphan deletion propagation boundaries (`public` blocks remain device-local and emit zero tombstones; `closed` tombstones obey `claimed-wins` when loaded or enter `pending-confirm` with `defaultChecked: false` when unloaded; remote slot pulls preserve flags covered by a locally claimed or pending tombstone); ordering `shell.settle()` on `boot:settled` per BS2 (`cloud.syncNow()` then `gc.scan()`) and adding in-app conflict resolution, bundle interchange, and remote tombstone dismissal controls (`src/shell/cloud-modal.ts`), while **Phase 4 remains marked "In Progress"**.

2026-11-17 (Phase 4 Round 1): Full Save orphan GC has landed—upgrading `Provenance` to `schema: 2` (`unitName` from reviewed manifests and neutral `summary`, forward-migrating `schema: 1`), bumping IndexedDB to `DB_VERSION = 3` (`'gcConfig'` and `'publicBlocks'` stores), emitting non-blocking `boot:settled` + `shell.settle()` after first-frame render in `src/boot/main.ts`, adding the shared in-app GC confirmation modal (`src/shell/gc-modal.ts`) and `core:settings` Storage & Cleanup tab (`30`d dormancy / `64 MiB` quota / `7`d cooldown configurable across `0`/`7`/`30` days, warning that orphan data accumulates indefinitely when disabled), keeping `public` default-cleanable and `closed` save-slot blocks never auto-cleaned yet opt-in strippable with explicit secondary confirmation, and emitting `save:on-gc-completed`; alongside Linux WebKitGTK W3C WebDriver automation (`test/host/linux-webdriver.mjs`), custom-protocol `hasTauri()` detection for `trust://localhost` iframes, and full Android 14 (API 34, WebView `113.0.5672.136`) emulator contracts plus visual verification, **Phase 4 is now marked "In Progress"**.

2026-11-17 (Phase 3 Closure): Guard now combines a load-time pure-function policy tree / composable rule pipeline with a runtime Cordis AOP proxy (including `ask-on-use` async-method hybrid escalation and incremental action consent memory). On the 2026-11-17 committed baseline, full regression (1411 passed, 101 skipped), Windows 11 WebView2 157 native shared contracts (504 passed, 4 skipped) plus host/write smoke tests (25/10 passed), Linux native `src-tauri` unit tests (49 passed) and binary build, Android 4-ABI compile checks and debug APK build, and all Phase 3 deliverables and shared exit criteria were verified; **Phase 3 is now marked "Completed"**.

2026-11-10: The damage implementation slot now has a built-in default and unload fallback inside the existing formula mechanism. Execution and AI/AUTO previews share the selected implementation; successful submissions retain formula provenance and results. Web and native contracts passed. See the [Battle reference](/en/plugins/battle).

2026-11-10: Active skills can bind Growth levels to explicit cooldown/effect tables, resolved once at battle setup. Growth save metadata now writes schema 2, reads legacy saves and protects skill dependencies. Missing definitions block affected skills and battle setup. Shared contracts and actual process-restart checks passed on both hosts. See [Growth](/en/plugins/growth) and [Battle](/en/plugins/battle).

This page answers three questions: what is the current project state, what evidence substantiates it, and what target environments remain unverified. Status is never a subjective percentage, but an objective outcome verified jointly by **automated contract tests and explicit exit criteria**.

Guard fine-grained policy interfaces, Phase 3 gameplay/UI/save handoffs, and Phase 4 Rounds 1 & 2 (full Save orphan GC, cloud save host contracts / offline sync queue / 3-way conflict resolution / cross-host `SaveBundle` interchange / cloud orphan deletion propagation, Linux W3C WebDriver automation, and Android 14 native verification) have been checked against the 2026-11-18 state. Each test log entry explicitly documents code scope and physical execution environments; historical dates cannot cover subsequent code changes. Legacy full-site content baselines are outside the active commit history and are not advanced in this pass; for maintenance policies, see [About This Site](/en/project/about).

## Definition of "Completed"

For a phase to be marked as "Completed", it must simultaneously satisfy all of the following:

1. All deliverables registered under the phase have been implemented;
2. Phase-specific exit criteria have been verified item by item;
3. **Automated contract test suites pass across both Web and host runtimes**;
4. Common exit criteria (contract registration, four-tier classification, guard verification, dual-host passes) are satisfied.

Passing tests exclusively under Node, manual in-browser validation alone, or passing on a single host platform does not constitute "Completed". Increasing test counts alone does not alter status.

## Status Snapshot

| Phase | Status | Determining Evidence | Details |
| :--- | :---: | :--- | :--- |
| Phase 0 Kernel & Contracts | Completed | Rejection matrix and loading closed loop passed on both platforms; Rust and host smoke tests passed | [Phase 0](/en/phases/phase-0) |
| Phase 1 Translation & Script Play | Completed | Contract tests for Script IR, isolated translation, VM, branching, and save states passed across both platforms | [Phase 1](/en/phases/phase-1) |
| Phase 2 Staging & Audio | Completed | Authentic chapter workflows, trust page, and native file outputs passed 409 items each; Android 13 / WebView 109 physical display captures confirm backgrounds and models | [Phase 2](/en/phases/phase-2) |
| Phase 3 Gameplay & Content | Completed | Battle (S5, AUTO, sequences, strategy replacement, reward claiming, damage implementation, and growth stat handoffs), Explore (maps, in-session items, and story navigation), Growth (leveling, awakening, equipment, skill enhancement, and restart missing-definition protection), Collection (compendiums, quests, and purchase transactions), Extra (`gameplay:module@1` controlled lifecycle), and Platform (navigation stack, Home/Settings/Story screens, and default skin) deliverables and shared exits verified; full regression passed 1411 items, Windows WebView2 157 passed 504 shared contracts, and MuMu Android 15 / WebView 110 passed 499 shared contracts | [Phase 3](/en/phases/phase-3) |
| Phase 4 Progression & Platform Adaptation | In Progress | Full Save orphan GC (`boot:settled`, `schema: 2` attribution, `public` block store, in-app modal, Storage & Cleanup settings), cloud save host contracts & sync (`save:cloud` / `save:cloud@1`, IDB `DB_VERSION = 4` offline sync queue, 3-way conflict resolution, cross-host `SaveBundle` interchange, cloud orphan deletion propagation), story input via `input:route`, Linux WebDriver automation, and Android 14 native runs landed; built-in stage shake follows the quality tier and the system’s reduced-motion preference. Gamepad input, offline mode, and iOS device verification remain pending. macOS has outstanding contract failures | [Phase 4–6](/en/phases/phase-4-6) |
| Phase 5 Online & Live Operations | Planned | No implementations for this phase | [Phase 4–6](/en/phases/phase-4-6) |
| Phase 6 Authoring & Studio | Planned | Only Phase 1 `editor:doc` document model exists | [Phase 4–6](/en/phases/phase-4-6) |

## Test Records

The following compiles historical test verification records; identical dates may correspond to different code baselines.

| Date | Environment & Scope | Recorded Outcome | Source |
| :--- | :--- | :--- | :--- |
| 2026-11-22 | Android 14 x86_64 emulator, Activity recreation | Both configuration recreation and release of a background Activity preserved the handshake and single-press Back behavior. Changing the system font weight also recreated the page, after which the original slot loaded and a new slot could be written. | Android instrumentation, lifecycle logs, and WebView interactions |
| 2026-11-22 | Windows 11 native WebView2, unified story input | All five input contracts passed. The shared suite passed 533 tests and skipped four. Keyboard, mouse, and emulated single-touch input reached the expected branch. Closing the top dialog kept the same story line on screen. | Native contracts and built-in story interactions |
| 2026-11-18 | Save cloud host contracts, IndexedDB `DB_VERSION = 4` offline sync queue, 3-way conflict resolution, cross-host `SaveBundle` interchange, and cloud orphan deletion propagation; Node + Playwright Chromium, Windows 11 WebView2 157, Linux WebKitGTK, Android 14 (API 34 x86_64) & `macOS-Sequoia` build verification | `pnpm run typecheck` exited 0; full regression `1444 passed \| 105 skipped` (`test:node` 125 files passed / 5 skipped, `805 passed \| 101 skipped`; `test:web` 94 files passed / 2 skipped, `639 passed \| 4 skipped`); web and trust dual-origin smoke `6/6` (including `bootSettled: true` and fail-closed tampered `SaveBundle` rejection); `build:editor`, `build:debug`, `acgcore` (16 passed), and `src-tauri` (49 passed) Rust unit tests passed; Linux WebKitGTK (`WebKitWebDriver` + `tauri-driver`) shared contracts passed `511 passed / 12 skipped` (523 total), `27/27` host smoke, and `10/10` pack-writer smoke; Windows 11 WebView2 157 and Android 14 (API 34, WebView `113.0.5672.136`) emulator each passed `519 passed \| 4 skipped` (71 files passed / 2 skipped), `25/25` host smoke, and `10/10` pack-writer smoke; Android 4 ABIs (`aarch64` / `armv7` / `i686` / `x86_64`) and `x86_64-apple-darwin` (alongside `macOS-Sequoia` VM) offline `cargo check` passed | `save-cloud.test.ts`, `cloud-modal.test.ts`, `save-indexeddb.test.ts`, and cross-platform native contract reports |
| 2026-11-17 | Full Save orphan GC, `hasTauri()` sub-origin fix, Linux WebKitGTK W3C WebDriver automation, and Android 14 native verification; Node + Edge 157, Windows 11 WebView2 157, Linux WebKitGTK, Android 14 (API 34 x86_64) | `pnpm run typecheck` exited 0; full regression `1427 passed \| 102 skipped` (`test:node` 124 files, 800 passed / 98 skipped; `test:web` headless Edge 157 92 files, 627 passed / 4 skipped); web and trust dual-origin smoke `6/6` (`bootSettled: true`); `build:release`, `scan:release`, `build:editor`, and `build:debug` clean; `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests passed; Linux WebKitGTK (`WebKitWebDriver` + `tauri-driver`) shared contracts passed `503 passed / 12 skipped` (515 total), `27/27` host smoke, and `10/10` pack-writer smoke; Windows 11 WebView2 157 and Android 14 (API 34, WebView `113.0.5672.136`) emulator each passed `511 passed \| 4 skipped` (70 files passed / 2 skipped), `25/10` smoke, plus Android visual verification; Android 4 ABIs and `x86_64-apple-darwin` offline `cargo check` passed | Save GC contracts/IDB/modal suites, `linux-webdriver.mjs`, and native contract reports |
| 2026-11-17 | Guard fine-grained policy tree, AOP runtime proxy, and Phase 3 closure; Linux (Node + system Edge 157, Rust `src-tauri` / `acgcore`), Windows 11 WebView2 157, Android 11 (API 30 x86_64) & macOS Sequoia 15.8.3 build verification | Full regression: 1411 passed, 101 environment-specific skips (`test:node` 794 passed / 97 skipped, `test:web` headless Edge 157 617 passed / 4 skipped); web and trust dual-origin smoke tests passed 6/6; Windows 11 WebView2 157 passed 504 shared contracts with 4 conditional skips (including 5 new runtime proxy & `ask-on-use` escalation contracts), plus 25 host smoke and 10 pack-writer smoke checks; Linux `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests passed alongside native Linux debug binary, `x86_64-pc-windows-gnu`, Android 4 ABIs (`x86_64` / `aarch64` / `armv7` / `i686`), and `x86_64-apple-darwin` compile checks; Android 11 (API 30) emulator installed the debug APK and verified native startup and `http://tauri.localhost/` responses (stock AOSP WebView 83 predates ES2022 syntax; Android shared contracts remain covered by the 2026-11-10 MuMu Android 15 / WebView 110 499-item run and Android 13 / WebView 109 records). Release build and `scan:release` clean. | Guard contracts, native contract reports, and guide change log |
| 2026-11-10 | Damage selection, formula composition, previews and result records | Full regression: 1392 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 499 shared contracts with 4 conditional skips, including all 9 damage-implementation contracts. Type checking, frontend and both native builds passed. Screen checks ran in system Edge; Android validation used an emulator. | Battle damage contracts and native reports |
| 2026-11-10 | Active-skill level handoff, schema 2 dependencies and actual process restarts | Full regression: 1365 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 490 shared contracts with 4 conditional skips. Each host passed three actual process-restart stages with both awakening and skill cases: 6 checks per host, no skips. Type checking, frontend and both native builds passed. | Battle/Growth/Save contracts and native reports |
| 2026-11-10 | Awakening dependency persistence and restart protection; Node/system Edge, Windows and Android | Full regression: 1337 passed, 94 skipped. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 478 shared contracts with 3 skips. Each host also passed three stages across actual process restarts: save, load/resave with the definition pack missing, and restart again before restoring the pack. Type checking and frontend/native builds passed. | Growth/Save interfaces and native reports |
| 2026-11-10 (before restart protection) | Growth awakening, equipment and skill enhancement; Node/system Edge, Windows WebView2 158 and MuMu Android 15/WebView 110 | Full regression: 1322 passed, 87 skipped; each native host: 468 passed, 2 skipped, including 13 added contracts. Type check and frontend/native builds passed. Keyboard checks ran in Edge; restart protection awaits design review | Root README, Growth interface and native reports |
| 2026-11-07 | Growth / Battle explicit stat interlock; attributes, optional levels, formulas, layer revocations, sequences, and Save; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1296 passed, 84 skipped (temporary custom port for browser tests); physical hosts pass 455 items each, 2 skipped, covering all 7 interlock contracts and Save restart; type check, frontend debug build, and native dual builds passed | Root README, Battle/Growth interface docs, current codebase, native contract reports |
| 2026-11-07 | Battle reward tables, resolution mechanisms, idempotent claiming, settlement screen, sequences, and Save roundtrip; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1277 passed, 83 skipped (temporary custom port for browser tests); physical hosts pass 448 items each, 2 skipped, covering all 5 reward contracts and authentic Save roundtrips; type check, frontend debug build, and native dual builds passed | Root README, Battle interface docs, current codebase, native contract reports |
| 2026-11-07 | Collection compendiums, quests, shops, purchase transactions, and Save roundtrip; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1266 passed, 82 skipped (temporary custom port for browser tests); physical hosts pass 443 items each, 2 skipped, Collection and Save roundtrips passed; type check, frontend debug build, and native dual builds passed | Root README, Collection interface docs, current codebase, contract reports |
| 2026-11-06 | Growth leveling, enhancement, formulas and consumption mechanisms, explicit flags, progression screen, and Save roundtrip; Battle strategy replacement lifecycle; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1252 passed, 81 skipped (temporary custom port for browser tests); physical hosts pass 438 items each, 2 skipped, Growth and strategy replacement contracts passed; type check, frontend debug build, and native dual builds passed | Root README, Growth interface docs, current codebase, contract reports |
| 2026-11-05 | Explore maps, presentation, in-session items, pathfinding, screen, and story navigation; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1228 passed, 80 skipped; physical hosts pass 432 items each, 2 skipped, Explore dual shared contracts passed; type check, frontend debug build, and native dual builds passed; browser covers physical keyboard and textures | Root README, Explore interface docs, current codebase, contract reports |
| 2026-11-05 | Battle S5 complete scope: C2, attributes/stats, AUTO, in-session sequences; Node, system Edge, Windows WebView2, MuMu Android 15 / WebView 110 | Full regression: 1204 passed, 80 skipped; physical hosts pass 424 items each, 2 skipped, scenario, AUTO, and sequence contracts passed; type check and native dual builds passed | Root README, current codebase, contract reports |
| 2026-11-05 | Extra controlled lifecycle: Node, system Edge, Windows WebView2, standard Android 13 / WebView 109 | Full regression: 1173 passed, 80 skipped; physical hosts pass 420 items each, 2 skipped, all 7 Extra checks passed; type check, frontend and native dual builds passed | Working tree root README and private acceptance reports |
| 2026-11-04 | Phase 2 authentic chapter and native file writing: Windows WebView2 157, MuMu Android 15 / WebView 110 | 409 items passed each; authentic trust page, 2 decision branches, 3 sets of native packages with digests, 5 models, 16 voice lines, and non-zero PCM dispatch passed, zero errors across 3 classes; Android screenshots black frame, not counted as visual pass | Working tree root README and external private acceptance reports |
| 2026-11-04 | Phase 2 visual verification supplement: standard Android 13 x86_64, WebView 109, physical display | Same authentic chapter passed 409 items; physical display captures confirm background and live models. CDP screenshot WebGL omissions not treated as rendering failures | External private acceptance reports |
| 2026-11-04 | Phase 2 sprite implementation switching: system Edge, Windows WebView2 157, MuMu Android 15 / WebView 110 | 86 items passed across all 3 environments; Plugin classification, bidirectional switching on identical sprite ID, real model pixels, and remounting override sources passed, zero errors across 3 classes; hot invalidation does not re-fetch dynamically | Working tree root README and external private acceptance reports |
| 2026-11-04 | Phase 2 built-in asset replacement & current shared contracts: Node, system Edge, Windows WebView2 157, MuMu Android 15 / WebView 110 | Full regression: 1160 passed, 79 skipped; shared contracts across physical hosts pass 413 items each, 2 skipped, covering asset replacement and initial Battle S5 | Working tree root README and guide change logs |
| 2026-10-19 | Trust page back button, restore defaults, and skin fixes: Windows Node + system Edge; type check | 981 passed, 76 skipped; type check passed | Root README in fixed code baseline, historical record |
| 2026-10-19 | Android Emulator: API 33 x86_64, WebView 109, trust page back button and configuration changes | 12 passed; closing trust management page does not dismiss underlying navigation stack; font size and display density changes avoid Activity recreation; native bridge and back key continue operating | Root README in fixed code baseline, historical record |
| 2026-10-19 | Same Android Emulator: host/write smoke tests and shared contracts | Smoke tests 25/10 passed; shared contracts 395 passed, 2 conditionally skipped | Root README in fixed code baseline, historical record |
| 2026-10-19 | System Edge: default skin and shell smoke tests | Navigation, settings, 12 built-in screen skins, dialogs under light/dark themes, saves, and history panels verified | Root README in fixed code baseline, historical record |
| 2026-10-19 | Battle 3 mechanism slot payloads and validations: `pnpm test` | 966 passed, 76 skipped; 8 new payload validation cases added, no native WebView re-run recorded | Mechanism slot payload commit message |
| 2026-10-19 | Battle runtime payload and state machine: `pnpm test` | 958 passed, 76 skipped; 11 new tests covering seeds, encapsulation, rollback, terminal state, single settlement, isolation, and replay | Root README, runtime payload commit message |
| 2026-10-19 | Built-in default skin: system Edge and Android emulator | Applied on first run; refresh preserves choice after disabling; selecting default restores skin; displays default skin and 2 chapters | Root README |
| 2026-10-18 | Shared random algorithm: Windows Node + system Edge; type check | 948 passed, 76 skipped; type check passed | Root README |
| 2026-10-18 | Navigation, standalone settings, and skins: Windows Node + system Edge | 936 passed, 76 skipped; Edge smoke covers navigation, settings, and 12 built-in screen skin names | Root README |
| 2026-10-18 | Windows Rust host / acgcore | Host regression 46 passed; acgcore historical record 16 passed | Root README (executed in separate test passes) |
| 2026-10-18 | Windows WebView2 156: shared contracts; debug host and write smoke tests | Contracts 393 passed, 2 conditionally skipped; smoke tests 25 and 10 passed respectively | Root README, remote debugging commit message |
| 2026-10-18 | Android: Kotlin in-flight quota and destruction handling | `:app:compileArm64DebugKotlin` compiled successfully | Root README |
| 2026-10-18 | Android Emulator: API 33 x86_64, WebView 109; source bridge payload length bounding | Host/write smoke tests 25/10 passed; shared contracts 387 passed, 2 conditionally skipped | Root README |
| 2026-10-18 | Android 13, WebView 128, Intel platform: x86_64 native | Host/write smoke tests 25/10 passed; shared contracts 393 passed, 2 conditionally skipped | Root README |
| 2026-10-18 | Same Android environment: forced armeabi-v7a 32-bit translation | Boot ready; host/write smoke tests 25/10 passed; this is not evidence of physical ARM native execution | Root README |
| 2026-10-18 | Android 32-bit compilation: `armv7-linux-androideabi`, `i686-linux-android` | Both targets pass offline `cargo check`; i686 unverified on physical hardware | Root README |
| 2026-10-18 | Android Emulator: API 33 x86_64, WebView 109, physical back button | 11 passed: home absorbs, settings pops stack, story menu routes, hidden dialog restores first, modal closes first; zero unwanted app exits | Root README |
| 2026-10-18 | Linux (WSL): `fsguard` unix file paths only | Standalone compilation passes 5 tests; entire Tauri host not covered | Root README |
| 2026-10-18 | Previous doc baseline: Windows Node + Edge / doc site checks | 881 passed, 74 skipped; type checking, docs build, content, and link audits passed | Previous site status page |
| 2026-10-17 | Linux (WSL): Node, WebKit, Firefox | 414, 391 (6 skipped), 395 passed; pre-fix baseline, not valid for current conclusions | Root README |
| 2026-10-16 | Phase 1: Windows WebView2 / Android WebView 109 | Shared contracts pass 300 / 144 items respectively | Root README |

The Edge, WebView, and native entries above stem from framework regressions. Browser testing and compatibility validation utilize Playwright alongside existing regression scripts; connection setup, execution, and outcomes are tracked independently.

## Testing Hierarchy

| Tier | Directory | Covered Content | Constitutes Dual-Host Evidence |
| :--- | :--- | :--- | :---: |
| Unit Tests | `test/unit/` | Pure functions, parsing, boundary conditions | No |
| Contract Tests (Node) | `test/contract/` (node project) | Contract paths without browser dependencies | No; regression supplement |
| Contract Tests (Web) | `test/contract/` (web project) | Identical contract execution in browser runtime | Yes (Web side) |
| UI Tests | `test/ui/` | Shell and rendering interactions; runs strictly in browser | No |
| Rust Native Tests | `src-tauri/`, `acgcore/` | Host routing, file guards, decoding, and font subsetting | No |
| Host Shared Contracts | `pnpm run test:tauri`, `test/host/` | Shared contract suite executing in authentic WebView | Yes (Host side) |
| Host Smoke Tests | `test/host/` | Loading, playback, writing, and trust flows in live Tauri | Verifies covered flows only |
| Artifact Scans | Build pipeline | Scans release artifacts for dev mount symbols and debug leaks | No |

"Dual-platform contract tests" refers strictly to shared contracts executed across Web and live Tauri desktop/mobile hosts. Node test suites, Rust unit tests, host smoke tests, and build artifact scans supply distinct evidence dimensions; they cannot substitute for one another or elevate a phase to "Completed" on their own.

## Evidence per Phase

| Phase | Primary Test Files | Scope & Notes |
| :--- | :--- | :--- |
| Phase 0 | `kernel.test.ts`, `guard.test.ts`, `manifest.test.ts`, `signing-list.test.ts`, `host-switch.test.ts`, `dropped-input.test.ts`, `listing-limit.test.ts`, `boot-deadline.test.ts`, `web-origins.test.ts`, `registry-incremental.test.ts` | Loading, rejection, signatures, host switching, boot deadlines, web origins, and input boundaries |
| Phase 1 | `ir.test.ts`, `isolated-codec.test.ts`, `translate.test.ts`, `asset.test.ts`, `scriptplay.test.ts`, `chapters.test.ts`, `i18n.test.ts`, `notify.test.ts`, `save.test.ts`, `author.test.ts` | IR schema, isolated translation, playback, chapters, i18n, notifications, and saves |
| Phase 2 | `asset-media.test.ts`, `isolated-media.test.ts`, `stage.test.ts`, `stage-director.test.ts`, `audio.test.ts`, `text.test.ts`, `text-fonts.test.ts`, `graphemes.test.ts`, `autoplay.test.ts`, `presentation.test.ts` | Presentation layer, audio mixing, media aborts, text segmentation/fonts, staging mutation |
| Phase 3 | `battle.test.ts`, `battle-runtime.test.ts`, `battle-mechanisms.test.ts`, `battle-sequence.test.ts`, `battle-policy.test.ts`, `battle-rewards.test.ts`, `battle-reward.test.ts`, `battle-growth.test.ts`, `extra.test.ts`, `explore-data.test.ts`, `explore.test.ts`, `explore-command.test.ts`, `explore-screen.test.ts`, `growth-data.test.ts`, `growth.test.ts`, `growth-screen.test.ts`, `collection.test.ts`, `collection-screen.test.ts`, `random.test.ts`, `platform.test.ts`, `story-screen.test.ts`, `screen-host.test.ts`, `skin-pipeline.test.ts`, `skin-engine.test.ts`, `skin-coverage.test.ts`, `skin-hit-area.test.ts` | Combat payloads & boundaries, scenarios & in-session sequences, rewards & settlement screen, numerical interlocks, strategy replacement lifecycle, Extra lifecycle, Explore data/services/navigation/screens, Growth data/formulas/enhancement/saves/screens, Collection compendiums/quests/purchases/saves/screens, explicit RNG state, navigation & screen implementations, skin application & overrides |
| Phase 4 (In Progress) | `save-gc.test.ts`, `save-indexeddb.test.ts`, `gc-modal.test.ts`, `linux-webdriver.mjs` | Complete orphan GC (`boot:settled`, `schema: 2` forward migration, secondary confirmation & Settings thresholds), Linux WebKitGTK (`503/515` + 27/10 smoke), Android 14 (`511/515` + 25/10 smoke) |
| Phase 5–6 | — | No dedicated tests for these phases |

The existence of test files does not inherently mean complete coverage; actual coverage is determined by test assertions and exit criteria verification logs.

## Platform Coverage Matrix

| Environment | Phase 0 | Phase 1 | Phase 2 | Phase 3 | Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Linux / Windows: Node + System Edge | Passed | Passed | Contracts Passed | Passed | Current full regression `1427 passed \| 102 skipped`, covering all registered Phase 0–3 and Phase 4 orphan GC unit, contract, and UI tests; web & trust smoke pass `6/6` (`bootSettled: true`) |
| Windows WebView2 | Passed | Passed | Shared contracts & real chapter re-run | Passed | Windows 11 WebView2 157 passes `511 passed \| 4 skipped` (70 files passed / 2 skipped), including orphan GC contracts; host/write smoke pass `25/10`; sprite switching 86 passed, real chapter 409 passed |
| Android x86_64 WebView | Passed | Passed | Shared contracts, real chapter & visuals passed | Passed | Android 14 (API 34, WebView `113.0.5672.136`) emulator passes `511 passed \| 4 skipped` (70 files passed / 2 skipped), `25/10` smoke, and visual UI verification; MuMu Android 15 / WebView 110 & standard Android 13 / WebView 109 verified; Android 11 (API 30) AOSP WebView 83 predates ES2022 target |
| Android armeabi-v7a Translation | Smoke | Smoke | Not recorded per-item | Not recorded per-item | Startup and 2 smoke test outcomes only; not physical ARM hardware or full contract evidence |
| Linux: Node / WebKit / Firefox | Historical Pass | Historical Pass | Incompletely recorded | Edge / Chromium Passed | Current Linux Node + system Edge 157 headless full regression `1427 passed \| 102 skipped`; WebKit/Firefox remain historical baselines |
| Linux: Tauri Native | WebDriver Automation Passed | WebDriver Automation Passed | Shared Contracts Passed | Passed | `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests pass; via `WebKitWebDriver` + `tauri-driver` (`pnpm run test:tauri:linux*`), authentic Linux WebKitGTK debug windows pass `503 passed / 12 skipped` (515 total) shared contracts, `27/27` host smoke, and `10/10` pack-writer smoke |
| macOS 15.8.3 (Intel VM) | Debug window and handshake passed | See suite total | See suite total | See suite total | The earlier full suite had two Pixi failures. The reduced-motion run passed five cases and failed one Pixi case. See the runs above for test conditions |
| iOS | Pending | Pending | Pending | Pending | No native device run recorded |

## Uncovered Platforms

The following platform and environment gaps belong to Phase 4 platform adaptation and remain explicitly documented:

- **Physical Android phones**. Activity recreation, system Back, and slot reads and writes have been verified on an x86_64 emulator. Physical-device verification is pending.
- **Android Architecture & Legacy WebView Scope**: All 4 ABIs (`x86_64`, `aarch64`, `armv7`, `i686`) pass offline compile checks; existing `armeabi-v7a` records use binary translation, which cannot be cited as physical ARM hardware validation; stock Android 11 AOSP (`WebView 83`) lacks ES2022 support required by the frontend bundle, requiring a modern ES2022-capable WebView (such as verified WebView 109 / 110 / 128).
- **Linux Native Tauri Host Automation**: `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests pass, and `test/host/linux-webdriver.mjs` (`pnpm run test:tauri:linux` / `test:tauri:linux:smoke` / `test:tauri:linux:pack-writer`) drives real WebKitGTK debug windows via `WebKitWebDriver` + `tauri-driver` for `503 passed / 12 skipped` (515 total) shared contracts, `27/27` host smoke checks, and `10/10` pack-writer smoke checks (fixing `hasTauri()` to detect `__ADV_HOST_INVOKE__` inside custom-protocol `trust://localhost` iframes).
- **macOS and iOS.** The macOS app window has run the full suite. Three Pixi cases await a Mac with stable WebGL for quality tiering, stage reconstruction, and battle-stage reduced motion. iOS device verification remains open.
- **Physical Input Hardware**: Touchscreens, controllers, and multi-touch gestures belong to Phase 4, with zero current verification.
- **Authentic Online Infrastructure**: Accounts, payment processing, and hotfixes belong to Phase 5; future testing must use reproducible mock services rather than hardcoding production configurations into docs.

## Reruns & Status Updates

Phase statuses update strictly when the following conditions are met:

1. Read the previous content baseline before authoring, pin the current code commit, and record strictly changes between the two; uncommitted changes are handled separately;
2. Preserve existing `pnpm test`, type check, Rust, native shared contract, and smoke scripts, executing and recording by change scope;
3. In-browser page tests and compatibility validation utilize Playwright, confirming connections and outcomes separately;
4. Append test dates, code scope, environments, results, and sources to the records, preventing historical outcomes from being masqueraded as fresh re-runs;
5. Verify against phase exit criteria item by item; update status to "Completed" only when dual-host evidence and exit criteria are fully satisfied.

Phase 2 and Phase 3 are both "Completed". Phase 2 passed 409 checks on both native hosts covering complete real chapter functionality, live trust pages, and disk read-backs, with standard Android 13 / WebView 109 display captures confirming backgrounds and live models. In Phase 3, Battle, Explore, Growth, Collection, Extra, and Platform have all completed dual-end and native-host verification. Activity schedules belong to Phase 5, while quest rewards, exchanges, and persistent continuation require separate registration and are not Phase 3 exit requirements. **Phase 4 is now "In Progress"**, with full Save orphan GC, Linux WebKitGTK W3C WebDriver automation, and Android 14 (WebView 113) native suites verified (`1427 passed | 102 skipped` across Node + Web, `511 passed | 4 skipped` on Windows 11 and Android 14, and `503 passed / 12 skipped` on Linux WebKitGTK); built-in stage shake follows the quality tier and the system’s reduced-motion preference. Gamepad input, offline mode, and iOS device verification remain pending. macOS has outstanding contract failures.

## Known Environmental Issues

- Chromium on Linux exhibits instability when loading modules concurrently under WSL mirrored networking; the identical engine passes completely on Windows Edge, categorizing this as an environmental issue rather than a contract failure.
- Environments lacking system Edge can utilize Playwright's bundled Chromium; WSL mirrored networking requires tuning the test host address and removing proxy environment variables prior to running tests.
- Host smoke tests require launching the host in debug mode and connecting to the debug channel; release builds do not register or listen on debug interfaces.
- Windows WebView2 remote debugging flags are set explicitly by the `debug-channel` host, preserving connectivity for regression scripts; release builds never open this debugging channel.
- Android request bridges bound JSON request bodies according to raw byte lengths in `args`; corresponding Kotlin compilation and x86_64 emulator smoke tests are recorded. Compilation success, emulator execution, and physical hardware verification must remain explicitly separated.

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 0](/en/phases/phase-0)
- [Phase 1](/en/phases/phase-1)
- [Phase 2](/en/phases/phase-2)
- [Phase 3](/en/phases/phase-3)
- [Phase 4–6](/en/phases/phase-4-6)
- [Quick Start](/en/guide/)
- [Installation & Build](/en/guide/install)
- [Troubleshooting](/en/guide/troubleshooting)
- [Contributing](/en/project/contributing)
