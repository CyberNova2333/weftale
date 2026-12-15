<p align="center">
  <img src="public/brand/weftale.png" alt="Weftale" width="96" />
</p>

<h1 align="center">Weftale</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPLv3-blue.svg" alt="License: AGPLv3" /></a>
  <a href="https://docs.cbnv.me/weftale/en/"><img src="https://img.shields.io/badge/Docs-docs.cbnv.me-0ea5e9.svg" alt="Docs" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> | <strong>English</strong>
</p>

<p align="center">
  <a href="https://docs.cbnv.me/weftale/en/">Documentation Site</a> · <a href="repo-docs/README.md">Engineering Guide (ZH)</a> · <a href="#quick-start">Quick Start</a>
</p>

Weftale is an isomorphic ADV (visual novel) framework built on the **Cordis 4** plugin kernel, running the same TypeScript core across modern browsers and **Tauri 2** native hosts with **PixiJS 8** and WebAudio presentation. Its root plugin collection is sealed at build time, while third parties extend stories, assets, and mechanics via a four-tier unit model.

## Core Capabilities & Runtime Flow

- **Build-Sealed Root Plugin Manifest (RPM)**: All 16 architectural root plugins implement `contract.ts` (`15` in `runtime`, `16` including `Author` in `editor`), verified via JCS + SHA-256 within a 60-second boot deadline.
- **Four-Tier Units & Fail-Closed Guard**: Data packs, asset packs, plugins, and mods pass manifest shape validation, per-file SHA-256 and publisher signature inspection, and stateless `judge` checks before mounting into trimmed Cordis scopes.
- **Isolated Translation to Neutral IR v1**: External inputs decode inside isolated Web Workers and offline-compiled Rust/WASM (`acgcore`). Output defaults to an offline directory, with an optional current-session mode for loading individual packs. Ending the session or unloading its codec removes those outputs. Both modes use standard data/asset packs and ordinary admission.
- **Automatic Asset Variants**: Optional `.variants.json` sidecars select ordered variants by representation, language, and performance tier. Explicit variants take precedence; changes to candidates, rules, or language invalidate affected caches.
- **Offline play**: On the web, open the game online and check offline startup in the runtime information panel. Once ready, close all windows and reopen offline to play the built-in story or load a saved local pack. Select session-only directories or ZIPs again after restarting. The installed native app can start offline on its first launch.
- **Isomorphic Core & Split-Origin Trust**: Automated layering tests forbid Node, Tauri, or cross-plugin imports in `src/core/`; browsers separate shell (`5173`) and trust (`5174`) origins, while Tauri isolates trust via custom protocol origins.

## Capabilities & Explicit Non-Goals

| Area | What Weftale Delivers | Explicit Non-Goals & Hard Bounds |
| :--- | :--- | :--- |
| Large Plugins & Phases | All `16` `contract.ts` root plugins implemented (`15` runtime incl. `Online`, `16` editor incl. `Author`), covering full Save orphan GC, cloud save contracts / offline sync queue / `SaveBundle` interchange, 10 local auto-save slots and 6 quick-save slots, New Game+, the Phase 6 `Author` studio, and all 4 Phase 5 `Online` batches (account auth, hotfix distribution with RPM immutability guards, live-ops/mail/social, gacha, and host-isolated payments), sealed in `rpm.json` and SHA-256 verified within 60s | `Online` provides open client protocols and isolated vaults only without backend keys or live ops servers; third parties **cannot add root plugins** |
| Host Capabilities | Exposes `caps:raw-bytes` (T3) and `caps:fs-read` (T2) via host-proxied reads with SHA-256 snapshot checks | `caps:net-fetch` is **currently unavailable**; hosts **never hand raw capability handles** to extensions (`createCap` throws) |
| Admission & Trust Split | 7-step loader + ML-DSA-65 / SLH-DSA (legacy Ed25519 verification) + stateless `judge` with isolated trust origin (`5174` / Tauri origin) & TOFU consent | `release` builds reject unsigned code unconditionally; `assets/sui/` security-critical UI refuses custom overrides |
| Content & Migration | Isolated Worker + offline `acgcore` decode external inputs to neutral Script IR v1 alongside original sample story | Repositories bundle **zero** third-party assets/scripts and zero automatic legacy data migration scripts |

