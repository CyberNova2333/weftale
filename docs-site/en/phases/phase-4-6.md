---
title: Phase 4–6 Platform, Online & Creation
description: Delivery scope, exit criteria, and planned features for advanced progression, platform adaptation, live-ops services, and authoring studio.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-4-6) as the authoritative reference.
:::

# Phase 4–6: Platform, Online & Authoring

Phases 4–6 cover the subsequent capabilities moving the framework from a standalone offline game to a multi-platform, online-connected, and authorable ecosystem. The shared foundation among these three phases is that they all build upon stable contracts from prior phases, and all involve environments or services external to the framework; thus, isolated standalone tests can never substitute for real-world environmental acceptance.

**Status: Phase 4 is In Progress (Phase 4 has landed full Save orphan GC, cloud save contracts / offline sync queue / 3-way conflict resolution / cross-host `SaveBundle` interchange / cloud orphan deletion propagation, `DB_VERSION = 5` auto/quick save slots, host backend persistence, unified story input with six multi-touch gestures, `input:scheme@1`, gameplay control-level skinning, performance tiering, reduced motion, and application-wide offline mode); Phase 5 is Completed (all four batches of `online@1` foundation, open REST/JSON v1 protocol, host-owned credential vault & restricted proxies, `account:auth`, `update:hotfix`, `liveops:*`, `social:*`, `gacha:*`, and `payment:*` passed shared contracts across Web and all 4 native hosts); Phase 6 is Completed (all four `Author` studio batches passed browser and 4-host native verification, bundled strictly in `editor` builds with optional third-party view/telemetry slots vacant by design).**

Foundational interfaces currently landed include: Save slots, flag ownership, and the `progress:stats` visited set (Phase 1); Platform's `host:backend@1` host backend implementation position (Phase 0); and Author's `editor:doc` document model (Phase 1). New capabilities introduced across these phases include cloud save implementations, New Game+ inheritance, complete orphan GC, input routing, performance tiering, and accessibility; story controls now use `input:route`. Stage reads the current session’s tier from `perf:tier.current()`. The first accessibility service exposes the system’s reduced-motion preference. These foundational interfaces do not constitute evidence of completion for subsequent phases.

## Phase 4: Advanced Progression & Platform Adaptation

### Goals & Non-Goals

**Goals**

- Ensure identical save files function interchangeably across Web and Tauri hosts, accompanied by cloud save backend contracts.
- Complete New Game+ carryover and progress statistics, giving cross-playthrough data explicit ownership.
- Land full orphan GC: prompt UI, cleaner engine, and user configurations, executing after `boot:settled` without blocking initial frame rendering.
- Complete the multi-platform host matrix and input routing, accommodating keyboards, pointers, touchscreens, and gamepads.
- Provide performance tiering and graphic presets, enabling low-spec hardware to gracefully downgrade without altering game logic.
- Provide accessibility features and an offline operation profile.

**Non-Goals**

- Do not implement account systems or online synchronization services themselves in this phase; cloud saves define strictly host-side contracts and local queues.
- Do not implement live-ops backends or analytics telemetry.
- Do not modify interface semantics established in Phases 0–3; any necessary changes require registering new contract versions first.

### Covered Large Plugins

| Large Plugin | Responsibility |
| :--- | :--- |
| Save | Cloud saves, New Game+ carryover, progress statistics, complete orphan GC |
| Platform | Multi-host matrix, input routing, performance tiering, accessibility, offline profile |

### Deliverables Checklist

