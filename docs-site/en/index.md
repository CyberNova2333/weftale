---
layout: home

hero:
  name: Weftale
  text: Weftale · Universal ADV Framework
  tagline: Powered by Cordis plugin kernel, running isomorphically between modern browsers and Tauri 2 native hosts.
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 1. Getting Started
      link: /en/guide/
    - theme: alt
      text: 2. Contracts & Extensions
      link: /en/concepts/
    - theme: alt
      text: 3. Architecture & Internals
      link: /en/architecture/

features:
  - title: Cordis as the Sole Channel
    details: Root plugins never statically import each other; capabilities flow through ctx.provide and inject with revocable extension hooks.
  - title: Four-Tier Extension Model
    details: Data packs, asset packs, plugins, and mods are classified by code presence and write edges, audited by stateless fail-closed judge rules.
  - title: Compile-Time Sealed RPM
    details: 15 implemented root plugins (14 in runtime, 15 including Author in editor; Online planned) are hash-locked in the Root Plugin Manifest at build time.
  - title: Isolated Translation & Neutral IR
    details: External story scripts and archives decode inside sandboxed Web Workers and Rust/WASM (acgcore) into neutral Script IR v1.
  - title: Browser & Tauri Isomorphism
    details: Core layers rely strictly on browser APIs enforced by automated static layering tests; host selection lives solely under src/boot/.
  - title: Separate-Origin Trust Channel
    details: Ed25519 manifest signatures and a dedicated trust origin (5174 dev / 5173 shell, or Tauri custom origins) isolate user trust storage from extensions.
---

::: warning AI Translation Notice
This site is the synchronized English companion to the primary Chinese documentation ([中文文档首页](/)). When exact contract wording matters, refer to repository source code, contract tests, and the primary Chinese pages.
:::

## What Is Weftale

Weftale is an isomorphic framework engineered for visual novel (ADV) runtimes, spanning script playback, PixiJS staging, WebAudio mixing, typography, save slots, and extensible gameplay systems. Its structural boundaries are enforced by build tools, runtime guards, and automated tests:

- **Fixed set of root plugins**: third parties author four tiers of extension units against slots and registries rather than injecting new root plugins;
- **Browser as baseline**: Tauri 2 adds native handle-based pack reading, atomic staging, app-data trust storage, and Android back routing without changing core APIs;
- **Fail-closed startup and loading**: manifest mismatches, unverified hashes, or exceeding the 60-second boot deadline roll back in reverse order.

## Quick Entry by Goal (Four Progressive Stages)

| Your Goal | Stage | Direct Entry Points |
| :--- | :--- | :--- |
| **Run or deploy locally** (Web dev ports, production origins, Tauri build) | `1. Getting Started & Deployment` | [Quick Start](/en/guide/) · [Installation & Build](/en/guide/install) · [Platform Matrix](/en/architecture/platform) · [Troubleshooting](/en/guide/troubleshooting) |
| **Build packs, plugins, or mods** (`pack.json`, Script IR, API contracts) | `2. Contracts & Extensions` | [Four-Tier Model](/en/concepts/four-tiers) · [Large Plugins Summary](/en/plugins/) · [IR v1 Schema](/en/reference/ir-schema) · [Error Codes](/en/reference/error-codes) |
| **Inspect kernel internals & boot chain** (RPM, loader, trust origin isolation) | `3. Architecture & Internals` | [Architecture Overview](/en/architecture/) · [RPM Internals](/en/architecture/rpm) · [Loader & Guard](/en/architecture/loader-guard) · [Source Guide (ZH)](/repo-guide/) |
| **Track roadmap, ADRs & breaking shifts** (Phase gates, decisions, changelog) | `4. Changelog & Migration` | [Current Status & Tests](/en/phases/status) · [Architecture Decisions](/en/reference/decisions) · [Changelog](/en/project/changelog) · [Contributing](/en/project/contributing) |

## Default Quick Start & Run Modes

With Node.js 24.x, `pnpm`, and Rust 1.82+ (`wasm32-unknown-unknown` target installed), launch the dual-origin Web dev server (`5173` shell + `5174` trust page):

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

| Mode / Target | Command | Reference |
| :--- | :--- | :--- |
| Editor build target (15 root plugins including `Author`) | `pnpm run dev:editor` | [Installation & Build](/en/guide/install) |
| Tauri 2 native host dev (with debug CDP port 9437) | `pnpm tauri dev` | [Web & Tauri Platforms](/en/architecture/platform) |
| Production web bundle with split HTTPS origins | `pnpm run build:web` | [Installation · Web Build](/en/guide/install) |
| Release artifact scan & Node unit suite | `pnpm run scan:release -- dist/` / `pnpm run test:node` | [Current Status & Tests](/en/phases/status) |

## Roadmap Snapshot

| Phase | Scope | Large Plugins Covered | Status |
| :--- | :--- | :--- | :---: |
| **Phase 0** | Kernel & Core Contracts | Kernel, Platform | Completed |
| **Phase 1** | Translation Layer & Script Playback | Translate, ScriptPlay, Asset, Save, Text, Author | Completed |
| **Phase 2** | Staging & Audio Pipeline | Stage, Audio, Asset, Text, ScriptPlay | Completed |
| **Phase 3** | Gameplay, Content & Shell Skins | Battle, Platform, Explore, Growth, Collection, Extra | In Progress |
| **Phase 4** | Progression & Host Adaptation | Save (Full Orphan GC), Platform | Planned |
| **Phase 5** | Online & Live Operations | Online (no `contract.ts` yet) | Planned |
| **Phase 6** | Full Authoring Studio | Author (Full Studio UI) | Planned |

See [Phases Overview](/en/phases/) and [Current Status & Tests](/en/phases/status) for exit criteria and test records.
