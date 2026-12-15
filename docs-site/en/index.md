---
layout: home

hero:
  name: Weftale
  text: Visual Novel Framework
  tagline: Run the same story across modern web browsers and Tauri 2 desktop/mobile apps with out-of-the-box pack loading, offline play, and UI skinning.
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 5-Minute Quick Start
      link: /en/guide/
    - theme: alt
      text: Core Concepts
      link: /en/concepts/
    - theme: alt
      text: Web vs Native App
      link: /en/guide/platforms
    - theme: alt
      text: Developer Specs ↗
      link: https://docs.cbnv.me/weftale-spec/

features:
  - title: Ready Out of the Box
    details: Ships with an original playable short story requiring zero third-party assets, running consistently across Web, Windows, macOS, Linux, and Android.
  - title: Flexible Packs & Skins
    details: Import local directories or ZIP story packs, media/skin packs, and feature extensions with transparent confirmation prompts.
  - title: Offline Mode & Rich Saves
    details: Includes 20 manual slots, 10 rotating local auto-save slots, 6 quick-save slots (F5/F9), New Game+ inheritance, and offline startup.
  - title: Modular Five-Domain Split
    details: Standalone games trim away online, shop, or authoring modules at build time, while deep schemas and ADRs live in weftale-spec.
---

::: warning AI Translation Notice
This page is translated from the authoritative Chinese documentation. In case of discrepancies, please refer to the [Chinese homepage](/).
:::

## Run Locally in Five Minutes

```bash
# 1. Install dependencies (Node.js 24.x & Rust 1.82+ with wasm32-unknown-unknown)
pnpm install --frozen-lockfile

# 2. Launch the web preview (or use pnpm run dev:editor for authoring mode)
pnpm run dev

# 3. Launch the Tauri 2 desktop host (or pnpm run build:web for static web hosting)
pnpm tauri dev
```

No external assets are needed to try the framework: the bundled short sample *"A Belated Letter"* demonstrates dialogue, conditional branches, UI skinning, and save/load slots immediately. See [Requirements](/en/guide/requirements) and [Installation, Running & Building](/en/guide/install) for complete commands.

## Choose Your Reading Path

| Who You Are | What This Section Covers | Start Here |
| :--- | :--- | :--- |
| **Players & Evaluators** | Launch Web/Desktop builds, import local folders/ZIP packs, switch skins & controls, fix sound/port issues | [Quick Start](/en/guide/) · [First Run](/en/guide/first-run) · [FAQ](/en/guide/faq) |
| **Story & Art Creators** | Tell story packs, media packs, skin packs, and code extensions apart; understand trust confirmation dialogs | [Core Concepts](/en/concepts/) · [Packs & Extensions](/en/concepts/packs-and-extensions) · [Safety & Trust](/en/concepts/safety-and-trust) |
| **Release & QA Watchers** | Check implemented capabilities, verified OS coverage, changelog, and issue templates | [Current Status & Tests](/en/project/status) · [Changelog](/en/project/changelog) · [Feedback](/en/project/feedback) |
| **Framework & Plugin Engineers** | Read the five-domain ADRs, JSON Schemas, RPM, two-phase Guard, TOFU & asset/GC specs | [Weftale Specs & Contracts (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/) |

::: tip Two-Tier Documentation
This site (`weftale/docs-site`) focuses on **usage guides, plain-language concepts, and FAQs**. Deep engine contracts, schemas, cryptographic verification chains, and cross-repo ADRs are maintained in the standalone specification hub [`weftale-spec`](https://docs.cbnv.me/weftale-spec/).
:::
