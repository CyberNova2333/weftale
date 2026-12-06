---
title: Phases Overview
description: Roadmap for Weftale Phases 0–6 covering goals, covered large plugins, implementation status, and exit criteria.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/index) as the authoritative reference.
:::

# Phases Overview

The framework advances strictly in order across Phases 0–6. Phase progression represents **delivery dependencies**, not calendar promises: subsequent phases gain reliable integration surfaces only when deliverables of prior phases have stabilized. Each phase concludes through a set of **verifiable exit criteria**, rather than merely "finishing code".

Status strictly follows four values: **Completed / Testing / In Progress / Planned**. "Completed" carries a rigorous definition: automated contract tests pass across both Web and host runtimes, and all exit criteria for the phase have been verified item by item. Passing individual tests or passing on only one host does not qualify as "Completed".

## Phases at a Glance

| Phase | Goal | Covered Large Plugins | Status | Exit Criteria Summary | Details |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **Phase 0** | Kernel & Contracts: Minimal loadable, rejectable, and auditable closed loop | Kernel, Platform | Completed | Rejection test matrix all green; empty data pack, empty asset pack, plugin, mod all loadable; `closed` writes rejected; clean unload without residue; Web and host isomorphic; release artifacts free of dev mount symbols | [Phase 0](/en/phases/phase-0) |
| **Phase 1** | Translation Layer & Script Playback: Transform external inputs into executable generic content | Translate, ScriptPlay, Asset, Save, Text, Author | Completed | Play through branching sample script and reload save state to return to branch point; translation outputs persist as data packs and asset packs; isolated translation aborts cleanly on budget exceedance; replacing dialogue box implementation slot alters appearance without triggering Mod audit | [Phase 1](/en/phases/phase-1) |
| **Phase 2** | Staging & Audio: Complete presentation layer and asset pipeline | Asset, Stage, Audio, ScriptPlay, Text | Completed | Complete chapter with voiceover, character sprites, transitions, and multi-language; image and Live2D swappable and both implemented as plugins; assets fully swappable by asset packs; Mod can mutate staging mechanisms with audit rollback | [Phase 2](/en/phases/phase-2) |
| **Phase 3** | Gameplay & Content: From readable to playable, providing navigation and skinning containers | Battle, Explore, Growth, Collection, Extra, Platform | Completed | Battles play through completely with idempotent reward claiming; third-party sub-plugins mount to `gameplay:module@1`; Mod can replace damage formulas with audit compliance; maps, progression, compendiums/shops, and navigation/skins pass dual-end contracts | [Phase 3](/en/phases/phase-3) |
| **Phase 4** | Progression & Platform Adaptation | Save, Platform | In Progress | Full orphan GC (`boot:settled`, configurable thresholds & dismissible prompts), cloud save host contracts / offline sync queue / 3-way conflict resolution / cross-host `SaveBundle` interchange / cloud orphan deletion propagation, `DB_VERSION = 5` auto/quick save slots (`auto-01`–`auto-10`, `quick-01`–`quick-06`), `host:backend@1` persistence, story input via `input:route` (with six multi-touch gestures) & `input:scheme@1`, full gameplay control-level skinning, Linux WebDriver automation, and Windows/Android/macOS native verification landed; built-in stage shake follows quality tier and system reduced-motion preference; application-wide offline mode verified across Web and all 4 native hosts. Physical controller feel, physical Android touchscreens, historical macOS Pixi WebGL reruns, and iOS device testing remain pending | [Phase 4–6](/en/phases/phase-4-6) |
| **Phase 5** | Online & Live Operations | Online | Completed | All 4 batches of `online@1` foundation, open REST/JSON v1 protocol (36 endpoints / 32 errors), 17 `Callers::TrustFrame`-restricted `host.online.*` routes, `account:auth`, `update:hotfix` (large-plugin/RPM immutability & remote signing-list sync), `liveops:*`, `social:*`, `gacha:*` (`gacha:resolve-pool`, `gacha:rng@1`), `payment:*` (`payment:provider@1` + Rust loopback / trust-origin HMAC-SHA256 verification without mutating local Save), and Online/Gacha/Store/Settings UI passed 24/24 shared contracts across Web & 4 native hosts | [Phase 4–6](/en/phases/phase-4-6) |
| **Phase 6** | Authoring & Studio | Author | Completed | All 4 authoring batches—bidirectional categorized snapping blocks/JSON editor, node preview & full-graph/project playtest, isolated command/hook loading, post-quantum command workshop (ML-DSA-65 default, SLH-DSA-SHA2-192s fallback, historical Ed25519 verification retained), media/localization/control-level skin workspaces, `ops:console`, `telemetry:sink`, and multi-graph/chapter `bundle` project export/re-import—passed browser and 4-host native verification; Author ships in editor builds only, and emitted packs load without runtime code changes | [Phase 4–6](/en/phases/phase-4-6) |

