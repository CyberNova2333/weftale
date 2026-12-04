---
layout: home

hero:
  name: Weftale
  text: Universal ADV Framework
  tagline: Powered by the Cordis plugin kernel, running the same codebase across browsers and Tauri 2 native hosts.
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: Quick Start
      link: /en/guide/
    - theme: alt
      text: Capability & Trust Boundaries
      link: /en/concepts/
    - theme: alt
      text: API & Component Reference
      link: /en/api-reference/
    - theme: alt
      text: Architecture & Internals
      link: /en/architecture/

features:
  - title: Cordis as the Sole Channel
    details: Large plugins never cross-import or pass private closures; capabilities flow through ctx.provide and inject, and extensions must register revocable handles.
  - title: Four-Tier Extension Model
    details: Data Packs, Asset Packs, Plugins, and Mods are classified by whether they contain executable code and whether they introduce write edges.
  - title: Build-Sealed RPM
    details: All 16 large plugins are implemented (15 in runtime, 16 in editor including Author), sealed at build time and verified within the 60s boot deadline.
  - title: Isolated Translation Layer
    details: External scripts, logic, and assets are decoded via isolated Workers and Rust/WASM (acgcore) into neutral Script IR v1; the core engine stays format-agnostic.
  - title: Web & Tauri Isomorphism
    details: Core layers depend only on browser capabilities enforced by layering tests; host differences live in src/host/ and src-tauri/, checked once at startup.
  - title: Isolated Trust Boundary
    details: Root-signed publisher lists, monotonic anti-rollback sequences, an isolated trust page origin (5174 vs 5173 shell), and TOFU user arbitration.
---

::: warning AI Translation Notice
This page is translated from the authoritative Chinese documentation. In case of any discrepancies, please refer to the [Chinese homepage](/) as the source of truth.
:::

## Architecture, Capability & Trust Boundaries

<DiagramFrame
  src="/diagrams/four-tiers-architecture.html"
  title="Weftale Four-Layer Architecture & Admission Guard (Interactive diagram; pan / zoom / inspect)"
  aspect="950 / 472"
  new-tab-label="Open Fullscreen ↗"
/>