| Deliverable | Large Plugin | Key Interface or Artifact | Status |
| :--- | :--- | :--- | :---: |
| Cloud Saves & Sync | Save | `save:cloud` / `save:cloud@1`, IDB `DB_VERSION = 5` (adding `'autoSaveConfig'` atop `DB_VERSION = 4` sync stores), offline sync queue, 3-way conflict resolution, cross-host `SaveBundle` interchange, cloud orphan deletion propagation | Completed |
| Auto & Quick Save Slots | Save / ScriptPlay / Shell | Rotating 10 auto slots (`auto-01`–`auto-10`, read-only Auto tab, state-digest deduplication, excluded from cloud sync) & 6 quick slots (`quick-01`–`quick-06`, `F5`/`F9`, toolbar Quick Save/Quick Load); both categories may be NG+ sources but cannot be NG+ targets | Completed |
| Gameplay Control-Level Skinning | Platform / Shell | `ui:skins` coverage across `core:battle`, `core:explore`, `core:growth`, `core:gallery`, `core:quests`, `core:shop`, save/load, settings, and online modals | Completed (software & dual-host contracts passed; tactile/visual hardware checks open) |
| New Game+ & Statistics | Save | `save:inheritance`, `save:slots`, and `progress:stats` | Completed |
| Complete Orphan GC | Save | Scanner, prompt UI, cleanup engine, user preferences | Completed |
| Multi-Host Matrix & Input | Platform | `host:backend@1` now supports strict local persistence and standalone Settings switching under Host & Platform (with data-pack scenario declarations disallowed), alongside Linux WebDriver automation and Android >= 109 verification; `input:route` and `input:scheme@1` cover story advance, choice confirm, story key remapping, standard gamepads, all six story multi-touch gestures (two-finger tap Back, swipe-up history, swipe-down / three-finger tap hide toggle, swipe-right AUTO, two-finger long-press SKIP), and third-party input schemes. Shared contracts for all of the above passed on the web and four native hosts (with live automated CDP multi-touch verification on the packaged Android 14 emulator app); physical controllers, human-finger touch on physical Android phones, macOS stable-WebGL Pixi reruns, and iOS device checks remain pending | In Progress |
| Initial performance tiering | Platform, Stage | `perf:tier.current()` controls built-in camera shake on story and battle stages | Completed |
| Initial accessibility support | Platform, Stage | `a11y:reduced-motion.current()` suppresses shake on built-in story and battle stages when requested by the system | Completed |
| Application-wide offline mode | Platform | Offline cold start after both web origins are prepared or the native app is installed, local packs, and save/resume; actual network-cutoff runs and real-WebView cloud-queue persistence (simulated network transport) verified on the web and native Linux, Windows 11, Android 14, and macOS 15.8.3 hosts | Completed |

### Exit Criteria

