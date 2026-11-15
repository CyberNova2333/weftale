---
title: Master Plugin Index
description: Weftale's 16 large plugins, contract versions, implementation statuses, and primary service entry points.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/index) as the authoritative reference.
:::

# Master Plugin Index

The functional scope of Weftale is carried by **16 large plugins**. The set of large plugins is pinned immutably at build time by the Root Plugin Manifest (RPM); third parties cannot add large plugins. What can be swapped are the implementation slots registered by each plugin, and what can be intercepted are mechanism slots and write edges.

- **15 Landed**: Present in the repository with `src/core/<id>/contract.ts` and concrete implementations, participating in RPM generation and boot verification.
- **1 Planned**: Scheduled only for future milestones with no `src/core/online/` directory, contract, or implementation yet; the framework does not allocate empty stub services for "features that might exist in the future".

## Status Distribution

Status values are strictly "Completed / In Testing / In Progress / Unimplemented". "Completed" indicates that contract tests on both web and host targets have passed.

| Status | Count | Large Plugins |
| :--- | :---: | :--- |
| Completed | 11 | Kernel, Asset, ScriptPlay, Stage, Audio, Text, Save, Translate, Explore, Collection, Extra |
| In Progress | 4 | Platform, Battle, Author, Growth |
| Unimplemented | 1 | Online |

## Master Table

| Large Plugin | Contract | Status | Primary Services / Mechanism Slots / Implementation Slots | Page |
| :--- | :---: | :---: | :--- | :--- |
| **Kernel** | `kernel@1` | Completed | `kernel:loader`, `kernel:unit-files`, `guard:report`, `caps:*`, `kernel:pack-reader@1` | [/en/plugins/kernel](/en/plugins/kernel) |
| **Platform** | `platform@1` | In Progress (Navigation, standalone settings, and skins integrated; Phase 4 platform adaptation unimplemented) | `platform:host`, `platform:resolve-asset-url`, `host:backend@1`, `ui:screen@1`, `ui:navigator`, `ui:skins`, `ui:screen-defaults` | [/en/plugins/platform](/en/plugins/platform) |
| **Asset** | `asset@1` | Completed (Phase 2) | `asset:acquire`, `asset:release`, `asset:resolve-decoding`, `asset:variant-producer@1`, `asset:on-invalidate` | [/en/plugins/asset](/en/plugins/asset) |
| **ScriptPlay** | `scriptplay@1` | Completed (Phase 2) | `script:vm`, `script:flow`, `state:flags`, `script:resolve-presentation`, `dialog:renderer@1`, `history:view@1`, `autoplay:policy@1` | [/en/plugins/scriptplay](/en/plugins/scriptplay) |
| **Stage** | `stage@1` | Completed (Phase 2) | `stage:bg`, `stage:cast`, `stage:camera`, `stage:compose`, `stage:compositor@1`, `stage:cast-renderer@1` | [/en/plugins/stage](/en/plugins/stage) |
| **Audio** | `audio@1` | Completed (Phase 2) | `audio:channel`, `audio:mixer`, `audio:resolve-mix`, `audio:output@1` | [/en/plugins/audio](/en/plugins/audio) |
| **Text** | `text@1` | Completed (Phase 2) | `text:view`, `i18n:runtime`, `text:shaper@1`, `text:fonts` | [/en/plugins/text](/en/plugins/text) |
| **Save** | `save@1` | Completed (Phase 1 subset; GC belongs to Phase 4) | `save:slots`, `save:orphans`, `progress:stats`, `save:backend@1` | [/en/plugins/save](/en/plugins/save) |
| **Translate** | `translate@1` | Completed | `translate:detect`, `translate:archive`, `translate:run`, `translate:codec@1`, `translate:emitter@1` | [/en/plugins/translate](/en/plugins/translate) |
| **Battle** | `battle@1` | In Progress (S5, AUTO, intra-session sequencing, reward claiming, and explicit growth stat boundaries, and current damage pipeline verified; remaining gameplay exits unclosed) | `battle:host`, `battle:state`, `battle:rewards`, `battle:growth-links`, `battle:disc-policy@1`, `battle:ai@1`, `battle:damage-pipeline@1` | [/en/plugins/battle](/en/plugins/battle) |
| **Author** | `author@1` | In Progress (`editor:doc` implemented) | `editor:doc`, `editor:view@1`, `ops:console`, `telemetry:sink` | [/en/plugins/author](/en/plugins/author) |
| **Explore** | `explore@1` | Completed (Map, intra-session items, and scenario navigation scope) | `map:logic`, `explore:items`, `explore:resolve-hotspot`, `explore:resolve-trigger`, `explore:pathfinder@1` | [/en/plugins/explore](/en/plugins/explore) |
| **Growth** | `growth@1` | In Progress (Level, awakening, equipment and skill enhancement implemented; restart protection implemented) | `growth:stats`, `growth:items`, `growth:equipments`, `growth:skill-ups`, `growth:resolve-cost`, `growth:resolve-cap`, `growth:formula@1` | [/en/plugins/growth](/en/plugins/growth) |
| **Collection** | `collection@1` | Completed (Gallery, quests, shop, and purchase transaction scope) | `archive:gallery`, `quest:registry`, `vendor:shop`, `quest:resolve-completion`, `vendor:resolve-price`, `gallery:layout@1`, `quest:tracker@1` | [/en/plugins/collection](/en/plugins/collection) |
| **Extra** | `extra@1` | Completed (Controlled lifecycle scope) | `extra:modules`, `extra:resolve-module`, `gameplay:module@1` | [/en/plugins/extra](/en/plugins/extra) |
| **Online** | — | Unimplemented | Planned milestone scope: `account:auth`, `update:hotfix`, `social:*`, `liveops:schedule`, `gacha:*`, `payment:*` | [/en/plugins/planned](/en/plugins/planned) |

