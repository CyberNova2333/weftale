---
title: Growth Large Plugin
description: Tables for level and enhancement, explicit progress flags, swappable formulas, material costs, and standalone growth screens.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/growth) as the authoritative reference.
:::

# Growth

Growth provides level querying, enhancement operations, material balances, and a standalone growth UI screen, and can hand off base attributes at battle initialization via Battle's explicit link bindings. Awakening, equipment, and skill enhancements are implemented; for details on the attribute handoff interface and constraints, see [Battle Documentation](/en/plugins/battle#growth-stat-interfacing).

The contract version is `growth@1`, with source code located at `src/core/growth/`.

## Public Interfaces

| Name | Category | Policy | Purpose |
| --- | --- | --- | --- |
| `growth:stats` | Service | `trusted` | Reads target current level, cap, and stats; executes enhancement |
| `growth:save` | Service | `closed` | Captures and restores awakening and skill dependency diagnostics for Save |
| `growth:items` | Service | `trusted` | Queries material balances, lists inventory, grants materials |
| `growth:equipments` | Service + registry | `trusted` / `public` | Inventory, shared ownership, equip and unequip |
| `growth:skill-ups` | Service + registry | `trusted` / `public` | Skill level reads and enhancements |
| `growth:resolve-cost` | Mechanism slot | `trusted` | Calculates actual costs required to reach the next level |
| `growth:resolve-cap` | Mechanism slot | `trusted` | Resolves current level cap for a target |
| `growth:on-enhance` | Notification | — | Broadcasts attribute changes upon successful enhancement |
| `growth:on-awaken` | Notification | — | Emits tier, table and cost after successful awakening |
| `growth:formula@1` | Implementation slot (single) | `public` | Calculates attributes for a specific level; built-in `table`, falls back on unmount |

Public registries are `growth:profiles`, `growth:tables`, `growth:items`, `growth:awakenings`, `growth:equipments`, and `growth:skill-ups`. The material registry shares its name with the inventory service, exposing a single entry point; loader layered authorization and inventory operations execute independently under existing rules.

## Data and Flags

Growth profiles, attribute tables, and materials are written into namespaced directories under `data/growth/profiles/`, `data/growth/tables/`, and `data/growth/items/` respectively. Entry IDs are derived from file paths and are not duplicated in JSON payloads.

```ts
interface GrowthProfile {
  table: string    // Entry ID in growth:tables
  level: string    // Active level flag
  formula?: string // Optional custom formula implementation name
  equipments?: Record<string, string> // Equipment ID to worn flag
}

interface GrowthTable {
  levels: Record<string, {
    stats: Record<string, number>
    cost?: { item: string; count: number }[]
  }>
}

interface GrowthItem {
  name: IrText
  description?: IrText
  count: string    // Material quantity flag
}
```

Level keys are positive integers without leading zeros, contiguous starting from 1. Stat keys use lowercase local identifiers with finite numeric values; the framework assumes no predefined attribute schema. Level 1 specifies no cost; level 2 onwards must provide explicit, non-empty cost requirements. Omitted costs are never treated as free enhancements.

Progress fields have no implicit asset paths or in-memory clones. Unwritten level flags default to 1, while unwritten material count flags default to 0; populated values must be positive integers and non-negative safe integers respectively. Flags adhere strictly to `state:flags` naming conventions, reserved namespaces, and loaded owner constraints, persisted through standard Save mechanisms according to ownership.

## Reading and Enhancement

`growth:stats.read(target)` returns:

```ts
{
  target: string
  tier: number
  awaken?: { tier: number; table: string; cost: { item: string; count: number }[] }
  level: number
  cap: number
  stats: Record<string, number>
  next?: { level: number; cost: { item: string; count: number }[] }
}
```

`growth:stats.enhance(target)` re-evaluates caps, formulas, and next-level costs on every invocation, never relying on stale UI cache. It verifies all material balances, flag values, and ownership upfront, computes new level attributes and subsequent costs, and only upon full validation deducts materials item by item before updating the level flag. Level flags and material count flags used in the operation cannot share the same field.

Failures write no flags and emit no notifications. Success broadcasts `{ target, previous, level, stats, cost }`, where `previous` is the prior level, `stats` represents post-enhancement attributes, and `cost` contains actual deducted items.

### Swappable Formulas

Entries for `growth:formula@1` expose:

```ts
calculate({ target, level, table }): Record<string, number>
```

The built-in `table` implementation returns an isolated copy of `table.levels[String(level)].stats` without interpolation, PRNG evaluation, or additional scaling. When a profile declares a `formula`, that implementation must match the active formula entry, otherwise an explicit error is thrown. Plugins registering custom formulas follow existing selection rules; unmounting the selected implementation falls back safely to `table`.

### Cap and Cost Mechanisms