- [x] Identical save files function interchangeably across Web and Tauri, with deterministic conflict resolution.
- [x] Low tier omits built-in camera shake offsets. Replaying the same story and battle in both tiers produces identical branches, settlement, random state, and restored save data.
- [ ] Tauri release artifacts pass contract test suites across all supported desktop platforms.
- [x] Orphan GC triggers strictly after `boot:settled`, never blocking initial frame presentation.
- [x] Users can permanently dismiss orphan GC prompts, after which reminders cease.
- [x] Built-in story controls use the same rules for keyboard, mouse, and single-tap input.
- [x] Controlled gamepad presses pass the same contract on the web and four native hosts, covering choice focus, confirm, back, held buttons, and trust-page isolation. Physical controllers have a separate device check.
- [x] All three story key remapping tests passed on the web and four native hosts. Packaged apps on Windows 11, the Android 14 emulator, and macOS 15.8.3 also saved the bindings, restored them after a process restart, and reset them to their defaults.
- [x] All four two-finger tap Back shared contracts passed on the web and four native hosts (Linux WebKitGTK, Windows 11 WebView2, Android 14 emulator, and macOS 15.8.3 WKWebView); dual-origin Edge and the packaged Android 14 emulator app also verified built-in story, choices, and isolated trust-page protection via automated multi-touch input. Physical Android phone human-touch checks are tracked separately and remain pending.
- [x] All four third-party input scheme (`input:scheme@1`) shared contracts (plus all three story-keyboard regression contracts) passed on the web and four native hosts (Linux WebKitGTK, Windows 11 WebView2, Android 14 emulator, and macOS 15.8.3 WKWebView), covering non-preemptive registration, Guard proxy enforcement, frozen signal snapshots and per-target action sanitization, error fallback, system Escape and Back button preservation, Settings selection with persisted restart restore, unload fallback restoring player story keys with auto-restore on reload, and editable/non-story/trust-page isolation.
- [x] All three new host backend (`host:backend@1`) persistence and Settings ("Host & Platform") contracts (plus `host-switch.test.ts` 7 and `platform.test.ts` 9, totaling 19 shared contracts) passed on the web and four native hosts (Linux WebKitGTK, Windows 11 WebView2, Android 14 emulator, and macOS 15.8.3 WKWebView), covering "user explicit choice > tier match > built-in default", disallowing data-pack declarations, explicit `builtin` lock overriding tier matches, unload fallback to `builtin` without preemption by other tiered backends and auto-restore on reload, strict local persistence across restarts, and Guard blocking extension calls to `select` / `restore`.
- [x] All three new multi-touch gesture extension contracts (two-finger swipe up for history, swipe down / three-finger tap to toggle dialogue hide, swipe right for AUTO, and two-finger long-press for SKIP; plus `two-finger-tap.test.ts` 4 and `input-scheme.test.ts` 4, totaling 11 shared contracts) passed on the web and four native hosts (Linux WebKitGTK, Windows 11 WebView2, Android 14 emulator, and macOS 15.8.3 WKWebView), and the packaged Android 14 emulator app also verified all five new gestures, two-finger tap dismissal, and pinch-zoom rejection live via automated CDP multi-touch input. Physical phone human-touch verification remains tracked separately.

### Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| Cloud Save Service Boundary | Documentation defines strictly host contracts and sync semantics; specific server endpoints and deployment topologies do not belong to this documentation site. |
| Orphan GC & Save Safety | Cleanup operations must target strictly confirmed orphans; missing extension units must never trigger deletion of player progress. |
| Platform Matrix | Linux and Android 14 have passed native suites. The macOS debug window ran the full suite. Its last full suite had two Pixi failures. The reduced-motion run had one additional Pixi failure. iOS, physical touchscreens, and controllers await testing. See [current status and tests](/en/phases/status) |
| Performance Tiering Criteria | The median of 15 consecutive foreground frame intervals selects low tier at 40 ms or above. Incomplete samples use standard visuals. |

## Phase 5: Online & Live Operations

### Goals & Non-Goals

**Goals**

- Provide host contracts for player accounts, login, account transfer, and real-name identity verification.
- Enable live asset hot-reloading while guaranteeing hot-updates **cannot** mutate large plugins or the Root Plugin Manifest (RPM).
- Expose interface surfaces for social interactions, event calendars, gacha/in-app purchases, in-game mail, and announcements.
- Confine payment processing and sensitive credentials strictly to the host runtime, preventing leakage into the WebView.

**Non-Goals**

- Do not commit backend server implementations, private cryptographic keys, or operational configurations to the framework repository.
- Do not allow hot updates to bypass signature checks, guard rules, or RPM validations.
- Do not build authoring tools or studio backends in this phase.

### Covered Large Plugins

| Large Plugin | Responsibility |
| :--- | :--- |
| Online | Accounts, hot updates, social systems, live events, gacha & payments, mail & announcements |

### Deliverables Checklist

