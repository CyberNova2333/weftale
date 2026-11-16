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
      text: Architecture & Internals
      link: /en/architecture/
    - theme: alt
      text: GitHub Repo
      link: https://github.com/CyberNova2333/weftale

features:
  - title: Cordis as the Sole Channel
    details: Large plugins never cross-import or pass private closures; capabilities flow through ctx.provide and inject, and extensions must register revocable handles.
  - title: Four-Tier Extension Model
    details: Data Packs, Asset Packs, Plugins, and Mods are classified by whether they contain executable code and whether they introduce write edges.
  - title: Build-Sealed RPM
    details: 15 large plugins are implemented (14 in runtime, 15 in editor with Author; Online is planned), sealed at build time and verified within the 60s boot deadline.
  - title: Isolated Translation Layer
    details: External scripts, logic, and assets are decoded via isolated Workers and Rust/WASM (acgcore) into neutral Script IR v1; the core engine stays format-agnostic.
  - title: Web & Tauri Isomorphism
    details: Core layers depend only on browser capabilities enforced by layering tests; host differences live in src/host/ and src-tauri/, checked once at startup.
  - title: Isolated Trust Boundary
    details: Ed25519 signed manifests, monotonic anti-rollback sequences, an isolated trust page origin (5174 vs 5173 shell), and TOFU user arbitration.
---

::: warning AI Translation Notice
This page is translated from the authoritative Chinese documentation. In case of any discrepancies, please refer to the [Chinese homepage](/) as the source of truth.
:::

## Architecture, Capability & Trust Boundaries

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Four-Layer Architecture & Admission Guard (Interactive diagram; pan / zoom / inspect)
    </span>
    <a href="/diagrams/four-tiers-architecture.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/four-tiers-architecture.html" width="100%" height="520px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

::: info Core Capability Boundaries (What Weftale Does / Does Not Do / `caps:*` & Extension Limits)
- **Large Plugin & Phase Capability Boundaries (15 Implemented + 1 Planned)**: Out of 16 architectural large plugins, 15 have `contract.ts` implementations (`runtime` ships 14, `editor` adds `Author` to reach 15; 11 have completed dual-host contract verification while `Platform`, `Battle`, `Growth`, and `Author` are In Progress under Phase 3). `Online` (Phase 5), full Save orphan GC (Phase 4), and full `Author` studio (Phase 6) are not yet implemented; download route and account settings remain disabled placeholders. See [Concept Map & Capability Boundaries](/en/concepts/#core-capability-boundaries) and [Plugins Summary](/en/plugins/).
- **Four-Tier Extension Capability Ceiling**: Third-party packages **cannot add new large plugins or mutate `closed` contracts**. Data Packs only populate `public` registries; Asset Packs only override non-SUI virtual paths; Small Plugins only register at `open` implementation positions and invoke read-only services; Mods only introduce revocable write edges on `open`/`trusted` slots. See [Four-Tier Extension Model](/en/concepts/four-tiers) and [Policy & Write Edges](/en/concepts/policy-and-writes).
- **Host Capability (`caps:*`) Boundaries & No-Handoff Rule**: The browser build is the functional baseline and Tauri only fills native gaps. Only `caps:raw-bytes` (T3, available) and `caps:fs-read` (T2, available) are active; `caps:net-fetch` (T2) is **currently unavailable**. Neither host hands capability objects to extension units (`createCap` throws; capabilities act strictly as authorization records proxied by the framework). See [Web & Tauri Platforms](/en/architecture/platform#capabilities-and-degradation).
- **Content Neutrality & Security-Critical UI Boundaries**: The repository ships zero commercial/third-party scripts, assets, or automated legacy migration scripts. `assets/sui/` is reserved (`GUARD_SECURE_UI_OVERRIDE`), trust/adjudication views and the stage compositor cannot be skinned, and skin JSON only applies allowlisted layout/style properties without behavioral scripts.
:::

::: warning Core Trust Boundaries (Guard ≠ General Code Sandbox)
Weftale strictly separates **same-realm declarative admission checks** from **cross-origin / cross-worker hard isolation boundaries**:

- **Same-Realm Boundary (Kernel / Large Plugins / Small Plugins / Mods)**: Except for isolated translators/codecs, admitted code units execute in the **same JavaScript realm**. RPM, the stateless `judge`, slot allowlists, and write-edge pruning enforce declarative contracts and post-load checks, **not a memory or prototype sandbox**—which is why `release` builds require valid Ed25519 signatures for code units. See [Architecture Overview · Same-Realm Boundaries](/en/architecture/#practical-realities-of-same-realm-execution).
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
- **Phase 3 (In Progress)**: Gameplay, Content & Shell UI (`Battle`, `Platform`, `Explore`, `Growth`, `Collection`, `Extra`)
- **Phase 4–6 (Planned)**: Advanced Save GC & Platform Adaptation (Phase 4), `Online` Operations (Phase 5), Full `Author` Studio (Phase 6)

For detailed exit criteria and dual-host regression records, see [Phases Overview](/en/phases/) and [Current Status & Tests](/en/phases/status).
:::

## Documentation Guide

::: tip Quick Navigation by Role & Goal
- **First-Time Users**: Start with [Quick Start](/en/guide/) to run the dual-origin (`5173` / `5174`) dev server, then review [Web & Tauri Platforms](/en/architecture/platform) and [Troubleshooting](/en/guide/troubleshooting).
- **Reviewing Capability & Trust Boundaries**: Read [Concept Map & Capability Boundaries](/en/concepts/), [Trust Boundaries & Signatures](/en/concepts/trust), [Isolated Execution](/en/architecture/isolation), and [Loading Pipeline & Guard](/en/architecture/loader-guard).
- **Authoring Extension Packs**: Read [Four-Tier Extension Model](/en/concepts/four-tiers) and [Distribution & Packaging](/en/concepts/packaging), then check [Script IR](/en/concepts/ir), [Plugins Summary](/en/plugins/), and [Package Manifest](/en/reference/manifest).
- **Reading or Modifying Framework Code**: Enter via [Architecture Overview](/en/architecture/) and the [Engineering Source Guide (ZH)](/repo-guide/), then check [Changelog](/en/project/changelog).
:::
