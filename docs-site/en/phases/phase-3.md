---
title: Phase 3 Gameplay & Content
description: Delivery scope, current implementation progress, and exit criteria for combat, exploration, progression, compendiums, and gameplay module slots.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-3) as the authoritative reference.
:::

# Phase 3 Gameplay & Content

2026-11-10: The damage implementation slot now has a built-in default and unload fallback inside the existing formula mechanism. Execution and AI/AUTO previews share the selected implementation; successful submissions retain formula provenance and results. Web and native contracts passed. Phase 3 remains in progress. See the [Battle reference](/en/plugins/battle).

2026-11-10: Active skills can bind Growth levels to explicit cooldown/effect tables, resolved once at battle setup. Growth save metadata now writes schema 2, reads legacy saves and protects skill dependencies. Missing definitions block affected skills and battle setup. Shared contracts and actual process-restart checks passed on both hosts; Phase 3 remains in progress. See [Growth](/en/plugins/growth) and [Battle](/en/plugins/battle).

Phase 3 transitions the framework from a visual novel reader to a playable visual novel RPG: combat systems, maps and exploration, character progression, compendiums and shops, and most critically—the third-party module mounting point `gameplay:module@1`. This phase also puts the four-tier extension model to the test against real-world gameplay mechanics for the first time.

**Status: In Progress.**

Currently landed: the navigation shell, Home / standalone Settings / Story screens, skinning engine, and built-in default skin. Battle S5 and strategy replacement lifecycles have completed verification, alongside reward tables, resolution mechanisms, explicit claim flags, and settlement progress; the newly added `battle:growth-links` reads explicitly associated progression stats at combat start. Extra's `gameplay:module@1`, controlled mounting, and unmount cleanup have landed, validated through signed external plugin fixtures across contracts and two native host environments. Explore has completed separation of map logic and presentation, 4 hotspot action types, in-session items, deterministic pathfinding, and bidirectional map-to-story transitions. Growth has landed leveling and enhancement, explicit flags, swappable formulas, mechanism mutation, save roundtrips, and a standalone progression UI. Collection has completed compendiums, quests, shops, and purchase transactions, persisting long-term states via explicit flags through live Save read/writes. Phase-wide acceptance still needs a consolidated mapping of current deliverables to shared exit criteria. Activity schedules belong to Phase 5; exchanges and persistent continuation are outside the current scope and do not add Phase 3 exit requirements.

## Goals & Non-Goals

**Goals**

- Establish combat host contracts and lifecycles, unifying combat states, turn progression, and settlements.
- Expose damage, hit rates, and rule adjudication through swappable pipelines, enabling Mods to mutate rules under audit compliance.
- Provide the minimal closed loop for map logic, hotspots, scene interactions, and items.
- Establish content registration surfaces for character progression, compendiums, achievements, quests, and shops.
- Establish `gameplay:module@1`, allowing third-party sub-plugins to load and unload independently without impacting the kernel.
- Equip the shell with a navigation stack and skinning capabilities, providing a unified container for gameplay interfaces.

**Non-Goals**

- Do not implement multiplayer combat, leaderboards, or live online events; these belong to Phase 5.
- Do not implement cloud saves, cross-platform synchronization, or performance tiering; these belong to Phase 4.
- Do not implement complete scenario authoring tools or live-ops backends; these belong to Phase 6.
- Do not check concrete gameplay balance numbers, level stages, or visual assets into the core framework repository; they must ship as data packs or asset packs.

## Covered Large Plugins

