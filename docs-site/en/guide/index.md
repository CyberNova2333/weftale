---
title: "Quick Start"
description: "Run Weftale in five minutes, understand project positioning, environment requirements, and recommended documentation reading order."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/index) as the authoritative reference.
:::

# Quick Start

Weftale is a universal framework engineered for Visual Novel (ADV) content: script playback, stage presentation, audio mixing, text typography, save state management, as well as gameplay, online services, and authoring tools. It strictly decouples "framework capabilities" from "concrete content": the framework core only recognizes internal protocols, while external inputs are first converted through an isolated translation layer; extension units load across a four-tier model, subject to admission checks and trust adjudications at load time.

This page answers three main questions: what this is, what is required, and how to get it running within five minutes. For comprehensive environment instructions, see [Requirements](/en/guide/requirements); for the complete command inventory, consult [Installation & Build](/en/guide/install).

## What is Weftale

| Dimension | Description |
| :--- | :--- |
| Positioning | Universal ADV runtime and extension ecosystem, uncoupled from any specific input source |
| Kernel | Cordis plugin kernel; Large Plugins communicate exclusively via `ctx` |
| Runtime | Pure browser serves as the functional baseline; Tauri 2 host complements differences beyond browser capabilities |
| Extension Units | Four tiers: Data Packs, Asset Packs, Plugins, and Mods, unified under admission checks at load time |
| Content Policy | Repository contains zero third-party content; built-in original sample "A Belated Letter" provides a complete walkthrough of core workflows |
| Current Phase | Phase 0, Phase 1, Phase 2, Phase 3, Phase 5 (all 4 `Online` batches), and Phase 6 (`Author` all 4 batches) completed; Phase 4 In Progress (`DB_VERSION = 5` auto/quick slots, orphan GC, cloud save contracts/sync/3-way conflicts/cross-host `SaveBundle` interchange/cloud tombstone propagation, control-level skinning, 6 multi-touch gestures, `input:scheme@1`/`host:backend@1`, and Windows/Android/Linux/macOS native verification landed; physical controller/touchscreen feel and iOS/WebGL-Mac hardware checks pending) |

The most fundamental architectural tradeoff of the framework is "Large Plugins immutably sealed, Small Plugins swappable": the collection of Large Plugins is fixed at build time by the Root Plugin Manifest (RPM), with manifest and entry hashes validated during startup; third parties cannot inject new Large Plugins and can only extend capabilities via Data Packs, Asset Packs, Plugins, and Mods. For details, see [Root Plugin Manifest (RPM)](/en/architecture/rpm) and [Large & Small Plugins](/en/architecture/large-plugins).

## Capabilities & Explicit Limits

| Dimension | What Weftale Delivers | Explicit Non-Goals & Hard Bounds |
| :--- | :--- | :--- |
| Kernel & RPM | 16 implemented root plugins (`15` in `runtime`, `16` in `editor` with `Author`) verified via JCS + SHA-256 within 60s | Third-party units cannot register new large plugins or modify `closed` contracts; no cross-plugin static imports |
| Four-Tier Units & Caps | Data Packs / Asset Packs / Plugins / Mods via 7-step loader + stateless `judge`; provides `caps:raw-bytes` and `caps:fs-read` | `caps:net-fetch` stays **unavailable** to isolated units (network I/O uses `online@1` isolated channels); the `Author` studio ships in editor builds only, and hosts never hand out raw capability handles |
| Isolation & Trust Origin | Worker + `acgcore` sandboxed codec translation; split Web origins (`5173` shell / `5174` trust) and Tauri `64 MiB` chunk guard | Blocks `assets/sui/` overrides; `release` rejects unsigned code unconditionally; bundles zero external assets or legacy auto-migration |

> Want interactive schemas, slot rules, `pack.json` specs, and guard reason codes? Jump directly to the [API & Component Reference](/en/api-reference/).

## Running in Five Minutes

::: tip Prerequisites
Requires Node.js 24.x, Rust stable 1.82 or higher, and the `wasm32-unknown-unknown` target installed for Rust. Missing any of these will cause initial builds after `pnpm install` to fail. For complete prerequisites, see [Requirements](/en/guide/requirements).
:::

```bash
cd weftale
pnpm install
pnpm run dev
```

The development server launches two distinct origins simultaneously. The terminal should display output similar to:

```text
Shell: http://localhost:5173/   Trust Origin: http://localhost:5174/
```

Open `http://localhost:5173/`. During the bootstrap phase, the UI will sequentially indicate "Verifying artifacts", "Loading root plugins", and finally transition to "Framework Ready". The built-in sample "A Belated Letter" loads automatically, requiring no external assets or scripts.

Click "Enter Chapter" on the chapter card "A Belated Letter: Crossroads" to start script playback; upon finishing this chapter, "A Belated Letter: Chimes" continues automatically. The first run also automatically applies the built-in default skin. For detailed walkthroughs of the initial interface and loading pipeline, see [First Run](/en/guide/first-run).

::: warning 5174 is Not a Second Application
`http://localhost:5174/` is an isolated-origin trust page. It is embedded by the shell via iframe and displayed only when user adjudication is required or trust management is opened; opening it directly will not launch the application, nor should it be treated as a development entrypoint.
:::

To verify environment completeness beforehand, you can execute two read-only check commands:

```bash
pnpm run typecheck
pnpm test
```

`typecheck` produces no output upon success; `pnpm test` runs both Node and browser test projects. Browser-specific test cases are skipped under the Node project, so seeing "skipped" does not denote failure. For test explanations, see [Installation & Build](/en/guide/install).

## Interface Orientation After Launch