::: info Core Capability Boundaries (What Weftale Does / Does Not Do / `caps:*` & Extension Limits)
- **Large Plugin & Phase Capability Boundaries (All 16 Landed · 13 Completed + 3 In Progress)**: All 16 architectural large plugins now have `contract.ts` definitions (`runtime` ships 15, `editor` adds `Author` to reach 16; 13 have completed their current scope, including Phase 0–3 deliverables, all four Phase 5 `Online` batches, and the Phase 6 `Author` workbench & operations tooling across Web and four native hosts; Phase 4 full Save orphan GC, cloud save host contracts / offline sync queue / 3-way conflict resolution / cross-host `SaveBundle` interchange / cloud orphan deletion propagation, `DB_VERSION = 5` auto and quick save slots, host backend persistence, gamepad + 6 multi-touch gestures + `input:scheme@1`, control-level skin coverage across all built-in gameplay screens, and Linux WebDriver automation have landed, with `Platform`, `Battle`, and `Growth` retaining remaining hardware or extended gameplay exits while `Author`'s optional third-party slots `editor:view@1` and `telemetry:sink-impl@1` remain vacant by design). See [Concept Map & Capability Boundaries](/en/concepts/#core-capability-boundaries) and [Plugins Summary](/en/plugins/).
- **Four-Tier Extension Capability Ceiling**: Third-party packages **cannot add new large plugins or mutate `closed` contracts**. Data Packs only populate `public` registries; Asset Packs only override non-SUI virtual paths; Small Plugins register implementations according to each implementation position’s `policy` and invoke services according to method-level policies; Mods must declare additional revocable write edges on `public`/`trusted` targets and satisfy their authorization policies. See [Four-Tier Extension Model](/en/concepts/four-tiers) and [Policy & Write Edges](/en/concepts/policy-and-writes).
- **Host Capability (`caps:*`) Boundaries & No-Handoff Rule**: The browser build is the functional baseline and Tauri only fills native gaps. Only `caps:raw-bytes` (T3, available) and `caps:fs-read` (T2, available) are active; `caps:net-fetch` (T2) is **currently unavailable**. Neither host hands capability objects to extension units (`createCap` throws; capabilities act strictly as authorization records proxied by the framework). See [Web & Tauri Platforms](/en/architecture/platform#capabilities-and-degradation).
- **Content Neutrality & Security-Critical UI Boundaries**: The repository ships zero commercial/third-party scripts, assets, or automated legacy migration scripts. `assets/sui/` is reserved (`GUARD_SECURE_UI_OVERRIDE`), trust/adjudication views and the stage compositor cannot be skinned, and skin JSON only applies allowlisted layout/style properties without behavioral scripts.
:::

::: warning Core Trust Boundaries (Guard ≠ General Code Sandbox)
Weftale strictly separates **same-realm declarative admission checks** from **cross-origin / cross-worker hard isolation boundaries**:

- **Same-Realm Boundary (Kernel / Large Plugins / Small Plugins / Mods)**: Except for isolated translators/codecs, admitted code units execute in the **same JavaScript realm**. RPM, the stateless `judge`, slot allowlists, and write-edge pruning enforce declarative contracts and post-load checks, **not a memory or prototype sandbox**—which is why `release` builds require valid publisher signatures for code units. See [Architecture Overview · Same-Realm Boundaries](/en/architecture/#practical-realities-of-same-realm-execution).
- **Isolated Trust Origin & TOFU Storage Boundary (Shell `5173` vs Trust `5174` / Tauri Custom Origin)**: The trust UI and publisher key/consent records run on a separate origin (browser cross-origin IndexedDB isolation / Tauri dedicated custom protocol origin with handshake verification) so the shell and extensions cannot read or silently mutate the trust store. See [Trust Boundaries & Signatures](/en/concepts/trust).
- **Untrusted Input Isolation Boundary (Opaque-Origin iframe + Dedicated Worker + `acgcore` WASM)**: `translate:codec@1` runs inside a `sandbox="allow-scripts"` iframe (no `allow-same-origin`, network blocked by CSP) and dedicated Worker with **zero capability objects or file handles**; the main page proxies reads against an approved snapshot under strict wall-clock (30m default), input (1 GiB), and output (1 GiB) budgets. See [Isolated Execution](/en/architecture/isolation).
- **Build-Sealed RPM & Host Capability Boundary**: `rpm.json` (JCS + SHA-256) and root plugin `entryHash` digests are verified within the 60s boot deadline; Tauri verifies `buildId` and `manifestHash` on handshake (disabling all native routes on mismatch) and strips port `9437` debug routes in `release` builds. See [Root Plugin Manifest (RPM)](/en/architecture/rpm) and [Loading Pipeline & Guard](/en/architecture/loader-guard).
:::

## Quick Start Demo

```bash
# 1. Install dependencies (Node.js 24.x + Rust 1.82+ with wasm32-unknown-unknown target)
pnpm install --frozen-lockfile

# 2. Launch dual-origin web development server (5173 shell / 5174 trust; or pnpm run dev:editor)
pnpm run dev

# 3. Build and launch Tauri 2 native host (or pnpm run build:web for web release bundle)
pnpm tauri dev
```

For full toolchain prerequisites and build flags, see [Requirements & Environment](/en/guide/requirements) and [Install, Run & Build](/en/guide/install).

## Phase Implementation Status (Phase 0–6)

::: info Milestone Delivery Status (Verified Across Web & Tauri Host Contract Tests)
- **Phase 0 (Completed)**: Kernel & Contracts (`Kernel`, `Platform`)
- **Phase 1 (Completed)**: Translation Layer & Script Playback (`Translate`, `ScriptPlay`, `Asset`, `Save`, `Text`, `Author`)
- **Phase 2 (Completed)**: Staging & Audio Pipeline (`Stage`, `Audio`, `Asset`, `Text`, `ScriptPlay`)
- **Phase 3 (Completed)**: Gameplay, Content & Shell UI (`Battle`, `Platform`, `Explore`, `Growth`, `Collection`, `Extra`)
- **Phase 4 (In Progress)**: Landed full Save orphan GC (`boot:settled`, `schema: 2` attribution, in-app GC modal, and `core:settings` storage panel), cloud save host contracts & sync (`save:cloud` / `save:cloud@1`, offline sync queue, 3-way conflict resolution, cross-host `SaveBundle` interchange, cloud orphan deletion propagation), `DB_VERSION = 5` rotating local auto slots (`auto-01`–`auto-10`) and quick slots (`quick-01`–`quick-06` / `F5`·`F9`), `host:backend@1` persistence, story key remapping / standard gamepad / 6 multi-touch gestures / `input:scheme@1`, tiered camera shake, system reduced-motion support, application-wide offline mode, control-level skin coverage across built-in gameplay screens, Linux W3C WebDriver native automation, and Android 14 (WebView 113) native regression; physical controller testing, physical Android phone human-touch, stable-WebGL macOS Pixi reruns, and iOS device testing remain pending
- **Phase 5 (Completed)**: All 4 batches of `Online` Operations (open protocol v1 / host credential vault / `account:auth` / `update:hotfix` / `liveops:*` & `social:*` / gacha `gacha:*` / host-isolated payments `payment:*`) verified across Web and four native hosts
- **Phase 6 (Completed)**: `Author` Studio & Operations (`pnpm run dev:editor` / `dist-editor/` only: `editor:doc` read/write & project queries, single-chapter & multi-graph/multi-chapter project `bundle` export/read-back, media/localization/control-skin isolated live preview/workshop workspaces, whole-project isomorphic playtest, `ops:console`, and zero-PII `telemetry:sink`) verified across Web and four native hosts; optional external slots `editor:view@1` and `telemetry:sink-impl@1` remain vacant by design while runtime `dist/` excludes all authoring bundles

For detailed exit criteria and dual-host regression records, see [Phases Overview](/en/phases/) and [Current Status & Tests](/en/phases/status).
:::

## Documentation Guide

::: tip Quick Navigation by Role & Goal
- **First-Time Users**: Start with [Quick Start](/en/guide/) to run the dual-origin (`5173` / `5174`) dev server, then review [Web & Tauri Platforms](/en/architecture/platform) and [Troubleshooting](/en/guide/troubleshooting).
- **Reviewing Capability & Trust Boundaries**: Read [Concept Map & Capability Boundaries](/en/concepts/), [Trust Boundaries & Signatures](/en/concepts/trust), [Isolated Execution](/en/architecture/isolation), and [Loading Pipeline & Guard](/en/architecture/loader-guard).
- **Authoring Extension Packs**: Read [Four-Tier Extension Model](/en/concepts/four-tiers) and [Distribution & Packaging](/en/concepts/packaging), then check [Script IR](/en/concepts/ir), [Plugins Summary](/en/plugins/), and [Package Manifest](/en/reference/manifest).
- **Reading or Modifying Framework Code**: Enter via [Architecture Overview](/en/architecture/) and the [Engineering Source Guide (ZH)](/repo-guide/), then check [Changelog](/en/project/changelog).
:::
