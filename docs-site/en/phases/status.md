---
title: Current Status & Tests
description: Phase statuses, test records, evidence locations, uncovered platforms, and criteria for determining "Completed" status.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/status) as the authoritative reference.
:::

# Current Status & Tests

2026-11-10: The damage implementation slot now has a built-in default and unload fallback inside the existing formula mechanism. Execution and AI/AUTO previews share the selected implementation; successful submissions retain formula provenance and results. Web and native contracts passed. Phase 3 remains in progress. See the [Battle reference](/en/plugins/battle).

2026-11-10: Active skills can bind Growth levels to explicit cooldown/effect tables, resolved once at battle setup. Growth save metadata now writes schema 2, reads legacy saves and protects skill dependencies. Missing definitions block affected skills and battle setup. Shared contracts and actual process-restart checks passed on both hosts; Phase 3 remains in progress. See [Growth](/en/plugins/growth) and [Battle](/en/plugins/battle).

This page answers three questions: what is the current project state, what evidence substantiates it, and what target environments remain unverified. Status is never a subjective percentage, but an objective outcome verified jointly by **automated contract tests and explicit exit criteria**.

Active-skill level and save dependency interfaces have been checked against implementations committed as of 2026-11-10. Each test log entry explicitly documents code scope and physical execution environments; historical dates cannot cover subsequent code changes. Legacy full-site content baselines are outside the active commit history and are not advanced in this pass; for maintenance policies, see [About This Site](/en/project/about).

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
| Phase 3 Gameplay & Content | In Progress | Battle S5, strategy replacement lifecycle, reward claiming, and current stat interlocks; Explore maps and in-session navigation; Growth leveling/enhancement; Collection compendiums/purchases verified across Web and native hosts; Extra lifecycle completed; awakening, equipment, skill enhancement and dependency protection have separate acceptance evidence; phase-wide acceptance awaits consolidation, activity schedules belong to Phase 5, and persistent continuation is outside this scope | [Phase 3](/en/phases/phase-3) |
| Phase 4 Progression & Platform Adaptation | Planned | No implementations for this phase | [Phase 4–6](/en/phases/phase-4-6) |
| Phase 5 Online & Live Operations | Planned | No implementations for this phase | [Phase 4–6](/en/phases/phase-4-6) |
| Phase 6 Authoring & Studio | Planned | Only Phase 1 `editor:doc` document model exists | [Phase 4–6](/en/phases/phase-4-6) |

## Test Records

The following compiles historical test verification records; identical dates may correspond to different code baselines.

| Date | Environment & Scope | Recorded Outcome | Source |
| :--- | :--- | :--- | :--- |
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
| Phase 4–6 | — | No dedicated tests for these phases |

The existence of test files does not inherently mean complete coverage; actual coverage is determined by test assertions and exit criteria verification logs.

## Platform Coverage Matrix

| Environment | Phase 0 | Phase 1 | Phase 2 | Phase 3 | Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Windows: Node + System Edge | Passed | Passed | Contracts Passed | Partial | Current regression covers Battle, Explore, Growth, Collection current scope; not docs site live test |
| Windows WebView2 | Passed | Passed | Shared contracts & real chapter re-run | Battle S5, strategy replacement, reward claiming, numerical interlocks, Explore, Growth, Collection current scope passed (other mechanics incomplete) | Currently 455 contracts passed, 2 skipped, covering interlocks, rewards, save roundtrips, and strategy replacement; sprite switching 86 passed, real chapter 409 passed, physical presentation verified |
| Android x86_64 WebView | Passed | Passed | Shared contracts, real chapter & visuals passed | Battle S5, strategy replacement, reward claiming, numerical interlocks, Explore, Growth, Collection current scope passed (other mechanics incomplete) | MuMu Android 15 / WebView 110 contracts pass 455 items, 2 skipped; standard Android 13 / WebView 109 re-ran real chapter 409 items with physical screen captures confirming background and models |
| Android armeabi-v7a Translation | Smoke | Smoke | Not recorded per-item | Not recorded per-item | Startup and 2 smoke test outcomes only; not physical ARM hardware or full contract evidence |
| Linux: Node / WebKit / Firefox | Historical Pass | Historical Pass | Incompletely recorded | Not run | Pre-fix baseline, does not cover current implementation |
| Linux: Tauri Native | Uncovered | Uncovered | Uncovered | Uncovered | Requires webkit2gtk development libraries and WebDriver |
| macOS / iOS | Uncovered | Uncovered | Uncovered | Uncovered | Hardware currently unavailable |

## Uncovered Platforms

The following gaps directly prevent marking phases as "Completed" and must be addressed within their respective phases:

- **Android Activity Recreation**: System font size and display density changes avoid Activity recreation via manifest configurations (verified on emulator); other recreation triggers within the same process leave the native bridge, back button, and request pool unrestored, requiring app restart.
- **Android Architecture Scope**: i686 has passed compilation only; existing armeabi-v7a records use binary translation, which cannot be cited as validation on physical ARM hardware.
- **Linux Native Tauri Executable**: Only unix paths in `fsguard` have been compiled and tested standalone; the full Tauri host has not run on Linux.
- **macOS and iOS**: Hardware currently unavailable; zero native verification performed.
- **Physical Input Hardware**: Touchscreens, controllers, and multi-touch gestures belong to Phase 4, with zero current verification.
- **Authentic Online Infrastructure**: Accounts, payment processing, and hotfixes belong to Phase 5; future testing must use reproducible mock services rather than hardcoding production configurations into docs.

## Reruns & Status Updates

Phase statuses update strictly when the following conditions are met:

1. Read the previous content baseline before authoring, pin the current code commit, and record strictly changes between the two; uncommitted changes are handled separately;
2. Preserve existing `pnpm test`, type check, Rust, native shared contract, and smoke scripts, executing and recording by change scope;
3. In-browser page tests and compatibility validation utilize Playwright, confirming connections and outcomes separately;
4. Append test dates, code scope, environments, results, and sources to the records, preventing historical outcomes from being masqueraded as fresh re-runs;
5. Verify against phase exit criteria item by item; update status to "Completed" only when dual-host evidence and exit criteria are fully satisfied.

Phase 2 is "Completed". Both native hosts passed 409 checks covering complete real chapter functionality, live trust pages, and disk read-backs; standard Android 13 / WebView 109 display captures confirmed backgrounds and live models. Sprite switching and asset replacement have been independently verified on both hosts. CDP WebGL omissions are classified as capture limits and no longer block exit criteria. Phase 3 remains "In Progress": combat rewards, gameplay module slots, and third-party plugin fixtures have passed current exits; phase-wide acceptance still needs a mapping of registered deliverables to shared exit criteria. Activity schedules belong to Phase 5; quest rewards, exchanges and persistent continuation require separate registration and are not additional exits for the current scope.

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
