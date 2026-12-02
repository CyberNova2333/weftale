---
title: Phase 2 Staging & Audio
description: Delivery scope, exit criteria, and current test status for Asset complete version, Stage presentation, Audio mixing, history backlog, and text typesetting.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-2) as the authoritative reference.
:::

# Phase 2 Staging & Audio

Phase 2 advances the framework from "readable" to "stageable": the asset pipeline expands from minimal fetching to texture decoding, streaming audio, font subsetting, and cache invalidation management; the stage subsystem handles backgrounds, character sprites, layer composition, visual transitions, and camera movement; the audio subsystem provides multi-channel mixing; and script playback adds history review, visited tracking, autoplay, and fast-forward controls.

**Status: Completed (Exit criteria verified 2026-11-04).**

Bidirectional sprite implementation switching, built-in asset replacement, and mechanism mutation and rollback have all been verified. A full production chapter, authentic trust page workflows, and native disk inspections passed 409 items each across Windows WebView2 and Android; physical display captures under Android 13 / WebView 109 confirm rendered backgrounds and models, closing visual evidence. When Chrome DevTools Protocol (CDP) screenshots omit WebGL canvas layers, physical screen captures serve as authoritative evidence, preventing misreporting of rendering failures.

## Goals & Non-Goals

**Goals**

- Complete Asset delivery formats: `texture`, `stream`, `font`, supporting variants, budgets, cache invalidation, and font subsetting.
- Expose backgrounds, sprites, layer composition, visual effects, transitions, and camera movement as swappable implementation positions.
- Provide 4-channel audio mixing across BGM, SE, Voice, and Ambient channels, with voice-text synchronization.
- Implement reading controls including history backlog, visited status, autoplay, and fast-forward.
- Complete the minimal closed loop for typography, line breaking, and runtime internationalization.
- Validate that a Mod can mutate staging mechanisms via mechanism slots and cleanly revert under audit rollback.

**Non-Goals**

- Do not implement battles, maps, character progression, compendiums, or third-party gameplay modules.
- Do not implement cloud saves, cross-platform synchronization, or full orphan GC.
- Do not implement accounts, hot-reloading, payment, or other online live-service features.
- Do not mandate identical staging parameters to any specific external game engine; parameters are determined jointly by content and implementation slots.

## Covered Large Plugins

| Large Plugin | Phase Responsibility |
| :--- | :--- |
| Asset | Complete asset pipeline: texture decoding, streaming PCM, fonts, variants, budgets, invalidation, subsetting |
| Stage | Backgrounds, sprites, layer compositing, visual effects, transitions, camera |
| Audio | 4-channel mixing, voice volume ducking, playback controls |
| ScriptPlay | History backlog, visited tracking, autoplay, fast-forward, presentation command dispatch |
| Text | Typesetting, line breaking, grapheme clusters, i18n, and font selection |

## Deliverables Checklist

| Deliverable | Large Plugin | Key Interface or Artifact | Status |
| :--- | :--- | :--- | :---: |
| Complete Asset Pipeline | Asset | `asset:variant-producer@1`, `asset:on-invalidate`, budgets, cache, and automatic variant sidecars matching language/performance tier | Completed |
| Sprite Rendering & Facial Variants | Stage | `stage:cast-renderer@1`; static image implemented, Live2D external private plugin | Completed |
| Backgrounds, CG & Compositing | Stage | `stage:compositor@1`, `stage:compose` | Completed |
| Visual Effects, Transitions & Camera | Stage | `stage:resolve-effect`, `stage:camera` | Completed |
| Audio Mixing | Audio | `audio:mixer`, `audio:channel`, `audio:output@1` | Completed |
| History Backlog, Visited, Auto & Skip | ScriptPlay | `history:view@1`, `autoplay:policy@1` | Completed |
| Typesetting, Line Breaking & i18n | Text | `text:shaper@1`, `i18n:runtime`, font subsetting | Completed |
| Presentation Command Dispatch | ScriptPlay | `script:resolve-presentation` | Completed |

## Exit Criteria