## Dependency Order

<DiagramFrame
  src="/diagrams/phases-roadmap.html"
  title="Weftale Phase 0–6 Delivery Dependencies (Interactive Diagram)"
  aspect="930 / 326"
  new-tab-label="Open Fullscreen ↗"
/>

Phase 5 completion covers framework protocols, host bridges, and client workflows. Real online operation still requires compatible servers and payment providers; missing required capabilities fail explicitly. Phase 6 Author ships only in the separate `editor` build. Completion markers do not claim pending hardware acceptance or production-service integration is finished.

Dependencies represent **functional prerequisites**, not serialization barriers to parallel work. For instance, Phase 2 presentation interfaces can be stabilized near the end of Phase 1; however, no interface appears in public documentation until it is registered and implemented within its owning phase.

## Common Exit Criteria

In addition to phase-specific criteria, every phase must satisfy all four of the following requirements:

- [ ] New interfaces registered in contracts (name, version, shape, and policy).
- [ ] Four-tier classification unambiguous for each deliverable unit, verified via deletion test.
- [ ] Guard evaluations pass: zero violations regarding classification, write edges, signatures, or policies.
- [ ] Automated contract tests pass across both Web and host runtimes.

Specific criteria are documented on their respective phase pages; common criteria are not redundantly expanded there.

## Current Progress Anchor

| Aspect | Current Status |
| :--- | :--- |
| Stabilized Foundations | Kernel, loading & admission (fine-grained policy tree & runtime AOP proxy), trust adjudication, script IR, translation isolation, Asset pipeline, script VM, slot saves |
| Completed Presentation, Gameplay, Online & Studio | Phase 2 staging and audio, Phase 3 all five gameplay domains (Battle S5 / strategy replacement / rewards / damage implementation, Explore maps / items / story navigation, Growth leveling / awakening / equipment / skill enhancement / restart protection, Collection compendiums / quests with optional static rewards / shop, Extra controlled lifecycle), Platform navigation & default skin, all four batches of Phase 5 `Online` (open protocol v1 / credential vault / `account:auth` / `update:hotfix` / `liveops:*` / `social:*` / gacha `gacha:*` / host-isolated payments `payment:*`), and all four batches of Phase 6 `Author` verified across Web and four native hosts |
| In Progress (Phase 4) | Phase 4 `DB_VERSION = 5` auto/quick save slots, full Save orphan GC, cloud save host contracts & sync, `host:backend@1` local persistence, `input:route` (with six multi-touch gestures) and `input:scheme@1`, gameplay control-level skinning, performance tiering, reduced motion, and application-wide offline mode passed contracts across Web and four native hosts |
| Pending Hardware & Environment Checks | Phase 4 physical controller feel, physical Android phone human-touch, stable-WebGL macOS Pixi reruns, and iOS device testing |

For full evidence, test logs, and untested platforms, see [Current Status & Tests](/en/phases/status).

## How to Navigate the Roadmap

| What You Want to Understand | Recommended Starting Point |
| :--- | :--- |
| Current capabilities and limitations | [Current Status & Tests](/en/phases/status) |
| Delivery scope of a specific large plugin | [Large Plugins Summary](/en/plugins/) |
| Kernel and loading contracts | [Phase 0](/en/phases/phase-0), [Loading Pipeline & Guard](/en/architecture/loader-guard) |
| Integrating translations and scripts | [Phase 1](/en/phases/phase-1), [Translation Layer](/en/concepts/translation), [Script IR](/en/concepts/ir) |
| Presentation layer and asset pipeline | [Phase 2](/en/phases/phase-2), [Asset Pipeline](/en/architecture/asset) |
| Future platform and online capabilities | [Phase 4–6](/en/phases/phase-4-6), [Web & Tauri Platforms](/en/architecture/platform) |

## Related Pages

- [Current Status & Tests](/en/phases/status)
- [Large Plugins Summary](/en/plugins/)
- [Architecture Overview](/en/architecture/)
- [Quick Start](/en/guide/)
- [Glossary](/en/reference/glossary)