- `growth:resolve-cap` receives `{ target, level, table }` and returns `{ cap }`. Defaults to the highest level in the table; rejects if the cap is lower than the current level or if table entries are missing.
- `growth:resolve-cost` receives `{ target, level, nextLevel, table }` and returns `{ cost }`. Defaults to reading costs for the target level, rejecting on missing or empty arrays.
- Both mechanisms enforce `trusted` policy with full output validation. Exceptions or invalid outputs mutate neither levels, inventories, nor notification logs.

## Material Services

`growth:items` exposes:

| Method | Behavior |
| --- | --- |
| `balance(item)` | Returns active balance for the specified material; throws on unknown entries |
| `grant(item, count = 1)` | Grants a positive integer quantity of materials, returning total balance post-grant |
| `list()` | Returns an independent array of `{ item, count }` where count > 0 |

There is no `reset` method. Closing screens, revoking plugins, or halting scripts does not clear persistent flags; unmounting data packs revokes entries only, without deleting saved player values.

## Standalone Growth Screen

`core:growth` is registered with `ui:screen@1`, accepting `{ target }` exclusively. It opens via the standard navigator:

```ts
uiNavigator.open('core:growth', { target: 'demo:hero' })
```

The screen uses standard DOM elements without instantiating Stage scenes. It displays target ID, current level / cap, attributes, next-level costs, and material balances. The "Enhance" button supports keyboard focus and navigation, invoking `enhance` once per click; failures display error messages, and the button disables upon reaching caps or read errors.

The UI subscribes to `state:flags`, debouncing multiple changes within a frame into a single re-render; unmounting unsubscribes and tears down DOM nodes, preventing late text resolutions from writing to stale interfaces. The "Back" action pops the navigation stack without modifying progress. There are no script commands, homepage shortcuts, proprietary asset protocols, or control skin identifiers introduced in this phase.

## Boundaries and Verification

The current scope does not include EXP accumulation, quest rewards, currency exchanges, or liveops schedules. Awakening emits a single notification after success. Growth does not mutate Battle units or attributes automatically; cross-plugin interfacing occurs when Battle's public registry `battle:growth-links` explicitly binds units to Growth profiles, performing read-only calls to `growth:stats.read` at battle initialization to map HP / ATK / DEF and optionally link level. Missing services, targets, or attributes explicitly abort initialization without fallback; active battles do not reflect mid-combat enhancements, and sequences inherit active values per original rules. See [Battle Stat Interfacing](/en/plugins/battle#growth-stat-interfacing).

Verification test entry points:

- `test/unit/growth-data.test.ts`: Data validation, in-memory flag reads/enhancements, failure guarantees, and notification bounds.
- `test/contract/growth.test.ts`: Real loading and tier unmounting, formula fallbacks, mechanism intercept auditing, explicit flag grants, and real Save round-trips.
- `test/ui/growth-screen.test.ts`: Real DOM, keyboard-driven enhancement, flag subscriptions, caps and error states, teardown cleanup, and navigation back.
- `test/unit/battle-growth.test.ts`, `test/contract/battle-growth.test.ts`: Explicit links, snapshots, formulas, shared targets, missing services/attributes, multi-battle sequences, and re-initialization post-Save.

Full regression suite passes 1,252 tests with 81 skipped by environment; shared contracts on Windows WebView2 and MuMu Android 15 / WebView 110 pass 438 tests each with 2 conditional skips, passing all Growth and save round-trip suites. Type-checking and native builds pass on both host platforms.

Stat interfacing verification: Full regression passes 1,296 tests with 84 skipped; Windows WebView2 and MuMu Android 15 / WebView 110 pass 455 tests each with 2 skipped, passing all 7 boundary contracts and post-Save restarts; type checks and native builds pass across both targets.

Current Status: Level, enhancement, awakening, equipment, skill enhancement, explicit attribute handoff and restart protection scopes are complete; the Growth plugin as a whole remains in progress. Scope documented here does not encompass the entire long-term roadmap; see [Current Status and Testing](/en/phases/status).

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Explore](/en/plugins/explore)
- [Battle](/en/plugins/battle)
- [Save](/en/plugins/save)
- [Phase 3 Gameplay and Content](/en/phases/phase-3)
- [Slots and Implementation Slots](/en/concepts/slots)

## Awakening, equipment and skills

`growth:awakenings` entries are `{ profile, tier, table, level, flag, cost }`. `growth:stats.awaken(target)` requires the current tier to be at its level cap, validates the next tier and costs before writing, preserves old tier levels, and emits `{ target, previousTier, tier, table, cost }`. The next tier uses its own level flag, defaulting to 1 without writing that default.