```mermaid
flowchart LR
  A["Input Sources & Packs (ZIP / Dir)"] --> B["Isolated Translation & Inspect (Worker / acgcore)"]
  B --> C["Stateless Guard Judge (allow / pending / reject)"]
  C --> D["Separate-Origin Trust UI (5174 / Tauri Origin)"]
  C --> E["Cordis Root Mount (15 runtime / 16 editor)"]
  E --> F["Presentation & Save Output (PixiJS 8 / Web / Tauri 2)"]
  D --> C
```

## Quick Start

Prerequisites: **Node.js 24.x**, `pnpm`, and **Rust 1.82+** (run `rustup target add wasm32-unknown-unknown` for offline `acgcore` WASM builds).

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

This starts the dual-origin web dev environment (`http://localhost:5173` shell + `http://localhost:5174` trust UI). Other workflows and build targets are indexed below:

| Mode / Target | Command | Reference |
| :--- | :--- | :--- |
| Editor target (16 root plugins incl. `Author`) | `pnpm run dev:editor` | Edit blocks and IR JSON side by side, preview a node live, or playtest from a graph or chapter entry. [Installation & Build](docs-site/en/guide/install.md) |
| Tauri 2 native host dev (incl. 9437 debug port) | `pnpm tauri dev` | [Web & Tauri Platforms](docs-site/en/guide/platforms.md) |
| Production web bundle with split HTTPS origins | `pnpm run build:web` | [Installation & Build](docs-site/en/guide/install.md) |
| Release build & marker scan | `pnpm run build:release` | Pair with `pnpm run scan:release -- dist/`, see [Troubleshooting](docs-site/en/guide/troubleshooting.md) |
| Typecheck & Contract Test Suites | `pnpm run test:node` | Pair with `pnpm run typecheck`, `test:web`, and `test:tauri` / `test:tauri:linux` to verify layering & dual-host contracts, see [Engineering Guide](repo-docs/README.md) |
| VitePress docs dev & static build (`5175`) | `pnpm --dir docs-site run docs:dev` | [Docs Site Guide](docs-site/README.md) |

## Pre-Adoption FAQ

### Why does web-only development still require Rust and `wasm32-unknown-unknown`?

Vite compiles the `acgcore` crate offline into WebAssembly during builds so the browser translation worker can parse archives locally without external compilation services.

### Can third-party packs register new root plugins or suppress trust dialogs?

No. Root plugins are sealed into `rpm.json` at build time, and external units pass signature/hash inspection, stateless guard rules, and separate-origin user approval with fail-closed rollback on errors.

### Why does runtime have 15 plugins while editor has 16?

All 16 large plugins in the architecture now have `contract.ts` definitions and concrete implementations: `runtime` ships `15` root plugins (including completed `Online`), while `editor` includes `Author` to reach `16`.

### Does this repository bundle third-party scripts, assets, or automatic legacy migration?

No. Only framework code and minimal original fixtures are hosted here; legacy directories remain untouched without migration, and users bear compliance responsibility for external input sources.

## Reading Paths

Documentation separates surface user guides (`docs-site/`), the standalone protocol and contract specification (`weftale-spec`), and source-grounded engineering internals (`repo-docs/`):

