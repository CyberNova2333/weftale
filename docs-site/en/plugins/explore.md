---
title: Explore Large Plugin
description: Interfaces and boundaries for maps, presentations, hotspot actions, intra-session inventory, and scenario navigation.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/explore) as the authoritative reference.
:::

# Explore (Maps & Exploration)

Explore provides a data-driven map exploration and investigation loop. Logical maps reference stable presentation IDs exclusively; backdrops, icons, and interactive hit areas are managed by a separate presentation registry, allowing asset packs to replace artwork without modifying logical map structures.

## Public Interfaces

The contract version is `explore@1`, with source code located at `src/core/explore/`.

| Name | Category | Policy | Purpose |
| --- | --- | --- | --- |
| `map:logic` | Service | `trusted` | Opens/closes maps, queries positions, triggers hotspots, and resolves navigation paths |
| `explore:items` | Service | `trusted` | Queries, grants, uses, and resets intra-session inventory |
| `explore:resolve-hotspot` | Mechanism slot | `trusted` | Evaluates hotspot conditions or overrides dispatched actions |
| `explore:resolve-trigger` | Mechanism slot | `trusted` | Overrides actions executed upon item usage |
| `explore:on-hotspot-enter` | Notification | — | Broadcasts after executing a hotspot action |
| `explore:on-item-use` | Notification | — | Broadcasts after item action execution and quantity deduction |
| `explore:pathfinder@1` | Implementation slot (single) | `public` | Provides pathfinding; default `builtin`, falls back on unmount |

Public registries include `explore:maps`, `explore:presentations`, and `explore:items`. The item registry shares its name with the inventory service but exposes a single unified service handle: the loader enforces layered authorization rules for entries, while callers access inventory methods without circumventing admission policies.

## Decoupling Logical Maps and Presentations

Entries in `explore:maps` follow this shape; `presentation` references a stable entry ID in `explore:presentations` and cannot contain raw VPaths:

```ts
interface MapData {
  start: string
  nodes: Record<string, {
    presentation: string
    hotspots?: {
      id: string
      when?: Condition
      action: ExploreAction
    }[]
  }>
}
```

`start` must reference an existing node. Hotspot IDs within the same node must be unique, and `move` destinations must exist. Conditions reuse script IR `Condition` definitions with pure evaluators, without sharing implementations via direct cross-plugin imports.

`explore:presentations` manages graphical assets and geometry:

```ts
interface PresentationData {
  background?: string // Image VPath
  icon?: string       // Image VPath
  hotspots?: Record<string, {
    x: number
    y: number
    width: number
    height: number
    label?: IrText
  }>
}
```

Every presentation entry must declare at least a backdrop, icon, or hotspot. Geometry values are fractional coordinates relative to the logical canvas: `x` and `y` represent the top-left corner, `width` and `height` must be positive, and bounds must stay within the 0–1 range. When a node is mounted or navigated to, required backdrops and hotspot geometries must exist; missing assets throw explicit errors rather than substituting placeholders or generating invisible buttons.

Item entries `{ name, description?, icon?, consumable?, action? }` reside in `explore:items`. The `icon` field references a presentation entry ID, which the UI resolves to an image VPath; entries with icons only do not require map backdrops.

## Hotspot Actions and Map Services

Four action types form a tagged union:

```ts
type ExploreAction =
  | { type: 'move'; node: string }
  | { type: 'flags'; ops: FlagOp[] }
  | { type: 'script'; chapter: string }
  | { type: 'inspect'; text: IrText }
```

The synchronous interface of `map:logic`:

| Method | Behavior |
| --- | --- |
| `open(map, at?)` | Opens map; `at` defaults to `start`. Re-opening replaces the active map without preserving prior nodes |
| `close()` | Closes the active map without purging session inventory |
| `snapshot()` | Returns an isolated clone of `{ map, node }`; returns `undefined` if no map is active |
| `activate(hotspot)` | Accepts hotspots declared on the current node, executing them post-mechanism resolution; returns `{ action, applied }` |
| `path(to)` | Returns an array of node IDs including start and goal; returns single element for current node, empty array if unreachable |