- [x] Successfully play through a complete chapter with voiceover, sprite staging, transitions, and multiple languages.
- [x] Static image and Live2D sprite implementations are swappable, and both are classified as Plugins (verified 2026-11-04, scope detailed below).
- [x] All built-in staging assets can be replaced en bloc by an asset pack (verified path by path, detailed below).
- [x] A Mod can mutate staging mechanisms via `script:resolve-presentation`.
- [x] The above mutation produces an audit trail and restores original behavior upon rollback.
- [x] Windows WebView2 and Android shared contracts have passed regression test runs following Phase 2 completion (scope detailed below).
- [x] Windows WebView2 and Android production content exits re-run and map one-to-one with functional exit criteria. 409 items passed on each runtime, with Android 13 / WebView 109 display captures confirming backgrounds and models.

All exit criteria above have been verified item by item; phase status is "Completed". Scope boundaries and capture limits are detailed below.

## Current Status & Evidence

In regression runs on the working tree as of 2026-11-04, shared contracts across Windows WebView2 157 and MuMu Android 15 / WebView 110 passed 413 items each (with 2 conditionally skipped), covering Battle S5 initial integration and built-in asset replacement. Sprite switching executed an additional 86 checks across system Edge and both host platforms. For older logs, see [Current Status & Tests](/en/phases/status); contract compliance does not replace exit verification against real content.

| Evidence Type | Location or Content | Conclusion |
| :--- | :--- | :--- |
| Asset Media Types | `test/contract/asset-media.test.ts`, `asset.test.ts` | Passed |
| Built-in Asset Replacement | `test/contract/asset-replacement.test.ts` | Node, Edge, Windows WebView2 157, and Android 15 passed path-by-path |
| Sprite Implementation Switching | External image, Live2D units, and a real model | Edge, Windows WebView2 157, and Android 15 passed 86 items each; both classified as Plugins, bidirectional switching on identical sprite ID, model pixels verified, zero errors across 3 classes |
| Stage | `test/contract/stage.test.ts`, `renderer-plugin.test.ts` | Passed |
| Audio | `test/contract/audio.test.ts` | Passed |
| Text & Fonts | `test/contract/text.test.ts`, `text-fonts.test.ts` | Passed |
| Reading Controls | `test/contract/autoplay.test.ts`, `playback-renderers.test.ts` | Passed |
| Staging Dispatch & Audit | `test/contract/presentation.test.ts` | Passed |
| Host Smoke Tests | `test/host/playback-smoke.js`, `web-smoke.js` | Executed |
| Test Records | See [Current Status & Tests](/en/phases/status) | Shared contracts, sprite switching, complete chapter, and display evidence verified |

Sprite switching and built-in asset replacement have closed. The complete production chapter passed 409 checks across both hosts, covering 2 decision branches, 6 live trust approvals, and file read-backs of 3 sets of native artifacts. Bilingual evidence draws from two frontend language tables of 451 entries each, without labeling inline literal chapter lines as bilingual. Android 13 / WebView 109 display captures confirm backgrounds and live models. Tooling and raw output files remain external to repository.

## Scope Limits & Capture Boundaries

| Topic | Description |
| :--- | :--- |
| Live2D Hot Invalidation | Invalidation broadcast exists, but current private plugin does not re-fetch model dynamically; remounting utilizes override sources and cannot be logged as zero-downtime hot swap. |
| Screenshot Capture | CDP screenshots can omit WebGL sprite layers and cannot be used to deduce canvas compositing failures; physical display captures confirmed Android visuals. Linux native Tauri and macOS / iOS remain unverified. |
| Performance Baselines | Performance tiers for compositing, shaders, and font subsetting belong to Phase 4; this phase validates functional correctness. |
| Content Scope | Verification utilizes selected production chapters and two UI language tables, and does not imply that all game content, every character model, or auditory acoustics have been exhaustively tested. |

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 1: Translation & Script Play](/en/phases/phase-1)
- [Phase 3: Gameplay & Content](/en/phases/phase-3)
- [Asset Pipeline](/en/architecture/asset)
- [Stage Large Plugin](/en/plugins/stage)
- [Audio Large Plugin](/en/plugins/audio)
- [Text Large Plugin](/en/plugins/text)
- [ScriptPlay Large Plugin](/en/plugins/scriptplay)
- [Asset Large Plugin](/en/plugins/asset)
- [Current Status & Tests](/en/phases/status)