| Large Plugin | Phase Responsibility | Current Status |
| :--- | :--- | :---: |
| Battle | Combat host, runtime payload, state machine, rule pipeline, and mechanism slots | Completed (current S5, AUTO, in-session sequences, rewards and damage handoff; phase-wide acceptance is separate) |
| Explore | Map logic, hotspots, scene clicks, inventory items | Completed (Current map, in-session items, and story navigation scope; no map save protocol) |
| Growth | Character progression and enhancement, attribute scaling | Completed (current leveling, awakening, equipment, skill enhancement and restart missing-definition protection) |
| Collection | Compendiums, achievements, quests, shops | Completed (Current compendium, quest, and purchase transaction scope; quest rewards not implemented; activity schedules belong to Phase 5) |
| Extra | `gameplay:module@1` and third-party gameplay module fixtures | Completed (Controlled lifecycle scope) |
| Platform | Screen implementations, navigation stack, skins, and data pack default declarations | In Progress (Integrated into shell; Phase 4 platform adaptation unwritten) |

## Deliverables Checklist

| Deliverable | Large Plugin | Key Interface or Artifact | Status |
| :--- | :--- | :--- | :---: |
| Combat Runtime Payload & State Machine | Battle | `BattleSpec`, immediate / full-turn `BattleAction`, `BattleFrame` with explicit RNG; `idle` / `active` / `ended` / `settled` | Completed (Dual-host contract verified) |
| Combat Rule Pipeline | Battle | `battle:disc-policy@1` (defaults to `builtin`); single action validates entire set, failures revert to pre-call state | Completed (Built-in pipeline and Mod mutation verified) |
| Mechanism Slot Payload & Validation | Battle | Order must be unit permutation, targets must be candidate subset, events preserve return order; slots cannot mutate `BattleFrame` directly | Completed (Payload and composition rules contract-verified) |
| End Game & Settlement Boundaries | Battle | Rejects new actions once rule yields `result`; initial settlement notifies exactly once, repeat calls return independent identical copy | Completed (Composition rule verified) |
| Combat AI & Damage Pipeline | Battle | `battle:ai@1`, `battle:damage-pipeline@1` | Completed (current built-in AI, damage selection and fallback, mechanism composition and preview constraints; Web and native contracts passed) |
| Combat Rules & Rewards | Battle | Default turn progression, damage, victory/defeat rating, `battle:rewards`, reward parsing, and progress writing | Completed (current S5 rules, statistics, rewards and damage handoff) |
| Maps & Exploration | Explore | `explore:maps`, `explore:presentations`, `explore:items`, `map:logic`, `core:explore`, `explore:map` | Completed (Map, in-session items, and story navigation scope; passed on both native hosts) |
| Leveling & Enhancement | Growth | `growth:profiles`, `growth:tables`, `growth:items`, `growth:stats`, `growth:formula@1`, `core:growth` | Completed (current leveling, awakening, equipment, skill enhancement and dependency protection) |
| Growth / Battle Numerical Interlock | Battle / Growth | `battle:growth-links`; read-only query to `growth:stats.read` | Completed (Explicit attributes, optional levels, sequences, and Save interlock; specialized awakening/equipment coverage appears above) |
| Active-skill levels and dependencies | Battle/Growth/Save | In-skill `growth` bindings, level tables and schema 2 skill dependencies | Completed (active-skill handoff, legacy migration and actual restart protection) |
| Compendiums, Quests & Shops | Collection | `archive:entries`, `quest:definitions`, `vendor:items`, `archive:gallery`, `quest:registry`, `vendor:shop`, `core:gallery`, `core:quests`, `core:shop` | Completed (Compendiums, quests, and purchase transaction scope; quest rewards not implemented; activity schedules belong to Phase 5) |
| Gameplay Module Slot | Extra | `gameplay:module@1` | Completed (Controlled lifecycle scope) |
| Third-Party Plugin Sample | Extra | Loadable and unloadable gameplay module | Completed (Authentic signed external plugin fixture) |
| UI Navigation & Defaults | Platform / ScriptPlay | `core:home`, `core:settings`, `core:story`; user preference precedes `ui:screen-defaults`, falling back to built-in | Testing (Integrated into shell) |
| UI Skinning Engine | Platform / Shell | `ui:skins`; design variables, 9-slices, widget properties, light/dark themes; skin name coverage audit | Testing (Integrated into shell) |
| Built-in Default Skin | Builtin Pack | Automatically applied on first run; explicit choice to disable skin persists without unwanted fallback | Testing (Edge and Android verified) |