`growth:equipments` entries are `{ name, description?, stats, count }`. Profiles map equipment IDs to worn flags through `equipments`. The same-named service offers `list`, `balance`, `grant`, `equipped`, `equip`, and `unequip`. Equipment is shared across all profiles: existing uses plus the requested use must fit the owned count. Wearing does not consume inventory. Lowering inventory externally leaves existing uses intact. Attributes add equipment stats to the formula output, with finite-number validation before committing.

`growth:skill-ups` entries are `{ target, skill, level, cap, costs }`; cap is at least 2 and costs covers every current level from 1 through cap−1. The service offers `read(target, skill)`, `enhance(target, skill)` and `list(target)`. Read results contain `{ target, skill, level, cap, next? }`, where next is `{ level, cost }`. Growth validates skill IDs structurally. Battle supplies combat semantics through explicit active-skill bindings and complete per-level cooldown/effect tables; see [Active skill levels](/en/plugins/battle#active-skill-levels).

The screen has keyboard-accessible awakening, equipment and skill controls, live results and flag subscriptions. All progress uses existing flags and Save. Missing awakening definitions cause explicit errors both within a session and after restart. Dependencies survive saves made while the pack is absent; restoring a compatible definition allows reads without changing progress.

2026-11-10 verification: full Node/system Edge regression passed 1322 tests with 87 skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 468 shared contract tests with 2 skips, including the 13 awakening, equipment and skill cases. Type checking, frontend debug build and both native builds passed. Keyboard and screen behavior were tested in system Edge; native contract results do not imply a separate native screen acceptance run. This initial run preceded the restart protection verified below.

## Missing definitions after restart

The optional save field `growth` contains `{ schema: 2, awakenings: [{ id, profile, tier, flag }], skillUps: [{ id, target, skill, flag }], unresolvedUnits?, unresolvedSkillUnits? }`. Progress remains in flags. The closed service `growth:save` exposes `snapshot(flags)` and `restore({ growth?, flags, units })`; snapshots use the final flags after save-field resolution. Malformed metadata is rejected before state restoration, and codecs that drop it cannot save.

A missing recorded awakening definition blocks the affected target's stat reads, leveling, awakening, stat-dependent equipment validation and linked battle setup. Unrelated targets remain available. Saving again while the pack is missing retains protection, and loading another slot replaces the diagnostic context.

Legacy saves without this field are checked against their original unit IDs and versions. Missing or mismatched units conservatively block all Growth stat calculations because affected targets cannot be identified. The full original unit list survives subsequent saves in `unresolvedUnits`; temporary definitions are not learned while verification remains incomplete. Reinstalling all original units and versions restores interpretation. Flags and unrelated functionality remain available.

New writes use schema 2; readers accept older saves without this field and schema 1. Older programs reject schema 2. Skill dependencies record the upgrade entry, target, skill and level flag, not a second copy of the level. Snapshots use final save-field values, retaining explicitly stored level 1 while omitting an unwritten default. Missing entries or incompatible flag bindings block affected skill reads, enhancements and bound battle setup; a target's list also reports missing definitions. Other confirmed skills remain usable. Restoring compatible definitions resumes the saved level without charging materials or emitting notifications.

Saves without skill dependency metadata, including schema 1, must match the complete original unit ID/version list before learning skill bindings. Pending checks survive resaves as `unresolvedSkillUnits`; temporary definitions are ignored and skill operations remain blocked until all original units return. This list is independent of awakening's `unresolvedUnits`, so skill migration alone does not block already-confirmed base stats. Skill operations also honor the target's existing awakening dependency restrictions.

2026-11-10 restart protection verification: Full regression: 1337 passed, 94 skipped. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 478 shared contracts with 3 skips. Each host also passed three stages across actual process restarts: save, load/resave with the definition pack missing, and restart again before restoring the pack. Type checking and frontend/native builds passed. The 3 native skips include the staged restart case, which is run separately with an explicit phase. Growth and Phase 3 as a whole remain in progress.

2026-11-10 active-skill handoff and dependency verification: Full regression: 1365 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 490 shared contracts with 4 conditional skips. Each host passed three actual process-restart stages with both awakening and skill cases: 6 checks per host, no skips. Type checking, frontend and both native builds passed. The two staged restart cases are skipped in the full suite and run separately; two other cases are conditional host skips. Android verification used an emulator.

2026-11-17 Phase 3 closure & Guard proxy re-run: Full regression: 1411 passed, 101 environment-specific skips; Windows 11 WebView2 157 passed 504 shared contracts with 4 conditional skips. All current Growth deliverables (leveling, enhancement, awakening, equipment, skill upgrades, and restart missing-definition protection) and shared exits are closed; Phase 3 is marked "Completed". Growth overall remains "In Progress" because completion of this scope does not deliver every long-term goal; quest completion and static rewards are provided by [Collection](/en/plugins/collection).