| Deliverable | Key Interface or Artifact | Status |
| :--- | :--- | :---: |
| Accounts, Auth & Identity (Batch 1 Foundation) | `online@1`, `account:auth`, `account:on-login`, `online:resolve-endpoint`, `net:transport@1`, open REST/JSON v1 protocol, centralized error codes, host-owned credential vault (Tauri Rust `online-vault.json` + `ureq` and web isolated trust origin IndexedDB), topbar route capsule, and standalone Settings "Download Routes" / "Account" | Completed |
| Asset Hotfix Distribution (Batch 2) | `update:hotfix`, `update:on-progress`, remote signing-list sync (`GET /v1/trust/signing-list`), streaming staging downloads (Tauri Rust `host.online.download.*` and web isolated trust-origin streaming), dual manifest & archive large-plugin/RPM immutability guards, download overlay, and monotonic aggregate progress bar | Completed |
| Events & Schedules (Batch 3) | `liveops:schedule` (public time-window event filtering and pinned announcement ordering) | Completed |
| Mail & Announcements (Batch 3) | `liveops:mail`, `liveops:on-event`, and restricted auth proxy `host.online.authed` (never mutates local Save) | Completed |
| Social Features (Batch 3) | `social:friends`, `social:profile`, `social:on-update`, and topbar Online Hub three-tab UI | Completed |
| Gacha & Payments (Batch 4) | `gacha:pools`, `gacha:draw`, `gacha:resolve-pool`, `gacha:on-result`, `gacha:rng@1`, `payment:catalog`, `payment:orders`, `payment:on-order`, `payment:provider@1`, isolated payment routes `host.online.payment.*`, Rust loopback / isolated trust-origin HMAC-SHA256 callback verification, topbar Gacha/Store modals & Settings radio toggles | Completed |

### Exit Criteria

- [x] Player accounts can log in and successfully execute an account transfer workflow (`account:auth` login, session restoration, refresh, logout, one-time transfer-code issuance/redemption, and real-name status query/submission passed shared contracts across Web and four native hosts, with raw tokens isolated inside the host credential vault).
- [x] Assets can be hot-updated, with updates provably restricted from touching large plugins or the RPM (`update:hotfix`, `update:on-progress`, concurrent streaming downloads with SHA-256 verification, seamless same-ID upgrades, remote signing-list sync, download overlay, and quiet post-boot checks passed shared contracts across Web and four native hosts).
- [x] Payment callbacks resolve within the host process, keeping sensitive credentials outside the WebView (Tauri uses `Callers::TrustFrame`-restricted `host.online.payment.*` routes + Rust `127.0.0.1:0` loopback listener + anti-replay nonce & RFC 2104 HMAC-SHA256 verification directly to `/v1/payment/orders/verify`; Web uses `trust-origin-redirect` + WebCrypto HMAC-SHA256 while intercepting/stripping `callbackSecret`/`providerToken`/`receiptRaw`/`providerSignature` and reporting `ONLINE_VAULT_UNSUPPORTED` on single-origin environments).
- [x] Automated tests verify that hotfixes cannot alter large plugins or the RPM (`online-hotfix.test.ts` and `hotfix-guard.ts` enforce dual manifest and archive hard guards rejecting large plugins, RPM, built-in packs, security-critical UI, and hash mismatches while asserting zero RPM mutation).
- [x] All external-facing interfaces have documentation and sample invocations, free of proprietary internal endpoints (all 36 REST/JSON v1 endpoints across Batches 1–4 are documented with `https://api.example.invalid` in [Online Large Plugin](/en/plugins/online) and `src/core/online/README.md`).
- [x] Online contract test suites pass across Web and host environments (`online-protocol.test.ts` 4, `online-account.test.ts` 6, `online-hotfix.test.ts` 4, `online-liveops-social.test.ts` 5, and `online-gacha-payment.test.ts` 5—**24/24 total**—passed across Web and native Linux, Android 14, Windows 11, and macOS 15.8.3 hosts).

### Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| Credential Boundaries | Payments, session tokens, and identity data must be held strictly by the host process; WebViews receive strictly tokenized results. |
| Hotfix Scope | Hot updates can distribute strictly data packs, asset packs, and approved small plugins; large plugins and RPM must remain immutably sealed at build time. |
| Offline Graceful Degradation | When online capabilities are unavailable, single-player flows must remain fully playable; network connectivity must never be assumed as an invariant. |
| Legal Compliance | Identity verification, payments, and notices touch jurisdiction-specific compliance; documentation specifies strictly interfaces, not legal operational setups. |