## Exit Criteria

- [x] Combat plays through completely from initialization to settlement, with verifiable states and rewards.
- [x] A third-party sub-plugin mounts to `gameplay:module@1`, loads, unloads, and leaves the kernel unaffected (authentic signed external plugin fixture).
- [x] A Mod can replace damage formulas, with mutations audited and cleanly reversible.
- [x] Combat rule pipeline preserves lifecycle contracts when swapping implementations (authentic signed plugin fixture, covering settlement, stop, and unload fallback).
- [x] Loading and unloading gameplay modules leaves zero residual registrations, subscriptions, or resources (real DOM and unload cleanup passed).
- [x] Maps can be triggered via script, with hotspots, in-session inventory, pathfinding, story roundtrips, and tear-down cleanup verified across dual hosts.
- [x] Shared contracts for implemented Phase 3 capabilities pass across Web and host runtimes (full regression 1392 passed, 101 environment-skipped; native hosts 499 passed, 4 conditionally skipped).

Dual-host evidence exists for Extra lifecycle, Mod formula replacement, S5 scope, strategy replacement lifecycles, and Explore maps; Growth leveling and Collection compendiums/purchases have also completed current-scope verification. Battle rewards and Growth stat handoffs have passed shared contracts in Windows WebView2 and the Android emulator. Phase 3 remains "In Progress" while registered deliverables, shared exit criteria and screen acceptance scopes are consolidated. Activity schedules, exchanges and persistent continuation are not required exits for this scope.

## Current Status & Evidence

Damage implementations and skill dependencies have been checked against implementations committed as of 2026-11-10. The damage implementation batch on that date ran full regression suites and native-host contracts on Windows WebView2 and MuMu Android 15 / WebView 110; other items retain historical verification scopes and do not imply live re-runs from the documentation site.

| Evidence Type | Location or Content | Conclusion |
| :--- | :--- | :--- |
| Combat Runtime Payload | `test/unit/battle-runtime.test.ts`, `test/contract/battle.test.ts` | Covers seeds, encapsulation, atomic rollback, end-state, single settlement, snapshot isolation, and replay |
| Mechanism Slot Payload | `test/unit/battle-mechanisms.test.ts` | Initial 8 validation cases correspond to 966 passed, 76 skipped; subsequent additions cover inputs, composition rules, events, RNG handoff, and failure rollback |
| UI Implementations & Navigation | `test/contract/platform.test.ts`, `test/ui/screen-host.test.ts`, `test/unit/story-screen.test.ts` | Covers screen selection, default fallbacks, mount revocations, and story completion notifications |
| Skinning | `test/contract/skin-pipeline.test.ts`, `test/ui/skin-engine.test.ts`, `skin-coverage.test.ts`, `skin-hit-area.test.ts` | Covers live loading chain, style application/removal, skin names, and transparent clickable padding |
| Shell Operations | Root README Edge and Android records | Navigation, settings, 12 built-in screen coverage checks, back button, and default skins verified live |
| Native Shared Contracts | See [Current Status & Tests](/en/phases/status) | Native hosts pass 499 items each (4 conditionally skipped); S5, Explore, Growth, Collection, strategy replacement, and rewards verified |
| Battle Rewards & Settlement UI | `test/contract/battle-rewards.test.ts`, `test/ui/battle-reward.test.ts` | Covers conditions, resolution, idempotent claiming, pre-check failure, sequence abort, Save roundtrip, and settlement errors |
| Extra Lifecycle | `test/contract/extra.test.ts` | Authentic signed external fixture covers registration, real DOM, exit signals, anomaly cleanup, and unmounting; all 7 passed on physical hosts |
| Explore Maps & Items | `test/contract/explore.test.ts`, `explore-command.test.ts`, `test/ui/explore-screen.test.ts` | Covers 4 action types, notifications, inventory consumption, pathfinding fallback, images, keyboard, story roundtrips, and cleanup; no map saves |
| Growth Restart Protection | `test/contract/growth-save.test.ts`, `save.test.ts`, `growth-restart.test.ts` | Shared contracts and three-stage actual process restarts passed on both native hosts; resaving with missing definitions retains protection |
| Growth Awakening, Equipment and Skills | `test/contract/growth-awaken.test.ts`, `growth-equipment.test.ts`, `growth-skills.test.ts`; keyboard screen tests | 13 added contracts passed on both native hosts, including Save roundtrips; restart protection is covered separately below |
| Growth Leveling & Enhancement | `test/contract/growth.test.ts`, `test/ui/growth-screen.test.ts` | Covers data tables, explicit flags, formula mutation, save roundtrips, real DOM, and keyboard; specialized awakening/equipment coverage appears above |
| Growth / Battle Interlock | `test/unit/battle-growth.test.ts`, `test/contract/battle-growth.test.ts` | Covers explicit links, shared targets, formula replacement, formation ordering, snapshots, sequences, and Save re-starts; dual-host verified |
| Collection Compendiums & Shops | `test/contract/collection.test.ts`, `test/ui/collection-screen.test.ts` | Covers idempotent unlocks, quest states, pricing, purchases, save roundtrips, real DOM, keyboard, and resize listener cleanup; rewards/schedules open |

