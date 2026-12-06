---
title: Master Plugin Index
description: Weftale's 16 large plugins, contract versions, implementation statuses, and primary service entry points.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/index) as the authoritative reference.
:::

# Master Plugin Index

The functional scope of Weftale is carried by **16 large plugins**. The set of large plugins is pinned immutably at build time by the Root Plugin Manifest (RPM); third parties cannot add large plugins. What can be swapped are the implementation slots registered by each plugin, and what can be intercepted are mechanism slots and write edges.

- **16 Landed**: All 16 large plugins in the repository now have `src/core/<id>/contract.ts` and concrete implementations, participating in RPM generation and boot verification (`runtime` includes 15 root plugins excluding Author; `editor` includes all 16).

## Status Distribution

Status values are strictly "Completed / In Testing / In Progress / Unimplemented". "Completed" indicates that contract tests on both web and host targets have passed.

| Status | Count | Large Plugins |
| :--- | :---: | :--- |
| Completed | 13 | Kernel, Asset, ScriptPlay, Stage, Audio, Text, Save, Translate, Explore, Collection, Extra, Online, Author |
| In Progress | 3 | Platform, Battle, Growth |
| Unimplemented | 0 | — |

## Master Table

| Large Plugin | Contract | Status | Primary Services / Mechanism Slots / Implementation Slots | Page |
| :--- | :---: | :---: | :--- | :--- |
| **Kernel** | `kernel@1` | Completed | `kernel:loader`, `kernel:unit-files`, `guard:report`, `caps:*`, `kernel:pack-reader@1` | [/en/plugins/kernel](/en/plugins/kernel) |
| **Platform** | `platform@1` | In Progress (Navigation, standalone settings, control-level skins, multi-touch gestures, and `input:scheme@1` / `host:backend@1` landed; hardware feel checks open) | `platform:host`, `platform:resolve-asset-url`, `host:backend@1`, `ui:screen@1`, `ui:navigator`, `ui:skins`, `ui:screen-defaults`, `input:scheme@1` | [/en/plugins/platform](/en/plugins/platform) |
| **Asset** | `asset@1` | Completed (Phase 2) | `asset:acquire`, `asset:release`, `asset:resolve-decoding`, `asset:variant-producer@1`, `asset:on-invalidate` | [/en/plugins/asset](/en/plugins/asset) |
| **ScriptPlay** | `scriptplay@1` | Completed (Phase 2) | `script:vm`, `script:flow`, `state:flags`, `script:resolve-presentation`, `dialog:renderer@1`, `history:view@1`, `autoplay:policy@1` | [/en/plugins/scriptplay](/en/plugins/scriptplay) |
| **Stage** | `stage@1` | Completed (Phase 2) | `stage:bg`, `stage:cast`, `stage:camera`, `stage:compose`, `stage:compositor@1`, `stage:cast-renderer@1` | [/en/plugins/stage](/en/plugins/stage) |
| **Audio** | `audio@1` | Completed (Phase 2) | `audio:channel`, `audio:mixer`, `audio:resolve-mix`, `audio:output@1` | [/en/plugins/audio](/en/plugins/audio) |
| **Text** | `text@1` | Completed (Phase 2) | `text:view`, `i18n:runtime`, `text:shaper@1`, `text:fonts` | [/en/plugins/text](/en/plugins/text) |
| **Save** | `save@1` | Completed (includes `DB_VERSION = 5` auto/quick save slots, orphan GC, cloud sync contracts, and New Game+) | `save:slots`, `save:orphans`, `progress:stats`, `save:backend@1`, `save:cloud@1` | [/en/plugins/save](/en/plugins/save) |
| **Translate** | `translate@1` | Completed | `translate:detect`, `translate:archive`, `translate:run`, `translate:codec@1`, `translate:emitter@1` | [/en/plugins/translate](/en/plugins/translate) |
| **Battle** | `battle@1` | In Progress (S5, AUTO, intra-session sequencing, reward claiming, and explicit growth stat boundaries, and current damage pipeline verified; remaining gameplay exits unclosed) | `battle:host`, `battle:state`, `battle:rewards`, `battle:growth-links`, `battle:disc-policy@1`, `battle:ai@1`, `battle:damage-pipeline@1` | [/en/plugins/battle](/en/plugins/battle) |
| **Author** | `author@1` | Completed (Authoring workbench, multi-graph bundling, localization suite, `ops:console`, and `telemetry:sink` verified; optional view/telemetry slots reserved by design) | `editor:doc`, `editor:view@1`, `ops:console`, `telemetry:sink` | [/en/plugins/author](/en/plugins/author) |
| **Explore** | `explore@1` | Completed (Map, intra-session items, and scenario navigation scope) | `map:logic`, `explore:items`, `explore:resolve-hotspot`, `explore:resolve-trigger`, `explore:pathfinder@1` | [/en/plugins/explore](/en/plugins/explore) |
| **Growth** | `growth@1` | In Progress (Level, awakening, equipment and skill enhancement implemented; restart protection implemented) | `growth:stats`, `growth:items`, `growth:equipments`, `growth:skill-ups`, `growth:resolve-cost`, `growth:resolve-cap`, `growth:formula@1` | [/en/plugins/growth](/en/plugins/growth) |
| **Collection** | `collection@1` | Completed (Gallery, quests with optional static rewards, shop, and purchase transaction scope) | `archive:gallery`, `quest:registry`, `vendor:shop`, `quest:resolve-completion`, `vendor:resolve-price`, `gallery:layout@1`, `quest:tracker@1` | [/en/plugins/collection](/en/plugins/collection) |
| **Extra** | `extra@1` | Completed (Controlled lifecycle scope) | `extra:modules`, `extra:resolve-module`, `gameplay:module@1` | [/en/plugins/extra](/en/plugins/extra) |
| **Online** | `online@1` | Completed (All 4 Phase 5 batches: foundation & open protocol, account auth, hotfix distribution & remote signing-list sync, live-ops/mail/social, gacha & host-isolated payment channels) | `account:auth`, `update:hotfix`, `liveops:schedule`, `liveops:mail`, `social:friends`, `social:profile`, `gacha:pools`, `gacha:draw`, `payment:catalog`, `payment:orders`, `online:resolve-endpoint`, `gacha:resolve-pool`, `account:on-login`, `update:on-progress`, `liveops:on-event`, `social:on-update`, `gacha:on-result`, `payment:on-order`, `net:transport@1`, `gacha:rng@1`, `payment:provider@1` | [/en/plugins/online](/en/plugins/online) |

