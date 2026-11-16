---
layout: home

hero:
  name: Weftale
  text: Weftale · Universal ADV Framework
  tagline: Powered by Cordis plugin kernel, the exact same codebase runs isomorphically in browsers and Tauri 2 hosts.
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: Quick Start
      link: /en/guide/
    - theme: alt
      text: Architecture Overview
      link: /en/architecture/
    - theme: alt
      text: Plugins Reference
      link: /en/plugins/

features:
  - title: Cordis as the Sole Channel
    details: Large plugins never import each other or pass private closures; capabilities are provided and injected via ctx.provide and inject.
  - title: Four-Tier Extension Model
    details: Data packs, asset packs, plugins, and mods strictly differentiated by code presence and write edges; deletion test determines boundary.
  - title: Compile-Time Pinned RPM
    details: 15 implemented large plugins (14 runtime + Author in editor; Online planned) are sealed in the Root Plugin Manifest at build time and verified within 60s of boot.
  - title: Isolated Translation Layer
    details: External script formats and assets are decoded inside sandboxed Web Workers and Rust/WASM (acgcore) into neutral IR v1 before entering the framework core.
  - title: Browser & Tauri Isomorphism
    details: Core framework relies solely on standard browser capabilities; host differences reside exclusively in src/host/ and src-tauri/.
  - title: Explicit Trust & TOFU
    details: Ed25519 manifest signatures, monotonic version counters against rollback, isolated trust pages (5174 vs 5173 shell in dev), and user-facing authorization gates.
---

::: warning AI Translation Notice
This site and documentation have been translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/) as the authoritative source.
:::

## What is Weftale

Weftale is a universal framework engineered for Visual Novel (ADV) content: script playback, PixiJS stage presentation, audio mixing, text typography, save state management, as well as gameplay, exploration, progression, collection, and subsequent phases for online services and authoring tools.

Its core tradeoffs are encoded directly into its architecture, rather than marketing slogans:

- **Core functionality resides in immutable Large Plugins**, while concrete implementations are provided by swappable Small Plugins;
- **Extension units span four strict tiers**, validated at load time through admission checks, signature verification, and write edge audit;
- **Input sources are decoupled from framework internals**, handled exclusively within an isolated translation layer;
- **The web browser represents the universal baseline**, with the Tauri host providing native desktop and Android enhancements.

## Quick Start

```bash
# 1. Install dependencies (Node.js 24.x + Rust 1.82+ with wasm32-unknown-unknown target)
pnpm install --frozen-lockfile

# 2. Launch dual-origin web development server (5173 shell / 5174 trust; or pnpm run dev:editor)
pnpm run dev

# 3. Build and launch Tauri 2 native host (or pnpm run build:web for web release bundle)
pnpm tauri dev
```

For complete dependency prerequisites and target platforms, refer to [Requirements](/en/guide/requirements) and [Installation & Build](/en/guide/install).

## Current Roadmap Progress

Status strictly follows: `Completed / Testing / In Progress / Planned`. "Completed" signifies that automated contract tests pass across both web and host runtimes.

| Phase | Goal | Covered Large Plugins | Status |
| :--- | :--- | :--- | :---: |
| **Phase 0** | Kernel & Contracts | Kernel, Platform | Completed |
| **Phase 1** | Translation Layer & Script Playback | Translate, ScriptPlay, Asset, Save, Text, Author | Completed |
| **Phase 2** | Staging & Audio | Stage, Audio, Asset, Text, ScriptPlay | Completed |
| **Phase 3** | Gameplay, Content & UI | Battle, Platform, Explore, Growth, Collection, Extra | In Progress |
| **Phase 4** | Advanced Progression & Platforms | Save, Platform | Planned |
| **Phase 5** | Online Services | Online | Planned |
| **Phase 6** | Authoring Tools & Studio | Author | Planned |

See [Phases Overview](/en/phases/) for scope and exit criteria, and [Current Status & Tests](/en/phases/status) for verifiable test evidence.

## Documentation Guide

::: tip Choose Your Entrypoint
- **First time here**: Start with [Quick Start](/en/guide/) to run Weftale locally, then check [Web & Tauri Platforms](/en/architecture/platform) and [Troubleshooting](/en/guide/troubleshooting).
- **Authoring extension packs**: Read [Four-Tier Extension Model](/en/concepts/four-tiers) and [Packages & Structure](/en/concepts/packaging), followed by [Script IR](/en/concepts/ir), [Large Plugins Summary](/en/plugins/), and [Package Manifest](/en/reference/manifest).
- **Inspecting or modifying framework source code**: Enter from [Architecture Overview](/en/architecture/) and the [Engineering Source Guide (ZH)](/repo-guide/), and consult [Interface Naming Conventions](/en/architecture/naming).
- **Security, trust, and release evolution**: Jump directly to [Trust & Signatures](/en/concepts/trust), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Architecture Decisions](/en/reference/decisions), and [Changelog](/en/project/changelog).
:::

## Baseline & Quality Standard

Documentation reflects verified behavior against committed tests. When documentation and code diverge, code and automated contract tests serve as truth. Please report any discrepancies via the [Feedback Channels](/en/project/feedback).
