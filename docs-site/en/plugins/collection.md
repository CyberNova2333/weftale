---
title: Collection Large Plugin
description: Gallery, quests, shop, explicit progress flags, standalone screens, and purchase transactions.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/collection) as the authoritative reference.
:::

# Collection (Gallery · Quests · Shop)

Collection provides gallery unlocking, quest completion and claiming, item purchases, and three standalone UI screens. Its persistent state relies entirely on flags explicitly declared in data entries, adhering strictly to existing Save ownership rules without introducing proprietary archive formats.

The contract version is `collection@1`, with source code located at `src/core/collection/`.

## Public Interfaces

| Name | Category | Policy | Purpose |
| --- | --- | --- | --- |
| `archive:gallery` | Service | `trusted` | Reads gallery entries and executes unlocking |
| `gallery:layout@1` | Implementation slot (single) | `public` | Computes gallery column count from container width and item count; built-in `builtin`, falls back on unmount |
| `quest:registry` | Service | `trusted` | Queries, completes, claims, and tracks quests |
| `quest:resolve-completion` | Mechanism slot | `trusted` | Resolves quest completion eligibility conditions |
| `quest:on-complete` | Notification | — | Broadcasts upon initial quest completion |
| `quest:tracker@1` | Implementation slot (single) | `public` | Resolves active tracked quest ID; built-in `builtin`, falls back on unmount |
| `vendor:shop` | Service | `trusted` | Queries products, reads prices, and purchases single items |
| `vendor:resolve-price` | Mechanism slot | `trusted` | Resolves actual purchasing prices for products |
| `vendor:on-purchase` | Notification | — | Broadcasts after successful purchase commitment |

Public registries are `archive:entries`, `quest:definitions`, and `vendor:items`, holding gallery entries, quest definitions, and merchandise items respectively. Entry IDs are derived from data pack file paths and are not duplicated in JSON payloads.

## Shared Progress Boundaries

Progress flags strictly follow `state:flags` naming conventions, reserved namespaces, and loaded owner constraints. Quantities must be non-negative safe integers; costs must be positive safe integers; write flags within a single operation must be mutually distinct. Read queries return isolated deep copies; missing entries, missing references, and corrupt values produce explicit errors.

`state:flags` does not expose generic transaction APIs. Services pre-validate all values, ranges, balances, and ownership before writing, pre-computing all `set` values before committing them sequentially without simulating transactions through ancillary storage or temporary variables. Closing screens, unmounting data packs, or revoking plugins never purges persistent flags; Save persists and restores these values under standard rules.

Conditions reuse the shared `evaluateCondition` evaluator without direct cross-plugin module imports.

## Gallery

`archive:entries` entry schema:

```ts
{
  title: IrText
  description?: IrText
  presentation?: string // Stable entry ID in Explore presentations
  unlocked: string      // Boolean flag, defaults to false
  when?: Condition      // Unlock condition; defaults to permitted
}
```

`archive:gallery.list()` returns `{ id, title, description?, presentation?, unlocked, available }[]`. Here, `available` evaluates as `unlocked || evaluate(when)`. Once unlocked, the unlocked fact is permanent and cannot be revoked by subsequent condition changes.

`unlock(id)` updates the unlock flag to `true` only when `available` is true, returning `{ id, unlocked: true, changed }`. Redundant unlocks perform neither repeated writes nor operations; ineligible unlocks throw explicit errors. No additional gallery unlock notifications are emitted in this phase; screens refresh via flag subscriptions.

`gallery:layout@1` entries provide `layout({ width, count }) → { columns }`. The built-in implementation calculates `max(1, min(count, floor(width / 240)))`, pinning empty lists to 1 column; 240px is an internal framework UI baseline rather than external content dogma. Outputs must be positive integers not exceeding non-empty entry counts. Screens recalculate on container resize, detaching listeners on unmount.

The gallery `presentation` references an Explore presentation entry. The interface reads the entry's `icon` and acquires it via Asset; missing assets display clear unavailable notices without substituting random placeholders. Display handles release on screen unmount.

## Quests and Tracking

`quest:definitions` entry schema:

```ts
{
  title: IrText
  description?: IrText
  when: Condition
  state: string       // String flag taking 'pending' | 'completed' | 'claimed'
  tracking?: string   // Optional active tracked quest ID flag
  rewards?: { flag: string; count: number }[] // Optional static quest reward payout items
}
```

`quest:registry` exposes `list()`, `read(id)`, `complete(id)`, `claim(id)`, and `track(id)`. Quest views return `{ id, title, description?, state, eligible, tracked }`.