## Phase 6: Authoring & Studio

### Goals & Non-Goals

**Goals**

- Provide a comprehensive scenario editor: document model, visual canvas, asset management, and localization workbench.
- Output standard data packs and asset packs directly from the editor, loadable into the game engine with zero modifications to runtime code.
- Provide an operations console and telemetry ingress surface that is dismissible, auditable, and off by default.

**Non-Goals**

- Do not make the operations console a runtime prerequisite for the game framework.
- Do not allow authoring outputs to bypass package manifests, guard verification, or signature rules.
- Do not introduce novel gameplay mechanics during this phase.

### Covered Large Plugins

| Large Plugin | Responsibility |
| :--- | :--- |
| Author | Story editor, asset workbench, localization, operations console, telemetry |

### Deliverables Checklist

| Deliverable | Key Interface or Artifact | Status |
| :--- | :--- | :---: |
| Scenario Authoring Studio | `editor:doc`, `editor:view@1` | Completed (bidirectional categorized snapping blocks/JSON workspace, node preview, full-graph & project-wide isomorphic playtest, isolated extension commands/hooks, post-quantum command workshop [ML-DSA-65 default, SLH-DSA-SHA2-192s fallback, historical Ed25519 verification retained], multi-graph/chapter `bundle` export/re-import, and read-only project queries; `editor:view@1` stays optional/vacant by design) |
| Asset, Skin & Localization Workbenches | Media workspace, language pack workspace, skin resource pack workspace | Completed (multi-image & WAV/OGG/MP3/M4A/FLAC/WebM bindings, multi-language re-import with hierarchical fallback, isolated iframe skin live preview & two-unit `bundle` export/re-import) |
| Operations Console | `ops:console` | Completed (6 Online-v1 payload validators/templates/exporters, 8 `/v1/ops/*` endpoints, centralized error registry & controlled `OpsTransport` publishing, rejecting secrets locally) |
| Telemetry & Analytics | `telemetry:sink`, `telemetry:sink-impl@1` | Completed (off by default, zero-PII allowlist, 7-day TTL & audit logging; `telemetry:sink-impl@1` explicit opt-in vacant by design) |

### Exit Criteria

- [x] Editor can emit valid data packs and asset packs directly.
- [x] Emitted packages load in the game engine without modifying a single line of runtime code.
- [x] Editor outputs traverse standard manifest parsing, guard admission, and signature verification.
- [x] Localization workbench emits valid, loadable language tables.
- [x] Telemetry is disabled by default, with activation and deactivation explicitly logged.

### Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| Build Target Isolation Boundary | `Author` ships strictly inside `editor` builds (`dist-editor/`), while player runtime (`dist/`) stays zero-Author; optional `editor:view@1` and `telemetry:sink-impl@1` remain vacant by design. |
| Output Compatibility | Editor outputs must strictly match runtime manifest and IR versions; version bumps require explicit migration paths. |
| Ops Console Boundary | The console belongs to the Author large plugin and never becomes a runtime dependency; without a configured transport, offline validation and export continue cleanly. |
| Telemetry Privacy | `enabled` defaults to `false`, enforcing zero-PII allowlists and 7-day TTL cleanup with audit log entries on every toggle/clear/export. |

## Current Status & Evidence

