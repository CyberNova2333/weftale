---
title: "Current Status & Tests"
description: "Player and creator view of implemented capabilities, cross-platform test coverage, and open hardware verification items."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/status) as the authoritative reference.
:::

# Current Status & Tests

This page tracks high-level implementation status strictly against automated checks and contract tests. Status labels are restricted to **Completed / Testing / In Progress / Planned**, where **Completed** requires verified passes across both web and native hosts.

For detailed historical batch logs or deep technical specs, see the [Changelog](/en/project/changelog) and [`weftale-spec`](https://docs.cbnv.me/weftale-spec/).

## Capability Matrix

| Area | Status | Summary for Users & Creators | Cross-Platform Coverage & Caveats |
| :--- | :---: | :--- | :--- |
| **Core Kernel & Trust Admission** | **Completed** | Four-tier pack/extension loading, post-quantum signatures (`ML-DSA-65` default, `SLH-DSA` offline anchor, legacy Ed25519 verify-only), TOFU & isolated trust UI | Verified across Web and Windows / Linux / macOS / Android; `telemetry` stays opt-in/disabled |
| **Story Playback, Stage & Audio** | **Completed** | Dialogue UI, branching choices, backlog, auto/skip, backgrounds/sprites/Live2D/transitions/camera, BGM/SE/voice buses, and i18n text lookup | Passed across Web and native WebViews; heavy Pixi WebGL tests still await a Metal/WebGL-capable Mac rerun |
| **Translation Layer & Auto Variants** | **Completed** | Offline conversion board (directory, ZIP, or in-session temporary memory loading) plus `.variants.json` selection by language and tier | Decoders run isolated inside sandboxed iframe + Worker (`acgcore` WASM); browsers lacking OPFS write support read external packs normally without disk export |
| **Clean-Room Gameplay Subsystems** | **Completed** | Map hotspots, character growth/equipment/skills, gallery/quests/local shop, pluggable mini-game slots, and clean-room Battle engine | Non-clean-room numeric special cases removed; custom game logic & assets belong in external packs/mods |
| **Online Client & LiveOps Base** | **Completed** | Open REST/JSON v1 protocol client for auth, routes, hotfix packs (forbidding core/RPM overrides), mail/events/social, gacha, and host-isolated payments | Ships open client protocols only—requires a compatible backend for online games, and prunes out cleanly for offline titles |
| **Authoring Studio Tooling** | **Completed** | Categorized snapping block & IR editor, live previews, whole-project bundle import/export, media/language/skin pack workspaces, and workshop signing | Built exclusively into editor targets (`dev:editor` / `dist-editor/`), zero editor overhead in player runtime releases |
| **Platform Polish & Advanced Saves** | **In Progress** | Implemented: 10 rotating auto-saves & 6 quick-saves (`F5`/`F9`), New Game+, non-blocking orphan GC (`30 days / 64 MiB`), offline sync queue & 3-way conflict resolution, offline mode, keyboard/gestures & shop root anchor | **Hardware sign-off pending**: physical controller ergonomics, physical Android phone touch checks, stable WebGL Mac rerun, and iOS device checks remain open |

## Recent Verification Snapshots

- **2026-12-15 Clean-Room Battle Consolidation**: Removed optional single-precision special rules while preserving the clean-room default pipeline and extension slot; `pnpm run typecheck` passed, focused Battle suites passed `44/44` across Node and system Edge, and serial full regression (`vitest run --maxWorkers=1 --no-file-parallelism`) passed 303 files with 11 skipped (`2,217 passed | 203 skipped`, 0 failed).
- **2026-12-07–08 Extension-Shop Host Integration & Direct Preview Pipeline**: Verified clean `build:release`, `scan:release`, non-`debug-channel` Rust unit tests (`72 passed | 0 failed`), and cross-host integration across Node + browser, Linux WebKitGTK, Android 14 emulator, Windows 11 WebView2, and macOS 15.8.3 WKWebView.

> Earlier batch logs remain archived chronologically in the [Changelog](/en/project/changelog).
