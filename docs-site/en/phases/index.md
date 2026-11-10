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
| **Phase 3** | Gameplay & Content: From readable to playable, providing navigation and skinning containers | Battle, Explore, Growth, Collection, Extra, Platform | In Progress | Battles can be played through completely with idempotent reward claiming; third-party sub-plugins mount to `gameplay:module@1`; Mod can replace damage formulas with audit compliance | [Phase 3](/en/phases/phase-3) |
| **Phase 4** | Progression & Platform Adaptation | Save, Platform | Planned | Unified saves across Web and desktop hosts; automatic degradation for low-spec profiles; Tauri artifacts across platforms pass contract tests; orphan GC non-blocking on first frame and dismissible | [Phase 4–6](/en/phases/phase-4-6) |
| **Phase 5** | Online & Live Operations | Online | Planned | Account authentication; asset hot-reloading; payment verification handled host-side with credentials isolated from WebView; hot-updates cannot touch large plugins or RPM | [Phase 4–6](/en/phases/phase-4-6) |
| **Phase 6** | Authoring & Studio | Author | Planned | Editor outputs data packs and asset packs directly, loadable without modifying runtime code | [Phase 4–6](/en/phases/phase-4-6) |

## Dependency Order

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Phase 0–5 Delivery Evolution Roadmap (Interactive Diagram)
    </span>
    <a href="/diagrams/phases-roadmap.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/phases-roadmap.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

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
| Stabilized Foundations | Kernel, loading & admission, trust adjudication, script IR, translation isolation, minimal Asset pipeline, script VM, slot saves |
| Completed Presentation | Phase 2 staging and audio completed; shared contracts, functional exits, and verified content across Windows WebView2 and Android |
| Active Implementation | Phase 3 integrated navigation shell, standalone settings, skinning engine, and default skin; Battle S5, strategy lifecycle, idempotent rewards, Extra controlled lifecycle, Explore maps/story navigation, Growth leveling/enhancement, and Collection compendium/shop verified; awakening, equipment, skill enhancement and dependency protection have separate acceptance evidence; current deliverables and shared exits still need consolidated review, activity schedules belong to Phase 5, and persistent continuation is outside this scope |
| Not Yet Started | Full cloud saves and complete orphan GC, online operations, and comprehensive authoring studio |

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