| Phase | Status | Existing Prerequisites | Phase-Specific Evidence |
| :--- | :---: | :--- | :--- |
| Phase 4 | In Progress | Save slots, flag ownership, `progress:stats`, and Platform `host:backend@1` (Phases 0–1) | Full orphan GC, cloud save & `DB_VERSION = 5` auto/quick save slots (`save-cloud.test.ts`, `save-gc.test.ts`, `save-indexeddb.test.ts`, `save-auto-quick.test.ts`, `gc-modal.test.ts`), gameplay control-level skinning (`skin-coverage.test.ts`, `skin-pipeline.test.ts`), `test/host/linux-webdriver.mjs` (WebKitGTK `716 passed / 17 skipped`), and Windows 11 / Android 14 / macOS 15.8.3 native runs |
| Phase 5 | Completed | Platform standalone Settings framework and isolated trust channel (Phases 0–3) | All Batches 1–4 `online@1` foundation, host-owned credential vault & restricted proxies, hotfix distribution, live-ops/mail/social, gacha, and payments (`online-protocol.test.ts` 4 tests, `online-account.test.ts` 6 tests, `online-hotfix.test.ts` 4 tests, `online-liveops-social.test.ts` 5 tests, `online-gacha-payment.test.ts` 5 tests, `src-tauri` Rust unit tests, and Linux / Windows 11 / Android 14 / macOS 15.8.3 native 24/24 shared contracts & host smoke) |
| Phase 6 | Completed | `editor:doc` document model (Phase 1) and build-target isolation | `author.test.ts`, `editor-datapack.test.ts`, `editor-workshop.test.ts`, `editor-images.test.ts`, `editor-languages.test.ts`, `editor-media.test.ts`, `editor-ops.test.ts`, `editor-telemetry.test.ts`, `editor-skins.test.ts`, and `editor-project.test.ts` verified across browser and Linux / Windows 11 / Android 14 / macOS 15.8.3 native `dist-editor/` + isolated `dist/` runs (see [Current Status & Tests](/en/phases/status) and [Author Large Plugin](/en/plugins/author)) |

Existing prerequisites indicate strictly the presence of interface foundations; they cannot be cited as implementation or test evidence for unfinished items. Phase 5 has now closed all four batches (`online@1` foundation, open protocol v1 across 36 endpoints and 32 errors, host credential vault & 17 `Callers::TrustFrame`-restricted `host.online.*` routes, `account:auth`, `update:hotfix`, `liveops:*` / `social:*`, `gacha:*`, and `payment:*`) across Web and all four native hosts and is marked **Completed**; Phase 6 has also closed all four `Author` batches (bidirectional editor, preview/playtest, command workshop & signing, media/localization/skin workspaces, `ops:console`, `telemetry:sink`, and multi-graph/chapter project export/re-import) across browser and four native hosts and is marked **Completed**. Phase 4 story key remapping, standard gamepad support, all six story multi-touch gestures, the third-party input scheme slot (`input:scheme@1`), host backend (`host:backend@1`) local persistence, `DB_VERSION = 5` auto/quick save slots, and gameplay control-level skinning have passed shared contracts on the web and four native hosts; Phase 4 still awaits physical controller testing, physical Android phone human-touch verification, historical macOS Pixi WebGL reruns, and native iOS verification.

## Shared Prerequisites for All Three Phases

| Prerequisite | Description |
| :--- | :--- |
| Contracts First | New interfaces must register versions and shapes before implementation begins; never register placeholder interfaces for "possible future needs". |
| Dual-Platform Verification | Any capability marked "Completed" requires passing contract test suites on both Web and desktop host runtimes. |
| Real Environments | Platform adaptations and online services must be validated on physical hosts or reproducible test fixtures, never substituted by a single browser pass. |
| Neutral Content | Examples and test fixtures use exclusively synthetic minimal test data, never importing third-party game assets. |

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 3: Gameplay & Content](/en/phases/phase-3)
- [Current Status & Tests](/en/phases/status)
- [Save Large Plugin](/en/plugins/save)
- [Platform Large Plugin](/en/plugins/platform)
- [Online Large Plugin](/en/plugins/online)
- [Author Large Plugin](/en/plugins/author)
- [Planned Large Plugins](/en/plugins/planned)
- [Orphan Marking & GC](/en/architecture/orphans)
- [Web & Tauri Platforms](/en/architecture/platform)
- [Policy & Write Edges](/en/concepts/policy-and-writes)