## How to Read Contract Fields

The `contract.ts` of each large plugin only registers names that have concrete implementations, based on which build tools generate the RPM. Columns in the table correspond to distinct fields in contracts:

| Contract Field | Meaning | Who Can Mutate |
| :--- | :--- | :--- |
| `services` | Read-only services or operational entry points exposed by the plugin | Governed by respective policies; `trusted` requires escalation and audit |
| `mechanismSlots` | Mechanism points where mods can intercept via `before` / `after` / `replace` | Governed by policy; defaults to built-in semantics when empty |
| `notifySlots` | Factual notifications broadcasting events; do not participate in flow decisions | Subscribers cannot alter caller outcomes |
| `implSlots` | Replaceable implementation slots registered as `single` or `multi` | Plugins register implementations; fall back or clear per `onUnload` on unmount |
| `registries` | Content registry entries (scenario graphs, chapters, skins, etc.) | Written by data packs; concrete schemas dictate validation rules |

## Reading Order

1. First read [Slots and Implementation Slots](/en/concepts/slots) to understand `single` / `multi`, default entries, and unload fallbacks.
2. Next read [Policy and Write Edges](/en/concepts/policy-and-writes) to distinguish between `closed`, `public`, `trusted`, and the three write edge categories.
3. Then read plugin pages in dependency order: Kernel → Platform → Asset → ScriptPlay → Stage / Audio.
4. For the loader pipeline and reason codes, see [Loader Pipeline and Guard](/en/architecture/loader-guard) and [Loader Reason Codes](/en/reference/error-codes).

## Dependency Relationships

Large plugins never `import` each other directly; they communicate solely via Cordis service proxies.

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Large Plugin Dependency Topology (Interactive Diagram)
    </span>
    <a href="/diagrams/plugins-topology.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open Fullscreen in New Window ↗
    </a>
  </div>
  <iframe src="/diagrams/plugins-topology.html" width="100%" height="520px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

Primary call directions are as follows (decoupled via Cordis):
- **Kernel ──→ Platform**: Reads `host:backend@1`, fixing the loader backend for the current run;
- **Asset ──→ Kernel**: Uses `kernel:unit-files` to read asset packs;
- **Asset ──→ Platform**: Uses `platform:host.resolveAssetUrl` to redirect package-internal paths;
- **ScriptPlay ──→ Text**: Uses `text:view` to render dialogue;
- **ScriptPlay ──→ Audio**: Uses `audio:channel.playVoice` to play voice lines;
- **ScriptPlay ──→ Stage / Audio**: Dispatches `script:presentation@1` presentation executors;
- **Stage / Audio / Text / Explore ──→ Asset**: Uses `asset:acquire` to retrieve assets;
- **Translate ──→ Asset**: Binds lifecycles of disguised asset packs and memory packs.

All the above interactions pass through Cordis without direct module references. When any plugin is absent, callers continue under predefined fallback semantics—for instance, dialogue progresses normally without Audio, merely noting that "Audio is currently unavailable".

## Related Links

- [Large Plugins and Small Plugins](/en/architecture/large-plugins)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Current Status and Testing](/en/phases/status)