- `complete` writes `completed` only when in `pending` status and `eligible` is true, broadcasting `quest:on-complete { quest }`. Redundant completions emit no repeated events.
- `claim` transitions status from `completed` to `claimed`. Pending quests cannot be claimed; already claimed quests cannot be re-executed. Quests without `rewards` preserve no-payout behavior; when `rewards` is declared, it must be a non-empty dense array free of conflicts with any quest's `state` or `tracking` flags, and claiming runs pre-checks (balances, ownership, conflicts), re-reads to ensure unmodified definitions, writes reward increments in declared order, and commits `state = 'claimed'` last under a re-entrancy lock (retaining claim confirmation notices if list refresh fails).
- `track` requires the entry to declare `tracking`, writing the active tracking ID to this quest's ID. Entries lacking this field explicitly reject tracking without forging synthetic state.
- `quest:resolve-completion` takes `{ quest, state, when }` and returns `{ eligible }`, defaulting to the shared condition evaluator; outputs must be boolean; malformed outputs abort flag writes.

`quest:tracker@1` entries provide `select({ quests, current }) → string | undefined`. The built-in implementation retains the active ID if it still exists, without automatically selecting the first item. Outputs must be one of the candidate IDs or `undefined`. Quests share a common tracking flag to prevent conflicting entries from overwriting tracking state.

## Shop and Purchasing

`vendor:items` entry schema:

```ts
{
  name: IrText
  description?: IrText
  price: { flag: string; count: number }[]
  grant: string
  stock?: string
}
```

`price` must be non-empty, each item's `count` must be a positive safe integer, and currency flags must not repeat; missing price fields are never interpreted as free. `grant` designates the item inventory flag, defaulting to 0, granting 1 unit per purchase. `stock` is an optional inventory balance flag; omitted fields denote unlimited stock without mutating stock flags.

`vendor:shop` exposes `list()`, `read(id)`, and `purchase(id)`. Item views contain `{ id, name, description?, price, owned, remaining? }`, where `owned` is the granted flag count and `remaining` exists only when `stock` is declared.

Each `purchase` executes the following sequence:

1. Invokes `vendor:resolve-price` with `{ product, price }` to obtain `{ price }`, subject to full validation. Defaults to returning declared prices without discount or event scaling.
2. Verifies currency balances, optional stock limits, post-purchase counts, distinct write flag targets, and ownership.
3. If any currency is insufficient, stock is exhausted, counts overflow, or mechanisms throw/produce invalid outputs, no flags are written and no notifications are emitted.
4. Upon passing all checks, commits the precomputed writes sequentially: deducts actual price from each currency flag, decrements `stock` if present, and increments `grant` by one.
5. On success, broadcasts `vendor:on-purchase { product, price, remaining?, granted: 1 }` and returns an independent copy. A single invocation dispenses exactly one purchase, never inferring balances from event payloads.

## Three Standalone Screens

| Screen | Parameters | Content |
| --- | --- | --- |
| `core:gallery` | `{}` | Gallery items, unlock status, unlock button when eligible, dynamic column layout |
| `core:quests` | `{}` | Conditions, quest statuses, complete, claim (plus optional static rewards list), and track buttons |
| `core:shop` | `{}` | Product pricing, owned quantities, remaining stock, and buy-one button |

Buttons include accessible labels and support keyboard navigation; result areas use `aria-live`, with errors explicitly rendered. Screens subscribe to `state:flags`, consolidating multiple changes in a frame into a single re-render; unmounting unsubscribes, releases icons and resize observers, ensuring delayed text fetches do not write to unmounted views.

The "Back" action pops navigation history without altering progress. Extensions open screens via `ui:navigator.open`. No script commands, homepage shortcuts, reward grant protocols, or Stage scenes are introduced in this phase.

## Verification

- `test/contract/collection.test.ts`: Real loading and tier unmounting, gallery idempotency, quest states, price mechanisms, failure atomicity, implementation fallbacks, purchasing, and real Save round-trips.
- `test/ui/collection-screen.test.ts`: Real DOM, keyboard support, icons, resize observers, flag subscriptions, stale callback guards, and root plugin screen registrations across all three screens.

2026-12-02 update: Following static quest reward support, full Node + Web (Chromium) regression passes 270 files with 11 skipped (`1810 passed | 191 skipped`, 0 failed); Linux WebKitGTK passes `711 passed / 17 skipped`; Windows 11, Android 14, and macOS 15.8.3 each pass smoke checks and 22 shared native contracts (`collection` 7, `save-indexeddb` 6, `save-auto-quick` 9).

Current Status: Completed (within the gallery, quest & optional static reward payout, shop, and purchase transaction scope described here). General item exchanges require separate registration. Live-ops schedules, online commerce, and gacha pity exchanges belong to [Online](/en/plugins/online); see [Current Status and Testing](/en/phases/status).

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Explore](/en/plugins/explore)
- [Growth](/en/plugins/growth)
- [Save](/en/plugins/save)
- [Phase 3 Gameplay and Content](/en/phases/phase-3)
- [Slots and Implementation Slots](/en/concepts/slots)