| UI Element | Location | Purpose |
| :--- | :--- | :--- |
| Startup Phase Card | Top of main area | Displays status and reason codes for artifact verification, plugin loading, readiness, or startup refusal |
| Chapter Catalog | Main area of home view | Lists currently registered script chapters; unplayable chapters are labeled "Locked" |
| "Offline Import" | Top navigation bar | Select a package directory or ZIP archive to load external extension units |
| "Offline Translation" | Top navigation bar | Opens offline translation task board to convert input sources into data and asset packs |
| "Trust Management" | Top navigation bar | Opens trust page revocation view to inspect and clear stored publisher keys |
| "Logs" | Top navigation bar | Inspects loading results, rejection reasons, and runtime telemetry, retaining up to the last 300 entries |
| Loaded Units List | Bottom of main area | Displays loaded unit names, IDs, versions, and tiers, along with an "Uninstall" action |
| Standalone Settings | Quick entry on home view | Adjusts audio, typography, themes, UI scaling, skins, and UI implementations; back action returns to home |
| Settings Drawer | Inside playback view | Shares 5-channel audio volumes, CPS text speed, auto-wait duration, and fast-forward skip policy with standalone settings |

Top bar controls include Route, Online Hub, Gacha, and Store capsules, alongside unlocked "Download Routes" and "Account" tabs in standalone Settings (dual-origin web separation keeps credentials isolated, while offline or unconfigured sessions issue zero network requests). The home view, standalone settings, and script playback are driven by a unified navigation stack; entering standalone settings temporarily hides shell runtime telemetry, phase cards, and unit lists, restoring them upon return. For more interface details, see [First Run](/en/guide/first-run).

## Current Roadmap Progress

Status values strictly follow: `Completed / Testing / In Progress / Planned`. "Completed" signifies that automated contract tests pass across both web and host runtimes.

| Phase | Goal | Status |
| :--- | :--- | :---: |
| Phase 0 | Kernel & Contracts | Completed |
| Phase 1 | Translation Layer & Script Playback | Completed |
| Phase 2 | Staging & Audio | Completed |
| Phase 3 | Gameplay & Content | Completed |
| Phase 4 | Advanced Progression & Platform Adaptation | In Progress |
| Phase 5 | Online Services & Operations | Completed |
| Phase 6 | Authoring Tools & Studio | Completed |

For phase scope and exit criteria, see [Phases Overview](/en/phases/) and [Current Status & Tests](/en/phases/status). Passing individual tests is not treated as aggregate acceptance.

## What to Read Next

| Your Goal | Recommended Order |
| :--- | :--- |
| Get local environment running | [Requirements](/en/guide/requirements) → [Installation & Build](/en/guide/install) → [First Run](/en/guide/first-run) |
| Determine extension tier | [Concept Map](/en/concepts/) → [Four-Tier Extension Model](/en/concepts/four-tiers) → [Policy & Write Edges](/en/concepts/policy-and-writes) |
| Author loadable packages | [Packages & Structure](/en/concepts/packaging) → [Package Manifest](/en/reference/manifest) → [Error Reason Codes](/en/reference/error-codes) |
| Read or modify framework code | [Architecture Overview](/en/architecture/) → [Large & Small Plugins](/en/architecture/large-plugins) → [Large Plugins Summary](/en/plugins/) → [Interface Naming Conventions](/en/architecture/naming) |
| Understand trust and signatures | [Trust & Signatures](/en/concepts/trust) → [Loading Pipeline & Guard](/en/architecture/loader-guard) → [Error Reason Codes](/en/reference/error-codes) |
| Contribute to project | [Contributing](/en/project/contributing) → [Feedback](/en/project/feedback) |

### Recommended Complete Pathways

```text
First Time Here
  /en/guide/requirements
    -> /en/guide/install
    -> /en/guide/first-run
    -> /en/concepts/four-tiers
    -> /en/concepts/packaging

Preparing to Author Extensions
  /en/concepts/policy-and-writes
    -> /en/concepts/slots
    -> /en/reference/manifest
    -> /en/architecture/loader-guard
    -> /en/reference/error-codes

Preparing to Read Code
  /en/architecture/
    -> /en/architecture/rpm
    -> /en/plugins/kernel
    -> /en/plugins/scriptplay
    -> /en/plugins/asset
```

## Four Core Conventions to Keep in Mind

- **Status terms have strict, immutable definitions.** "Completed" does not mean "code is written", but that contract tests pass across both web and host runtimes; other phases may only be marked "Testing", "In Progress", or "Planned".
- **Repository contains zero third-party content.** Third-party scripts, images, audio, and distribution archives are never committed; test fixtures exclusively use self-authored minimal synthetic datasets. External content is selected and loaded locally by the user.
- **Web browser is the universal baseline.** The core framework relies exclusively on standard web browser capabilities; host differences reside strictly in `src/host/` and `src-tauri/`. Web runtime behavior is never a degraded subset of the desktop build.
- **Write edges are structural flow constraints, not security sandboxes.** Plugins and Mods run in the same JavaScript realm as the framework without technical isolation; only load extension units whose code you completely trust to execute.

## Troubleshooting Quick Links

| Symptom | Primary Reference |
| :--- | :--- |
| Port conflict, dependency install failure, missing wasm32 target | [Troubleshooting](/en/guide/troubleshooting) |
| Load rejected, why adjudication prompt is triggered | [FAQ](/en/guide/faq), [Error Reason Codes](/en/reference/error-codes) |
| Unclear terminology | [Glossary](/en/reference/glossary) |
| Verify current implementation boundaries | [Current Status & Tests](/en/phases/status) |

When documentation and code diverge, code and automated contract tests serve as truth; reports pointing out discrepancies and reproduction steps are welcome via [Feedback Channels](/en/project/feedback).
