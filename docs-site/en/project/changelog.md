---
title: "Changelog"
description: "Public project and documentation changelog, in reverse chronological order, listing only verifiable changes and test results."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/changelog) as the authoritative reference.
:::

# Changelog

This page records only publicly verifiable modifications: documentation content, implementation states, merged bug fixes, and completed test results. The project does not currently publish semantic version tags, ordering records by date; internal tracking numbers, commit hashes, or private audit logs are omitted.

## 2026-12-14

### Battle `binary32-basic` Passive-Free Horizontal/Vertical Pierce (`row` / `column`) 0–3 Target Support

- Extended `Battle`'s opt-in single-precision formula (`binary32-basic`) and `Binary32ScalarInput` with horizontal/vertical pierce (`pierce` `direction: 'row' | 'column'`) 0-to-3-target ordinary attacks on passive- and status-free 2-to-14-unit rosters (`passives` and `statuses` empty across all neutral single-cell units): resolves surviving (`hp > 0`) opposing targets on `current.target`'s row or column sorted strictly ascending by cell (`0..8`), rounds `cardBase.pierce[combo]` then `piercePosition[position]` sequentially in binary32 whenever `> 1`, and advances one shared `mulberry32` stream across targets in cell order (low-tail redraws shift subsequent targets' draws). Any roster carrying `passives` or `statuses` stays restricted to single-target `gather` and rejects `pierce`; diagonal `slash` / `backslash` lines, `piercePosition < 1`, and multi-cell units fail pre-roll; empty-target calls validate pierce ruleset tables without drawing.
- Added `battle-binary32-pierce.test.ts` and `battle-binary32-pierce-host.test.ts` covering 0–3 targets, shuffled rosters sorted by cell, skipping KO'd line members, positions `0`–`2` and combos `0`–`3`, low-tail cursor shift, midpoint expectations, real-host mixed decks / AUTO replay / mid-turn KO retargeting / atomic rollback, alongside unit tests in `test/unit/battle-binary32-basic.test.ts`, bilingual docs, and repo-docs updates.
- Verified in an isolated clean worktree: TypeScript checks passed; full regression passed `3,272 passed / 203 skipped` (323 passed / 11 skipped files, 0 failed); focused public checks passed 212 items on Node (82 unit + 130 contract across 9 files) and 130 contract checks on system Edge alongside 10 reference parity checks each; and focused native runs passed 140/140 each on Linux WebKitGTK, Android 14 `-read-only` emulator System WebView 113, Windows 11 WebView2 158, and macOS 15.8.3 `WKWebView` (all 0 skipped, 0 failed).

## 2026-12-07

### Battle `binary32-basic` 11-to-14-Unit Closure (All Legal 2–14 Unit Single-Target Critical & Guard Formations)

- Expanded `Battle`'s opt-in single-precision formula (`binary32-basic`) for opening critical-hit and one-shot critical-guard passives across all remaining legal formations (`5v6`, `4v7`, `3v8`, `2v9`, `5v7`, `4v8`, `3v9`, `5v8`, `4v9`, and `5v9`), closing all 45 legal rosters within the 1–5 ally / 1–9 enemy cap and covering alternating turns, full-roster defenders, full-grid enemy bystander cell swaps, defeated last-member empty-target validation, and pre-roll rejection with atomic rollback for 6-ally and 15-unit encounters. Multi-target hits and multi-cell hits remain outside scope.
- Verified in an isolated clean worktree: `pnpm run typecheck` passed; full Node/browser regression passed `3,095 passed / 201 skipped` (311 passed / 11 skipped files, 0 failed); focused dual-host contracts passed 350 checks each on Node and system Edge (700 combined) alongside 1,194 per-hit reference checks each (2,388 combined); native runs passed 1,660 checks on Linux WebKitGTK and 1,544 checks each on Windows 11 WebView2, Android 14 emulator System WebView, and macOS 15.8.3 WKWebView (all 0 skipped, 0 failed).

## 2026-12-06

### Battle `binary32-basic` 10-Unit Single-Target Critical & Guard Expansion

- Expanded `Battle`'s opt-in single-precision formula (`binary32-basic`) for opening critical-hit and one-shot critical-guard passives to cover all legal 2-to-10-unit formations (adding 10-unit `5v5`, `4v6`, `3v7`, `2v8`, and `1v9` within the 1–5 ally / 1–9 enemy cap), covering alternating turns, full-roster and sole-defender multi-hit guarding, defeated tenth-member empty-target validation, threshold boundaries, reversed rosters, and out-of-bounds atomic rollback. Formations of 11+ units with passives, multi-target hits, and multi-cell hits remain outside scope.
- Verified in an isolated clean worktree: `pnpm run typecheck` passed; full Node/browser regression passed `2,933 passed / 201 skipped` (311 passed / 11 skipped files, 0 failed); focused dual-host contracts passed 269 checks each on Node and system Edge (538 combined) alongside 601 per-hit reference checks each (1,202 combined); native runs passed 986 checks on Linux WebKitGTK and 870 checks each on Windows 11 WebView2, Android 14 emulator System WebView, and macOS 15.8.3 WKWebView (all 0 skipped, 0 failed).

### Battle `binary32-basic` 9-Unit Single-Target Critical & Guard Expansion

- Expanded `Battle`'s opt-in single-precision formula (`binary32-basic`) for opening critical-hit and one-shot critical-guard passives to cover all legal 2-to-9-unit formations (adding 9-unit `5v4`, `4v5`, `3v6`, `2v7`, and `1v8` within the 1–5 ally / 1–9 enemy cap), covering alternating turns, full-roster and sole-defender multi-hit guarding, defeated ninth-member empty-target validation, threshold boundaries, reversed rosters, and out-of-bounds atomic rollback. Formations of 10+ units with passives, multi-target hits, and multi-cell hits remain outside scope.
- Verified in an isolated clean worktree: `pnpm run typecheck` passed; full Node/browser regression passed `2,853 passed / 201 skipped` (311 passed / 11 skipped files, 0 failed); focused dual-host contracts passed 229 checks each on Node and system Edge (458 combined) alongside 563 per-hit reference checks each (1,126 combined); native runs passed 908 checks on Linux WebKitGTK and 792 checks each on Windows 11 WebView2, Android 14 emulator System WebView, and macOS 15.8.3 WKWebView (all 0 skipped, 0 failed).
- Also corrected the `src/core/battle/pack/binary32-basic.ts` path reference in historical rows of the bilingual status pages.

### Battle `binary32-basic` 1v7 & 2v6 Closure, Post-Quantum Offline Test Certificates & Documentation Sync

- Completed all legal 2-to-8-unit formations under `Battle`'s opt-in single-precision formula (`binary32-basic`) for opening critical-hit and one-shot critical-guard passives (adding `1v7` and `2v6` within the 1–5 ally / 1–9 enemy cap), covering alternating turns, sole-defender multi-hit guarding, defeated empty-target validation, and out-of-bounds atomic rollback. Formations of 9+ units with passives, multi-target hits, and multi-cell hits remain outside scope.
- Verified in an isolated clean worktree: `pnpm run typecheck` passed; full Node/browser regression passed `2,771 passed / 201 skipped` (311 passed / 11 skipped files, 0 failed); focused dual-host contracts passed 188 checks each on Node and system Edge alongside 245 per-hit reference checks each; native runs passed 549 checks on Linux WebKitGTK and 433 checks each on Windows 11 WebView2, Android 14 emulator System WebView, and macOS 15.8.3 WKWebView (all 0 skipped, 0 failed).
- Updated guardrail signing workflows for hybrid keys and migrated `test/host/offline-web.mjs` temporary offline servers to `ML-DSA-65` certificates and `TLSv1.3 + X25519MLKEM768`, passing all 6/6 real-browser cold-start offline flows.
- Corrected 8 interactive architectural diagrams alongside their bilingual guide pages and `meta.json`, completed incremental bilingual review across the full documentation site with two-viewport Playwright verification, and advanced the review baseline.

## 2026-12-04

### Post-Quantum Signing-List Root Rotation, Third-Party Notices Across 3 Web Entry Points & 4–8 Unit Battle Progression

- Rotated the official signing-list trust root and migrated signing to post-quantum algorithms (bundling SLH-DSA list v2 while preserving prior-root transition snapshots); workshop and root tooling default to `ML-DSA-65` with offline fallback `SLH-DSA-SHA2-192s` and refuse new Ed25519 signatures (historical Ed25519 read-only verification retained); added runtime dependency `@noble/post-quantum`.
- Added accurate bundled npm third-party copyright and license notices across all three web release entry points (runtime, editor, and isolated trust page) plus exported source bundles, and aligned bilingual CC BY-SA 4.0 documentation licensing notices.
- Incrementally expanded `binary32-basic` single-target critical/guard formations across 4–7 unit splits and 8-unit `4v4`, `3v5`, and `5v3` encounters with dual-host and 4-platform native verification; sequential multi-turn/replayed AUTO contract execution passed full regression at `2,733 passed / 201 skipped`.
- Unified public static-hosting entry templates, chunk cleanup, preparation failure stage reporting, and existing query/registration timeout budgets for dual-origin web previews.

## 2026-12-03

### Controlled-Method Instance Lifecycle, Snapping Block Workspace & Initial `binary32-basic` Damage Path

- Bound controlled service authorizations in `Kernel` to their loading instance and scope (re-checked on entry, after adjudication, and post-audit so uninstall revokes stale access without breaking same-ID successors), and upgraded standard `register`/`hook` calls to check/commit pairing with exact slot-write accounting (`1,960 → 2,386 passed` in Node+browser, `755 → 911 passed` in Linux WebKitGTK, and 6/6 dual-origin offline web acceptance).
- Completed `Author`'s categorized block library, snapping script slot workspace, and live node preview supporting mouse, touch (4/4 passing at 390px browser viewport), keyboard placement, and recursive conditions on the same IR (`2,186 passed / 201 skipped` in Node+browser, `818 / 17` in Linux).
- Landed `Battle`'s opt-in single-precision formula `binary32-basic` covering passive-free rosters (1–5 allies vs. 1–9 enemies), per-hit defeated-target normalization, and 1v1/1v2/2v1 critical hits, one-shot guards, retargeting, low-damage redraws, and damage-cap clamping across dual hosts and all 4 native WebViews.

### Automatic Variants and Current-Session Translation

- Asset accepts optional `.variants.json` sidecars to select candidates by representation, exact language, and existing performance tier. Explicit variants take precedence; rules and missing candidates participate in cache identity and invalidation.
- Translation defaults to an offline directory and also offers current-session output. Memory packs pass ordinary inspection, admission, and trust confirmation individually. Ending a session, changing input, retrying the job, or unloading its codec removes owned packs before releasing sources, while protecting external replacements with the same ID.
- Fixed overlapping progress cards in the translation board. Added coverage for cancellation during preparation, inspection, and trust; frozen parameters; directory accounting; and synchronous notification reentrancy, preserving the existing independent trust-request protocol.
- Type checking passed; the full Node/browser suite reported `1920 passed / 194 skipped`, and real Linux Tauri WebKitGTK reported `736 passed / 17 skipped`. All 20 new contracts across the two features ran and passed. The board passed 16 browser UI tests. Other platforms and physical devices were not reverified in this batch.

## 2026-12-02

### 3-Engine Immutable Version-Scoped Service Worker Feasibility Verification

- Added standalone inert research fixture `test/research/sw-scoped-feasibility/` (`scope_probe.py`, `README.md`) and `.github/workflows/sw-scoped-feasibility.yml` to verify immutable version-scoped Service Worker isolation on static hosts without custom HTTP headers.
- Both pinned local Docker (`mcr.microsoft.com/playwright/python:v1.57.0-noble`) and GitHub Actions (Run 46874465800) passed all 12/12 assertions across `chromium 143.0.7499.4`, `firefox 144.0.2`, and `webkit 26.0`, enforcing `X-Content-Type-Options: nosniff`, `unsafe-eval`-free CSP / `frame-ancestors`, cross-version coexistence, unreachable-origin blocks, and disabled-SW rejection (scope limited to inert loopback fixtures without full app cold start or global revocation).

### Multi-Graph/Chapter Project Studio, Web Release Loopback Guardrails & Deprecated Slot Audit

- Landed `src/core/author/project-pack.ts` (`createProjectWorkspace`, `readProjectBundle`), read-only `editor:doc` project queries (`projectSnapshot`, `listGraphs`, `listChapters`), and workspace panel (`src/shell/editor-project.ts`), supporting multi-graph transition validation, chapter ordering/conditions, merged media/language/skin assets, and optional Ed25519-signed workshop command plugins (rejecting Mods and node-hook units) exported as `units/assets` → `units/plugins/<id>` → `units/data` standard bundles loadable without runtime changes, plus project-wide isomorphic playtest. Phase 6 `Author` (all 4 batches) is now **Completed**, shipping strictly in `dist-editor/` with `dist/` zero-contaminated.
- Added web release loopback/dev host rejections (`localhost`, `*.localhost`, `127.*`, `::1`, `0.0.0.0`), optional `deprecated`/`replacedBy`/`deprecatedSince` slot fields hashed into RPM with N-1 non-blocking `AUDIT_DEPRECATED_SLOT` runtime audit logging, anti-race `adv-trust-loaded` trust-frame handshake retries, and lazy-loaded Pixi chunks removing Vite size/preload warnings.
- Verification: `pnpm run typecheck` passed; `pnpm test` passed 276 files with 11 skipped (`1831 passed | 192 skipped`, 0 failed); Linux WebKitGTK `716 passed / 17 skipped`; Windows 11 passed 5 consecutive cold starts, and Win11/Android 14/macOS 15.8.3 each passed isolated Editor/Game smoke + 5 shared contracts (`31 passed / 1 skipped / 0 failed`).

### Collection Optional Static Quest Rewards & Save Rotating Auto/Quick Save Slots (`DB_VERSION = 5`)

- Added optional `rewards?: { flag, count }[]` static quest reward payout on `claim(id)` in Collection with balance/ownership/conflict pre-checks, tamper detection on re-read, ordered writes committing `state = 'claimed'` last, re-entrancy lock, and `<ul data-skin="collection.quests.rewards">` skin coverage; Node + Web `1810 passed | 191 skipped` (270 files), Linux `711 / 17`, and Win11/Android 14/macOS `22/22` shared native contracts passed.
- Added `src/core/save/slots.ts`, bumped IndexedDB to `DB_VERSION = 5` (`'autoSaveConfig'` store), and landed 10 rotating auto-save slots (`auto-01`–`auto-10`, captured on scene entry and `core:choice` with state-digest deduplication, read-only Auto tab, excluded from cloud sync, allowed as NG+ sources but not targets), 6 quick-save slots (`quick-01`–`quick-06`, `F5`/`F9`/toolbar Quick Save & Quick Load), Settings auto-save toggle, and private `onAutoQuickControl` shell injection; Node + Web `1805 passed | 191 skipped`, Linux `709 / 17`, Win11/Android 14/macOS interactive loops + `41/41` shared contracts passed.

## 2026-12-01

### Gameplay Control-Level Skinning Batches 1+2, `ops:console` & `telemetry:sink`

- Completed control-level `data-skin` coverage across `core:explore`, `core:growth`, and `core:gallery`/`quests`/`shop` (fixing high-specificity/gradient button overrides) and landed `Author`'s Skin Resource Pack Workspace (`src/core/author/skin-pack.ts`) with isolated `<iframe>` live preview and dual-unit `bundle` export/re-import; combined regression passed `1786 passed | 189 skipped` (267 files), Linux `700 / 17`, `skin-pipeline` + `editor-skins` `7/7` on Win11 & Android 14 and `6/1` skipped on macOS.
- Landed `Author` media workspace (multi-image & WAV/OGG/MP3/M4A/FLAC/WebM binding & re-import), editor-only `ops:console` (6 Online-v1 payload validators/templates/exporters, 8 `/v1/ops/*` endpoints, centralized errors, controlled `OpsTransport`), off-by-default/zero-PII/7-day TTL `telemetry:sink` (`telemetry:sink-impl@1`), and language-pack re-import continuation (`1767 passed | 185 skipped`, Linux `695 / 16`, Win11/Android 14 `25/25`, macOS `23/2` skipped).

## 2026-11-26–11-28

### Author Studio Batches 1–2 (Blocks/JSON Editor, Workshop & Asset Workspaces)

- Landed bidirectional blocks/JSON script editor, `editor:doc` draft vs. formal export boundaries, node live preview & full playtest, isolated extension commands/hooks, Ed25519 signed command workshop, datapack export, PNG background workspace, and multi-language workspace, verified across browser and Linux/Win11/Android 14/macOS isolated builds.

## 2026-11-25

### Cross-Repository Stability & Security Hardening

- Landed multi-module security/concurrency fixes covering Kernel permission proxies, `acgcore` font subsetting bounds, Tauri hotfix/loopback safety, web trust CSP/OPFS cleanup, Platform preference serialization & duplicate touch guards, Trust vault queue serialization, Online domain & payment isolation, Save GC/transaction rollbacks, and modal concurrency locks (Node + Edge 247 files passed / 10 skipped, `1679 passed | 146 skipped`).

## 2026-11-24

### Phase 5 Closure (All 4 Batches): `Online` Services, Hotfix Immutability, Live-Ops/Social, Gacha & Host-Isolated Payments

- Completed Batches 1–4 of Phase 5 **Online** (`online@1`): open REST/JSON v1 protocol (36 endpoints / 32 errors), host-isolated credential vaults & 17 `Callers::TrustFrame`-restricted `host.online.*` routes, `account:auth`, `update:hotfix` (manifest + archive large-plugin/RPM immutability guards and remote signing-list sync), `liveops:schedule`/`mail`, `social:friends`/`profile`, `host.online.authed`, `gacha:*`, `payment:*` (Rust loopback / isolated trust-origin HMAC-SHA256 verification without mutating local Save), and Online/Gacha/Store/Settings UI; passed `1569 passed | 142 skipped` in Node+Chromium, `590 / 12` in Linux WebKitGTK, and `24/24` shared native contracts across Win11, Android 14, and macOS 15.8.3.

## 2026-11-22–11-23

### Phase 4 Adaptation & Offline Mode: Multi-Touch Gestures, `input:scheme@1`, `host:backend@1`, Gamepad, Reduced Motion & Performance Tiering

- Landed standard gamepad polling, persistent story key remapping, all six story multi-touch gestures (two-finger tap Back, swipe-up history, swipe-down / three-finger tap toggle hide, swipe-right AUTO, two-finger long-press SKIP), `input:scheme@1` switching, `host:backend@1` local persistence & "Host & Platform" Settings UI, stage performance tiering (40 ms frame-interval median), system reduced-motion shake suppression, and application-wide offline mode across Web and 4 native hosts (including the trust-dialog refresh click fix).

## 2026-11-18

### Save Cloud Host Contracts, Offline Sync Queue, 3-Way Conflict Resolution, Cross-Host Bundles & Cloud Orphan Deletion Propagation

- Landed the `save:cloud` host service contract (`status` / `conflicts` / `queue` / `pendingTombstones`: `read` / `public` / `async`; `syncNow` / `exportBundle` / `importBundle`: `write` / `ask-on-use` / `async`; `resolveConflict`: `admin` / `trusted` / `async`), `save:on-sync` and `save:on-conflict` notifications, and the `save:cloud@1` single implementation slot (`trusted`, `single`, `onUnload: 'vacant'`, no built-in centralized cloud account backend).
- Upgraded IndexedDB to `DB_VERSION = 4` with `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'` stores, tracking save revisions, content digests, and pending operations; implemented conflict detection using the base revision and content digests, with choices to keep the local save, use the remote save, or keep both plus JCS + SHA-256 verified cross-host `SaveBundle` (`format: 1`, `bundle: 'weftale-save-bundle'`) export and import.
- Implemented cloud orphan deletion propagation boundaries: `public` blocks remain strictly device-local reconstructible caches and never emit cloud tombstones; `closed` save-slot flag blocks emit `OrphanPurgeTombstone` only after explicit user opt-in and secondary confirmation; incoming remote `closed` tombstones obey claimed-wins (`claimed-wins`, ignored automatically when the owning unit is loaded locally) or enter `pending-confirm` when unloaded locally, displaying a "Cleaned on cloud" badge and "Dismiss cloud suggestion" button in the GC checklist while keeping `defaultChecked: false`; remote slot pulls preserve flags covered by a locally claimed or pending tombstone.
- Ordered `shell.settle()` on `boot:settled` per BS2 (`cloud.syncNow()` before `gc.scan()`), added the in-app conflict resolution and bundle interchange modal (`src/shell/cloud-modal.ts`), wired cloud controls and `<slot>-sync-N` copy slots into the save modal and Settings Storage & Cleanup tab, and registered 22 new `[data-skin]` entries.
- Verification results: `pnpm run typecheck` exited 0; full regression `1444 passed | 105 skipped` (`test:node` 125 files passed / 5 skipped, `805 passed | 101 skipped`; `test:web` 94 files passed / 2 skipped, `639 passed | 4 skipped`); web and trust dual-origin smoke `6/6` (including `bootSettled: true` and fail-closed tampered `SaveBundle` rejection); `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests; Linux WebKitGTK native shared contracts `511 passed / 12 skipped` (523 total), `27/27` host smoke, and `10/10` pack-writer smoke; Windows 11 (WebView2 157) and Android 14 (API 34, WebView `113.0.5672.136`) emulator each `519 passed | 4 skipped` (71 files passed / 2 skipped) plus `25/25` host smoke and `10/10` pack-writer smoke; Android 4 ABIs and `x86_64-apple-darwin` (alongside `macOS-Sequoia` VM) offline `cargo check` passed.

## 2026-11-17

### Complete Save Orphan GC, Linux WebDriver Automation & Android 14 Native Verification

- Completed the full Save orphan GC pipeline: upgraded `Provenance` to `schema: 2` (`unitName` from reviewed manifests plus neutral `summary`, forward-migrating `schema: 1`), upgraded IndexedDB to `DB_VERSION = 3` (adding `'gcConfig'` and `'publicBlocks'` stores), and implemented `scanGc`, `skipGcBatch`, `purgeOrphans` (GC1–GC6 fail-closed safety, default-cleanable `public` blocks, and never auto-cleaned `closed` save-slot flag blocks of unloaded units that can still be explicitly checked with secondary confirmation to strip only the unloaded unit's namespaced flags, `units` entry, and orphaned `growth` metadata while keeping slot containers, `core:`/`sui:`, and other units intact), plus `save:on-gc-completed` emission.
- Wired non-blocking post-first-frame `boot:settled` emission and `shell.settle()` in `src/boot/main.ts` with closed `SaveGcControl` routed solely to the built-in shell; added the shared in-app GC confirmation modal (`src/shell/gc-modal.ts`) and `core:settings` Storage & Cleanup tab (enabled by default, `30`-day dormancy from `lastClaimedAt`, `64 MiB` quota, `7`-day anti-fatigue cooldown configurable across `0`/`7`/`30` days, and explicit indefinite-accumulation warning when disabled). **Updated Phase 4 status to "In Progress"**.
- Landed Linux native WebKitGTK W3C WebDriver automation (`test/host/linux-webdriver.mjs` and `test:tauri:linux*` scripts) and fixed `hasTauri()` in `src/host/tauri/ipc.ts` to inspect `'__ADV_HOST_INVOKE__' in globalThis` for custom-protocol `trust://localhost` iframes where `__TAURI_INTERNALS__` is absent.
- Verification results: `pnpm run typecheck` exited 0; full regression `1427 passed | 102 skipped` (`test:node` 124 files, 800 passed / 98 skipped; `test:web` headless Edge 157 92 files, 627 passed / 4 skipped); web and trust dual-origin smoke `6/6` (including `bootSettled: true`); `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests; Linux WebKitGTK native shared contracts `503 passed / 12 skipped` (515 total), `27/27` host smoke, and `10/10` pack-writer smoke; Windows 11 (WebView2 157) and Android 14 (API 34, WebView `113.0.5672.136`) emulator each `511 passed | 4 skipped` (70 files passed / 2 skipped) plus `25/25` host smoke and `10/10` pack-writer smoke; Android 4 ABIs and `x86_64-apple-darwin` offline `cargo check` passed; release build and `scan:release` clean.

### Guard Fine-Grained Policy Tree, Runtime AOP Proxy & Phase 3 Closure

- Refactored Guard into a dual-phase model combining "Phase A load-time pure-function policy tree & 9 ordered rule evaluators" with "Phase B runtime `KernelGuard` Cordis AOP proxy"; refined policies to action/method granularity and introduced method-level `ask-on-use` (`async: true` only) hybrid escalation with incremental action consent memory per `archiveHash`.
- Verified all Phase 3 deliverables (Battle S5 / strategy lifecycle / rewards / damage implementation / growth stat handoffs, Explore maps / items / story navigation, Growth leveling / awakening / equipment / skill upgrades / restart protection, Collection compendiums / quests / shop purchases, Extra `gameplay:module@1` controlled lifecycle, and Platform navigation stack / standalone settings / skinning) together with all four shared exit criteria, **marking Phase 3 as "Completed"**.
- Verification results: full regression 1411 passed, 101 skipped (`test:node` 794 passed / 97 skipped, `test:web` headless Edge 157 617 passed / 4 skipped); web and trust dual-origin smoke tests 6/6 passed; Windows 11 WebView2 157 native shared contracts 504 passed, 4 conditionally skipped, plus 25 host smoke and 10 pack-writer smoke checks; Linux `acgcore` (16 passed) and `src-tauri` (49 passed) Rust unit tests plus Linux debug host binary build passed; Android 4 ABIs (`x86_64` / `aarch64` / `armv7` / `i686`) and `macOS Sequoia 15.8.3` (`x86_64-apple-darwin`) offline `cargo check` passed, and Android 11 (API 30) emulator installed the debug APK and verified native startup; release build and `scan:release` clean.

## 2026-11-15

### Four-Stage Documentation Hierarchy & Engineering Guide Integration

- Reorganized navigation, sidebars, and bilingual homepages into four progressive stages (**Getting Started & Deployment -> Contracts & Extensions -> Architecture & Internals -> Changelog & Migration**) with role-based quick-entry routing while preserving all 13 interactive HTML diagrams and custom theme behavior.
- Connected `/repo-guide/` to the Standard-mode `repo-docs/` engineering guide via VitePress `@include`, surfacing the boot walkthrough, RPM/deadline internals, 7-step loader/guard rules, host/trust isolation modules, and code map.
- Calibrated plugin counts (15 implemented `contract.ts` plugins; `Online` planned), standardized `pnpm` command instructions, and aligned custom domain documentation with `docs-site/public/CNAME` (`weftale.cbnv.me`).
- Focused strictly on documentation restructuring and committed source verification; historical dual-host test metrics remain attributed to their original dated batches.

## 2026-11-07

### Growth and Battle Numeric Interface

- Added public registry `battle:growth-links`, linking allied units with growth targets via stable identifiers rather than name inference, leaving static unit tables unmutated.
- Opening phase performs read-only Cordis invocations to `growth:stats`, mapping HP / ATK / DEF and optionally transferring current level; full instances undergo existing unit validation without automated rounding or arbitrary multipliers.
- Explicitly rejects calls when missing services, targets, or stats; active battle preserves opening snapshot, sequential steps read current step stats before inheriting, and long-term progression continues using explicit flags and Save.
- Full regression: 1296 tests passed, 84 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 455 shared contract tests each, 2 skipped, covering all 7 interface contract tests and post-save restart. Type checking and dual-platform native builds passed.
- Explicit numeric interface is complete for this milestone; awakenings, gear, skill trees, event schedules, and cross-process battle resumption remain open; Growth, Battle, and Phase 3 overall remain In Progress.

### Battle Reward Claims and Settlement Progression

- Added `battle:rewards` public data table and matching trusted service; rewards can be granted conditioned on outcome, with quantities resolved via `battle:resolve-reward`.
- Each step in standalone and consecutive encounters can declare rewards; claim events and progression utilize explicit flags, separating first-time and repeat claims, persisted under existing Save scopes.
- Precheck failures write no flags; committed rewards do not roll back if subsequent encounters abort or UI is dismissed. Reward errors do not wipe victory/defeat status or block the continue button.
- Original `core:battle` settlement view displays actual rewards or claimed status without adding standalone pages, stuffing rewards into rule tables, or polluting unit states.
- Full regression: 1277 tests passed, 83 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 448 shared contract tests each, 2 skipped, covering all 5 reward contracts and round-trip Save validation. Type checking and dual-platform native builds passed.
- Battle milestone rewards scope is complete; event schedules, redemption exchanges, progression, and persistent resumption remain open; Phase 3 remains In Progress.

### Collection Gallery, Quests, and Shop

- Added Collection root plugin and three public registries: gallery, quests, and shop commodities; supports conditional unlocking, completion / claiming / tracking, pricing and purchasing mechanics, balance and quota validation, and atomic single-purchase checkout.
- Unlocks, quest states, currencies, inventories, and stock quotas use explicit flags under Save scopes; precheck failures write no progress, and success events fire exactly once.
- Registered `core:gallery`, `core:quests`, and `core:shop`, covering real DOM, keyboard navigation, layout fallbacks, flag subscriptions, and icon/resize cleanup.
- Full regression: 1266 tests passed, 82 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 443 shared contract tests each, 2 skipped; Collection and round-trip save tests passed; type checking and dual-platform native builds passed.
- Collection milestone scope for gallery, quests, and shop is complete; rewards, event schedules, redemption, and persistent resumption remain open; Phase 3 remains In Progress.

## 2026-11-06

### Growth Levels, Enhancement, and Progression Page

- Added Growth root plugin along with growth targets, stat tables, and materials registries; built-in formulas calculate values by level, while extensions can substitute formulas, caps, and material cost mechanics.
- Levels and materials track flags explicitly declared in items under Save scopes; enhancements deduct materials and advance levels only after all validations pass; failures write no flags or events.
- Added standalone `core:growth` page supporting real DOM, keyboard enhancements, balance/cap display, flag subscription refreshes, and cleanup on unmount; save tests verify level/material persistence and readback.
- Added replaceable battle board strategy lifecycle contracts, covering plugin registration, explicit selection, initiation, actions, settlement, shutdown, and fallback on uninstall, without miscategorizing public slot implementations as trusted rewrites.
- Full regression: 1252 tests passed, 81 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 438 shared contract tests each, 2 skipped. Type checking and dual-platform native builds passed.
- Growth level and enhancement milestones are complete; plugin overall remains In Progress; awakenings, gear, skill trees, Battle numeric interface, Collection, rewards, and persistent resumption remain open; Phase 3 remains In Progress.
- Test runner added optional `ADV_TEST_PORT` to override listening port when default browser test port is blocked or occupied; default behavior unchanged.

## 2026-11-05

### Explore Maps and In-Session Exploration

- Added Explore root plugin and three public registries: maps, presentations, and items; logic tables reference stable presentation IDs, with asset VPaths and hotspot geometries managed by presentation tables.
- Supports movement, flags, story, and investigation actions; condition or mechanism failures leave unexecuted states untouched; consumables are deducted only after successful execution; default pathfinding follows declared order with uninstall fallback.
- Added `core:explore` and `explore:map`; standalone Stage scenes, real DOM hotspots, keyboard controls, inventory, map/story round-trips, and late callback cleanup verified with UI tests.
- Full regression: 1228 tests passed, 80 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 432 shared contract tests each, 2 skipped; both shared contracts for Explore passed; type checking, frontend debug build, and dual-platform native builds passed.
- Explore in-session milestone updated to "Completed". Maps and inventories do not write to Save automatically and do not support cross-process restoration; Phase 3 remains "In Progress", with Growth, Collection, rewards, and persistent resumption exits pending.

### Battle S5 Full Scope

- Completed multi-tile and stage modifier baseline with follow-up attack modifiers, opening cooldown exceptions, non-counter / null-element / elemental boost ratios, and performance metrics.
- Added `complete` outcome, AUTO full-hand dispatch, and in-session consecutive encounters; supports phase-limited entries, downed unit limits, unit-level and pooled inheritance.
- Sequences exist strictly within a single script command, without cross-process restore, auto-saving, reward distribution, or event schedule handling.
- Full regression: 1204 tests passed, 80 skipped per environment; Windows WebView2 and MuMu Android 15 / WebView 110 passed 424 shared contract tests each, 2 skipped; stage, AUTO, and sequence contracts passed.
- S5 updated to "Completed"; Phase 3 remains "In Progress", with Explore, Growth, Collection, and rewards exits pending.

## 2026-11-04

### Phase 2 Exit Verification

- Full production chapters, production trust page, and native disk verification passed 409 checks across Windows WebView2 and Android; two branches, three sets of native artifacts, and full file readbacks verified.
- Image and Live2D swappable via plugins; built-in stage assets fully replaceable; mechanic modifications and audit rollbacks passed existing contracts.
- Physical display captures on Android 13 / WebView 109 display backgrounds and models correctly. CDP screenshots omitting WebGL layers represent capture boundaries rather than rendering defects.
- Phase 2 updated to "Completed". Bilingual evidence follows established frontend language tables, without asserting literal script dialogue is bilingual; subjective audio aesthetics and remaining content out of scope.

### Extra Controlled Lifecycle

- Added Extra root plugin, `gameplay:module@1`, and `extra:modules`, supporting external gameplay module registration, controlled mounting, teardown, and unmount cleanup.
- Modules receive only isolated containers and cloned arguments without root control plane access; mechanic rewrites and revocations maintain audit logs, and abnormal exits clear active instances.
- Original signed external plugin fixtures validated full lifecycle; Windows WebView2 and Android native shared contracts passed 420 checks each (2 conditionally skipped), with all 7 Extra tests passing.
- Completed scope restricted to Extra controlled lifecycle; Phase 3 overall remains "In Progress".

## 2026-11-02

### Branding and Documentation Synchronization

- Unified brand identity to Weftale, application display name to Weftale; technical prefix standardized to `ADV` / `adv`; repository URLs updated to public locations.
- Original branding and application icons licensed alongside project under AGPLv3, preserving third-party component and font licenses.
- Installation instructions updated with new application and web storage namespaces: legacy data preserved without automated migration or deletion.
- Documentation CI pipeline builds static artifacts only, removing deployment keys, artifact uploads, and domain bindings. Production hosting is pending configuration; sitemaps and domain metadata temporarily withheld.
- This milestone verifies documentation accuracy without advancing the overall baseline or phase acceptance status. Build, inspection, and deployment accounting remain separate.

## 2026-10-19

### Implementation Synchronization

- Built-in default skin bundled with data and asset packs; applies on initial launch when unconfigured; explicit "No Skin" selection persists across refreshes.
- Battle added payload validation, state and random seed snapshots, rule pipeline handoff, atomic rollback, and single-settlement constraints.
- Battle damage, target, and turn order mechanic slots populated with input/output types and explicit output validation for sequence, targets, and events. Slots require explicit invocation by rule runners; default pipeline has not integrated these slots, built-in ruleset remains empty, and concrete combat rules/values remain undelivered.
- Documentation updated with navigation and skinning workflows, UI/playback event notifications, control plane implementation queries, and phase/platform test matrices.
- Battle sequence validation added non-empty, unique input constraints; synthetic board strategy verified three mechanism invocations, ordered event consumption, random state handoff, and illegal result rollback; default ruleset remains empty.
- Android back key routes to trust page when displayed, rejecting adjudication or closing management without popping underlying routes; system font size and display density changes handled to avoid Activity recreation.
- Display "Restore Defaults" clears skin selection and reverts to default skin; resolved transparent hitboxes blocking card buttons, 9-slice backdrop clearing, dialogue text colors, and toolbar button widths.

### Documentation Boundary Clarifications

- Differentiated Android configuration changes from Activity recreation: font size and display density tested in emulator; full process Activity recreation recovery remains unimplemented.
- Standardized skin positioning and sizing prose around CSS pixels, keeping shell scaling distinct from stage scaling.

### Historical Verification Matrix

The table below transcribes existing repository records for the specified dates and does not imply that documentation synchronization re-executed these test suites.

| Environment | Preserved Results |
| :--- | :--- |
| Windows Node & Edge: post-trust page, settings, and skin fixes | README records 981 passed, 76 skipped, typecheck passed; not a page test run |
| Android Emulator: trust page back button and config changes | README records 12 passed; host/export smoke 25/10 passed, shared contracts 395 passed, 2 skipped |
| Edge: default skin UI smoke | README records navigation, settings, 12 built-in UI skin names, and light/dark theme verification |
| Edge & Android Emulator: built-in default skin | Initial launch applies skin; unskinned and re-selection flows verified |
| Windows Node & Edge: full regression after Battle payloads added | 958 passed, 76 skipped; covers payload and state machine records |
| Windows Node & Edge: after 3 mechanic slots validated | Commit records 966 passed, 76 skipped, 8 new validation tests; not native WebView acceptance |

For comprehensive phase gaps and test history, see [Current Status & Tests](/en/phases/status). Phase 2 remains "Testing", Phase 3 remains "In Progress".

## 2026-10-18

### Implementation Synchronization

- Translation archive reading charges input budgets by the maximum of read bytes versus decompressed bytes; central directory capped at 64 MiB, individual entry compressed and decompressed buffers capped at 256 MiB each, decompression ratio capped at 100:1, queue capped at 64 entries.
- Directory and web drag-and-drop inputs enforce limits on file count, directory count, individual file size, aggregate volume, and path depth; web folder picker no longer eagerly expands the full `FileList`.
- Asset invalidation generation counters, Stage viewport replacement and token management, ScriptPlay chapter sorting and candidate edge validation, notification listener isolation, and Text language race condition handling synchronized into codebase.
- Tauri export files created progressively under validated staging directory handles, systematically rejecting symlinks and Windows reparse points.
- Tauri directory reads constrained to 64 MiB chunks; package list capped at 10,000 items, package handles expire after 24 hours of inactivity upon next registration; in-flight request bodies capped at 1 GiB aggregate; queued requests discarded when Android views destroy.
- Tauri staging capped at 16 packages (4 GiB aggregate), recycled after 1 hour idle; web exports require OPFS and Web Locks concurrently, completion markers capped at 4 KiB, completed packages capped at 10,000, uncompleted directories purged only after 24 hours with zero writers.
- Startup process shares a strict 60s timeout with reverse teardown; non-interactive trust calls timeout after 10s, while user-facing adjudications have no automatic expiration.
- Media sessions permit 16 concurrent requests with 64 queued, processed sequentially in Worker with late results discarded upon cancellation; save `visited` records capped at 1,000,000 dense strings (<1 KiB each).
- Text added minimal grapheme fallback when `Intl.Segmenter` is unavailable; language and font installation delegated to host; Registry performs incremental recalculation for affected entries; Stage transitions use invalidation proxy handles to guard late writes.
- Web builds added explicit HTTPS shell origin and trust origin arguments, generating relative base paths and two CSP files.

### Navigation, Skins, and Host Additions

- Shell migrated to navigation stack architecture, integrating home, standalone settings, and playback views; data packs can declare default UI implementations, with user preferences prioritized and preserved across uninstalls.
- Settings view displays implementation sources; user proxy selection belongs exclusively to framework control plane, and extension units cannot obtain selection privileges via service proxies.
- Control skins support instance-level fallbacks, cascading overrides, light/dark variables, and centralized skin registries; dimensions and positions use CSS pixels, transparent hitboxes ensure interactive minimums, and narrow viewports wrap top bar buttons.
- Script playback initiates upon mounting and terminates upon unmounting; playback outcomes dispatch to shell via notifications, halting sequential chapter progression when playback is stopped.
- Stage typed array arguments provide detached copies to renderers and snapshots; shared reproducible RNG algorithm maintains deterministic script sequences.
- OPFS acquires artifact locks before directory creation; unverified residual directories are preserved to prevent concurrent cleanup from deleting initializing artifacts.
- Android native bridge bounds string arguments by byte length, correcting 32-bit directory type comparisons; physical back button routes as Esc. Windows debug channel builds expose WebView2 remote debugging port.

### Historical Verification Records

These represent distinct test batches and must not be aggregated into single-version acceptance figures; older records are retained for historical audit.

| Environment | Preserved Results & Scope |
| :--- | :--- |
| Windows Node & Edge: post-shared RNG algorithm | 948 passed, 76 skipped, typecheck passed; new RNG tests not yet re-run in native WebView |
| Windows WebView2: shared contracts | 393 passed, 2 conditionally skipped |
| Android WebView 109: shared contracts | 387 passed, 2 conditionally skipped |
| Android 13 / WebView 128: x86_64 native | Host and export smoke 25/10 passed, shared contracts 393 passed, 2 conditionally skipped |
| Same Android Environment: armeabi-v7a translation | Startup ready, host and export smoke 25/10 passed; does not imply broader ARM compatibility |
| Android Emulator: back button handling | 11 passed, covering home absorption, settings pop, script menu, dialog recovery, and modal dismissal |

### Verification Checks

| Environment | Result |
| :--- | :--- |
| Windows: Node & Edge, `pnpm test -- --run` | 126 test files passed, 2 skipped; 881 tests passed, 74 skipped |
| Windows: `pnpm run typecheck` | Passed |
| Windows: `src-tauri` Rust tests (`debug-channel`) | 43 passed |
| Windows: `acgcore` Rust tests | 16 passed |
| Docs site build, content hygiene, internal link checks | All passed |

## 2026-10-17

### Documentation Site

- Documentation site launched, built with VitePress, deployed to domain root.
- Established documentation baseline structured into: Guide → Concepts → Architecture → Plugins → Roadmap → Reference → Project.
- Authored initial pages: Quick Start, Requirements, Installation & Build, First Run, FAQ, Troubleshooting; Four-Tier Model, Policy & Write Edges, Slots, Trust, Translation Layer, Script IR, Packaging; RPM, Loading & Guard, Asset Pipeline, Orphan Data, Naming, Platform Matrix, Isolation; 11 implemented and 5 planned Large Plugins; Phases 0–6 and Current Status; IR Schema, Error Codes, Manifests, Glossary, Decisions.
- Project section added Contributing, Feedback, License, Changelog, and About.
- Local search, `sitemap.xml`, and last updated timestamps enabled; code and automated tests serve as truth when documentation diverges.

### Implementation Status Snapshot

The table below reflects historical status on that date; current status is found in [Current Status & Tests](/en/phases/status).

| Phase | Status | Public Description |
| :--- | :---: | :--- |
| **Phase 0** Kernel & Contracts | Completed | RPM generation & launch verification, loader, guard admission, Ed25519 signature manifest & trust adjudication, capability injection, Web & Tauri hosts |
| **Phase 1** Translation & Script Play | Completed | Script IR v1, isolated translator & ZIP inputs, minimal Asset, script VM, chapter progression, slotted saves, `editor:doc` |
| **Phase 2** Staging & Audio | Testing | Complete Asset, Stage, Audio, auto/fast-forward/history, CPS typography and dialogue font subsets; exit runs validated locally, native WebView2 & Android content runs pending |
| **Phase 3** Gameplay & Content | In Progress | Minimal Battle lifecycle shell, universal rule pipeline, Platform UI interfaces; shell lacks navigation stack and skins; combat math, settlement, Explore, Growth, Collection, Extra pending |
| **Phase 4–6** | Planned | Cloud saves, full orphan GC, input routing, performance tiers, accessibility, online services, authoring studio |

### Fixes & Hardening

**Kernel, IR, and Script Playback**

- Global instruction limit enforced across script graphs; cross-field references, Schemas, and Registries avoid prototype pollution.
- Script VM capped consecutive synchronous executions, yielding regularly; edge validation added for chapter unloads.
- Isolated Worker codec outputs validated against package ceilings and output budgets prior to transfer.

**Translation, Assets, and Presentation**

- ZIP sessions enforce ceilings on central directories and individual entries, deducted from job budgets.
- HCA audio decoding inspects headers against budgets before processing, with overflow checking on header arithmetic.
- Asset invalidates cache upon slot and mechanic changes; metadata vetted against budgets; texture cleanup errors no longer pin cache.
- Stage renderers roll back and release textures upon errors; compositor z-sorting aligns with scene hierarchies.
- Text resolved chapter-switching font subsetting race conditions and failure rollbacks.

**Host and Build**

- Host exporters reject subsequent writes once committed or aborted, eliminating unnecessary byte cloning.
- Tauri directory enumeration, commits, and staging purges validated strictly against handles without traversing root links.
- Shell CSP tightened, removing unused default IPC origins; native smoke tests derive origins dynamically.
- Artifact export paths enforce identical cross-platform filename restrictions based on platform character set intersections.

### Testing

| Environment | Result |
| :--- | :--- |
| Windows: Node & Edge, `pnpm test` | 820 passed, 69 skipped (browser tests skipped under Node) |
| Windows: `src-tauri` and `acgcore` Rust tests | 35 passed, 16 passed |
| Windows WebView2 Debug: host and package export smoke | 25 passed, 10 passed |
| Linux (WSL): Node, WebKit, Firefox | 414 passed, 391 passed (6 skipped), 395 passed |
| Linux (WSL): `src-tauri` `fsguard` standalone compilation | 3 passed |
| Isolated test wall-clock budget | Shared budget extended to 10s, reducing transient timeouts under heavy parallel load |

Web testing supports `ADV_TEST_BROWSER=webkit|chromium|firefox` via Playwright; WSL environments can use `ADV_TEST_HOST` to bind loopback test addresses.

Not yet covered: post-Phase 2 shared contract reruns on Android and Windows WebView2; Linux native Tauri builds; macOS and iOS (pending hardware availability).

## 2026-10-16

- Phase 1 shared contract tests: Windows WebView2 passed 300 checks; Android WebView passed 144 checks.

## Recording Criteria

- Documents merged, verifiable modifications only; excludes planned features and avoids marking "in discussion" items as "delivered".
- Status strictly follows: `Completed / Testing / In Progress / Planned`; "Completed" requires automated contract tests to pass across both web and host runtimes.
- Test counts represent local environment records on specified dates; variations across environments may occur; figures do not denote code coverage or quality ratings.
- Documentation updates ship with site builds, reflecting the active sitemap; to report issues, see [Feedback Channels](/en/project/feedback); for implementation details, consult [Current Status & Tests](/en/phases/status).
