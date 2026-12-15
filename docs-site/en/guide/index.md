---
title: "Quick Start"
description: "Get Weftale running in five minutes, understand what it does, explore the home UI, and follow the recommended reading path."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/) as the authoritative reference.
:::

# Quick Start

**Weftale** is a cross-platform visual novel (ADV) framework running across modern web browsers and desktop/mobile native hosts. It keeps engine features strictly separate from story content: zero third-party copyrighted content ships in the repository, while an original short demo *"A Belated Letter"* works immediately out of the box alongside local directory or ZIP pack importing.

## What Weftale Offers

| Dimension | Summary |
| :--- | :--- |
| **Play Anywhere** | Full core features run directly in standard browsers; optional Tauri 2 shell packages desktop and mobile native builds |
| **Extensible Packs** | Supports codeless story packs, media/language/UI skin packs, plus explicit-permission Plugins and Mods |
| **Offline & Save Richness** | Built-in 20 manual slots, 10 rotating local auto-save slots, 6 quick-save slots (`F5`/`F9`), New Game+, and offline cold starts |
| **Clean Architecture** | Studio authoring, extension shop, and optional server components are decoupled from standalone players |
| **Current Progress** | Core playback, staging/audio, saves/offline mode, studio tooling, and online client batches have verified contract passes; see [Current Status](/en/project/status) |

> Need JSON Schemas, internal loading states, or plugin developer specs? Head directly to the standalone contract site: [Weftale Specs & Contracts](https://docs.cbnv.me/weftale-spec/).

## Five-Minute Setup

::: tip Prerequisites
Install **Node.js 24.x**, `pnpm`, **Rust stable 1.82+**, and the `wasm32-unknown-unknown` target (even web builds compile the local archive/codec helper cleanly offline). Full details in [Requirements](/en/guide/requirements).
:::

```bash
cd weftale
pnpm install --frozen-lockfile
pnpm run dev
```

Once the terminal lists both the main shell (`http://localhost:5173/`) and the isolated confirmation frame (`5174`), open **`http://localhost:5173/`** in your browser.

Click **"Enter Chapter"** on *"A Belated Letter: Crossroads"* to test dialogue, branching choices, flags, skins, and save/load immediately. To launch with the authoring workspace included, run `pnpm run dev:editor` and open `editor.html`.

::: warning Why Port 5174 Exists
`http://localhost:5174/` hosts the isolated confirmation frame embedded safely by the main app whenever you approve third-party packs or manage trusted publishers. **Do not open it as your main entry URL**, though both ports must run during development. Learn why in [Trust Prompts & Safety Basics](/en/concepts/safety-and-trust).
:::

Optionally verify types and local tests:

```bash
pnpm run typecheck
pnpm test
```

## Quick Tour of the Home Bar

| Button / Area | What It Does |
| :--- | :--- |
| **Chapter Catalog** | Lists loaded playable chapters and lets you jump straight into the story |
| **Offline Import** | Pick a local folder or `.zip` package to load stories, skins, or extensions |
| **Offline Translation** | Convert supported external formats into standard loadable story/asset packs |
| **Trust Management** | Inspect or clear previously approved third-party publisher keys |
| **Settings** | Adjust volumes, text speed, light/dark themes, skins, controls/gamepad, and save storage |
| **Routes / Online Hub / Gacha / Store** | Unlock when an `Online` plugin is active; safely grayed out and zero-traffic in offline mode |

Walk through every screen in [First Run Walkthrough](/en/guide/first-run).

## Recommended Next Steps

| Your Goal | Follow This Path |
| :--- | :--- |
| **Install toolchain or package a release build** | [Requirements](/en/guide/requirements) → [Install, Run & Build](/en/guide/install) → [Web vs Native App](/en/guide/platforms) |
| **Try the app and import your own packs** | [First Run](/en/guide/first-run) → [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) → [Trust & Safety Basics](/en/concepts/safety-and-trust) |
| **Diagnose errors, ports, or silent audio** | [Troubleshooting](/en/guide/troubleshooting) → [FAQ](/en/guide/faq) |
| **Read wire protocols, schemas & ADRs** | [Weftale Specs & Contracts](https://docs.cbnv.me/weftale-spec/) |