| Goal | Surface Docs (`docs-site/`) & Spec Site | Engineering Docs (`repo-docs/`, ZH) |
| :--- | :--- | :--- |
| Configure toolchain, launch Web/Tauri, debug builds | [Getting Started](docs-site/en/guide/index.md) · [Platform Matrix](docs-site/en/guide/platforms.md) · [Troubleshooting](docs-site/en/guide/troubleshooting.md) | [Docs Site Maintenance](docs-site/README.md) |
| Learn packs, extensions, safety & core glossary | [Core Concepts](docs-site/en/concepts/index.md) · [Packs & Extensions](docs-site/en/concepts/packs-and-extensions.md) · [Safety & Trust](docs-site/en/concepts/safety-and-trust.md) | [Glossary](repo-docs/glossary.md) |
| Read underlying protocols, schemas, vectors & ADRs | [`weftale-spec` Specification Site](https://docs.cbnv.me/weftale-spec/) | — |
| Trace startup checks, 60s deadline & control handoff | [`weftale-spec` Boot & Loader Specs](https://docs.cbnv.me/weftale-spec/) | [Engineering Guide](repo-docs/README.md) · [One Real Run](repo-docs/walkthroughs/one-real-run.md) |
| Locate kernel, host, trust & layering test modules | [Feature Status](docs-site/en/project/status.md) · [Docs Home](docs-site/en/index.md) | [Code Map](repo-docs/code-map.md) · [RPM & Boot](repo-docs/modules/rpm-and-boot.md) · [Loader & Guard](repo-docs/modules/loader-and-guard.md) |
| Review changelog, contribution guide & source ledger | [Changelog](docs-site/en/project/changelog.md) · [About & Contributing](docs-site/en/project/about.md) | [Source Evidence](repo-docs/references/source-evidence.md) · [Sync Log](repo-docs/change-log.md) |

## License & Acknowledgements

**Separate documentation licensing:** Original documentation content included in the official documentation site for which CyberNova holds the necessary rights is additionally licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), for publication through the [central documentation site](https://docs.cbnv.me/weftale/). This non-exclusive grant does not extend to software code, third-party materials, or separately licensed assets and does not revoke or restrict any existing license. See [ASSETS_LICENSES.md](ASSETS_LICENSES.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for scope and contribution requirements.

- Framework source code and original Weftale branding are licensed under **[GNU Affero General Public License v3.0](LICENSE)**; full license notices and disclosure rules live in [License Notice](docs-site/en/project/license.md), [Contributing](CONTRIBUTING.md), and [Security Policy](SECURITY.md).
- [Runtime third-party notices](public/licenses/runtime-dependencies.txt) accompany the runtime, editor and trust page.
- Core ecosystem acknowledgements: [Cordis](https://github.com/cordisjs/cordis), [Tauri](https://tauri.app/), [PixiJS](https://pixijs.com/), `@noble/ed25519`, `@noble/post-quantum`, `miniz_oxide`, `Anime.js`, and bundled open fonts (IBM Plex Sans & JetBrains Mono).
- Independent open-source framework with no affiliation to any commercial game or title.

- **Additional Terms & Assets**: Pursuant to Section 7 of GNU AGPLv3, Covered Material is governed by [`LICENSE-ADDITIONAL_TERMS-zh-CN.md`](LICENSE-ADDITIONAL_TERMS-zh-CN.md) (English reference translation: [`LICENSE-ADDITIONAL_TERMS-en.md`](LICENSE-ADDITIONAL_TERMS-en.md); the Simplified Chinese Full Text prevails), setting forth provenance, modification marking, anti-impersonation, conditional permissive-extension exemptions, and project identifier boundaries; engineering guidance is provided in [`IMPLEMENTATION-GUIDE.zh-en.md`](IMPLEMENTATION-GUIDE.zh-en.md), and the unified four-section manifest of human authors, AI assistants, upstream/third-party code, and independent artwork, fonts, and project identifiers is maintained in [`ASSETS_LICENSES.md`](ASSETS_LICENSES.md). Authorization for additional requirements and for Sections 9.5–9.6 additional permissions is verified separately per copyright holder; third-party or upstream materials remain governed by their existing valid licenses.