The built-in combat pack triggers from script, settles completely, and writes back results; S5 scenarios, statistics, AUTO mode, and sequences have dual-host and native-host contract coverage. Explore maps/story navigation, Growth leveling/enhancement, and Collection compendiums/purchases have completed current-scope verification. Awakening, equipment, skill enhancement and missing-definition protection have their own acceptance evidence. They should not be grouped under unfinished progression. Phase-wide acceptance must follow registered deliverables and shared exit criteria, without adding unregistered future features.

## Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| Concrete Combat & Rewards | S5, strategy replacement lifecycles, rewards and the damage implementation handoff are verified for the current scope. Cross-process combat continuation is outside this scope and is not an additional exit requirement. |
| Explore Persistence & Advanced Progression | Current in-session Explore scope completed; maps and inventory do not write automatically to Save. Growth leveling/enhancement and current Battle stat interlocks completed; awakening, equipment and skill upgrades are implemented; restart missing-definition protection is implemented. |
| Compendiums & Shops | Collection compendiums, quests and purchases are implemented. Claiming a quest currently changes its state without granting rewards. Quest rewards and exchanges require separate registration; activity schedules belong to Phase 5. |
| Gameplay Module Boundaries | Extra controlled lifecycle completed; asynchronous background work is revoked by module's own scope; no async suspend protocol exists in this phase. |
| UI Verification Limits | Navigation, standalone settings, and skinning integrated; existing screen tests cannot substitute for comprehensive gameplay exits or full native platform verification. |
| Scope Creep | Gameplay design easily confuses "framework capability" with "sample content"; sample code must retain strictly minimal verifiable datasets. |

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 2: Staging & Audio](/en/phases/phase-2)
- [Phase 4–6: Platform, Online & Creation](/en/phases/phase-4-6)
- [Battle Large Plugin](/en/plugins/battle)
- [Explore Large Plugin](/en/plugins/explore)
- [Growth Large Plugin](/en/plugins/growth)
- [Collection Large Plugin](/en/plugins/collection)
- [Extra Large Plugin](/en/plugins/extra)
- [Platform Large Plugin](/en/plugins/platform)
- [Planned Large Plugins](/en/plugins/planned)
- [Slots & Implementation Positions](/en/concepts/slots)
- [Policy & Write Edges](/en/concepts/policy-and-writes)
- [Current Status & Tests](/en/phases/status)