When hotspot conditions are unmet, `applied` evaluates to `false`, executing no actions and suppressing notifications. `flags` actions submit operations item by item via `state:flags` under ownership validation; `inspect` passes text to the map UI; `script` opens `core:story { chapter }` via UI navigation without having logic services manipulate presentation stages directly.

The built-in pathfinder performs deterministic breadth-first search across declared `move` edges in node/hotspot declaration order, without PRNG evaluation. Plugins can register alternative pathfinders; explicitly selected implementations take effect, falling back to `builtin` on unmount.

## Intra-Session Inventory

The inventory API of `explore:items`:

```ts
list(): { item: string; count: number }[]
grant(item: string, count?: number): number
use(item: string): ExploreAction
reset(): void
```

- `grant` requires existing item definitions and positive integer quantities, returning the post-grant total balance.
- Items lacking an `action` produce an informational `inspect` action, prioritizing `description` before falling back to `name`.
- `use` resolves actions via `explore:resolve-trigger` first. Depleted inventory, mechanism errors, execution failures, condition rejections, or aborts deduct no items.
- Only items with `consumable: true` deduct one unit upon successful execution, deducting once per invocation; non-consumable items are never depleted.
- `list` returns an independent array; `reset` clears in-memory session inventory without touching persistent save states.

Both mechanisms must return complete, valid actions. Mechanism exceptions throw before action execution, altering neither maps, inventory, nor flags; post-execution notifications emit `{ map, node, hotspot, action }` and `{ item, remaining, action }` respectively.

## Map UI Screen and Scenario Integration

The built-in screen `core:explore` is registered with `ui:screen@1`. A dedicated Stage scene manages the current backdrop, with textures acquired via Asset; DOM hotspots render as accessible buttons with readable labels supporting keyboard focus. Item icons are acquired via Asset and release display handles on unmount. Text strings are parsed through active localization services.

When scenario screens are pushed on top of maps, the map hides without unmounting, preserving active nodes and inventory for resumption upon return. Screen unmounting cleans dedicated scenes and assets, ensuring delayed icon or text fetches do not write back to stale interfaces.

Scripts transition into maps using the following instruction:

```json
{ "op": "explore:map", "args": { "map": "demo:map", "at": "entry" } }
```

`at` is optional. The instruction awaits map pop-back without setting ancillary result flags; aborting cancels the wait, closes the map, and returns to the originating script. Normal pops resume the original scenario from the next instruction.

## Session Boundaries and Verification

Current maps, active nodes, and in-memory inventory are not automatically persisted to Save, and there is no cross-process recovery protocol in this phase. This boundary reflects the absence of a standardized map snapshot schema, rather than discarding player story flags or pre-determining future restoration models. Restoring maps and inventory requires registering versioned snapshot schemas alongside missing-entry and missing-asset fallback rules.

Test suites:

- `test/unit/explore-data.test.ts`: Data validation, stable IDs, and deterministic pathfinding order.
- `test/contract/explore.test.ts`: Real loading, map/item sessions, conditions, mechanisms, notifications, registry authorization, and unload fallbacks.
- `test/contract/explore-command.test.ts`: Real VM and navigation flows (Map → Story → Map → Original Story) alongside abort cleanup.
- `test/ui/explore-screen.test.ts`: Real DOM, keyboard input, texture rendering, inventory UI, story round-trips, and stale callback cleanup.

The active scope does not encompass quest rewards, liveops schedules, persistent map saves, cross-process resumption, or durable inventory systems. Full regression passes 1,228 tests with 80 skipped by environment; shared contracts on Windows WebView2 and MuMu Android 15 / WebView 110 pass 432 tests each with 2 conditional skips, passing all Explore shared suites. Physical image textures are verified via browser UI suites.

Current Status: Completed (within the map, inventory, and session navigation scope described here). This does not imply Phase 3 as a whole, rewards, or persistent continuation are complete. See [Current Status and Testing](/en/phases/status).

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Battle](/en/plugins/battle)
- [Stage](/en/plugins/stage)
- [Asset](/en/plugins/asset)
- [Phase 3 Gameplay and Content](/en/phases/phase-3)
- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