## How to Read Contract Fields

Each large plugin's `contract.ts` declares contract names from which build tools generate the RPM. Refer to each plugin page for which services are provided and which implementation slots have default entries. Columns in the table correspond to distinct fields in contracts:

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

<DiagramFrame
  src="/diagrams/plugins-topology.html"
  title="Weftale Large Plugin Dependency Topology (Interactive Diagram)"
  aspect="890 / 648"
  new-tab-label="Open Fullscreen in New Window ↗"
/>

Translate output reaches Kernel admission after user selection; Asset then reads admitted resource packs. The ScriptPlay → Save arrow denotes the scene-enter event: Save listens for it to trigger auto-save and obtains snapshots from `script:vm`.

The main service calls and output flow are shown below. Service calls use Cordis; the dashed diagram edge denotes outputs awaiting loading:

- **Kernel ──→ Platform**: Reads `host:backend@1`, fixing the loader backend for the current run;
- **Asset ──→ Kernel**: Uses `kernel:unit-files` to read asset packs;
- **Asset ──→ Platform**: Uses `platform:host.resolveAssetUrl` to redirect package-internal paths;
- **ScriptPlay ──→ Text**: Uses `text:view` to render dialogue;
- **ScriptPlay ──→ Audio**: Uses `audio:channel.playVoice` to play voice lines;
- **ScriptPlay ──→ Stage / Audio**: Dispatches `script:presentation@1` presentation executors;
- **Stage / Audio / Text / Explore ──→ Asset**: Uses `asset:acquire` to retrieve assets;
- **Translate outputs ──→ Kernel admission ──→ Asset**: Standard asset packs become available after individual user-directed loading. Boot and Shell coordinate the Kernel/Translate controls for current-session output; Translate does not call Asset directly.

Service calls use Cordis without runtime imports between root plugins; output loading separately passes ordinary Kernel admission. When a plugin is absent, callers retain their existing fallback semantics—for example, dialogue can continue without Audio while reporting that audio is unavailable.

## Related Links

- [Large Plugins and Small Plugins](/en/architecture/large-plugins)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Current Status and Testing](/en/phases/status)
