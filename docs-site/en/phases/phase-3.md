---
title: Phase 3 Gameplay & Content
description: Delivery scope, current implementation progress, and exit criteria for combat, exploration, progression, compendiums, and gameplay module slots.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-3) as the authoritative reference.
:::

# Phase 3 Gameplay & Content

2026-11-17: The Guard fine-grained policy tree and runtime Cordis AOP proxy (including `ask-on-use` async-method hybrid escalation) landed and passed dual-end and native-host verification (full regression 1411 passed, 101 skipped; Windows 11 WebView2 157 shared contracts 504 passed, 4 skipped, plus 25/10 host and pack-writer smoke checks; Linux native `src-tauri` 49 passed, Android 4-ABI compile checks and debug APK build passed). Consolidating all registered gameplay, shell UI/skinning, and shared exit criteria, **Phase 3 is now marked "Completed"**.

The optional single-precision formula supports directionless `gather` and multi-target `row` / `column` `pierce` ordinary attacks across passive- and status-free 2-to-14-unit legal formations—evaluating 0–3 surviving targets strictly ordered by ascending core cell with sequential binary32 position-multiplier rounding over one shared random stream—while encounters carrying battle-start critical-hit or one-shot guard passives remain single-target `gather` across all legal 2-to-14-unit splits (retaining per-defender guard charges in live resolution as well as enemy AI and AUTO search, taking one extra variance draw below half the base minimum, and clamping above the cap without extra draws). [Battle reference](/en/plugins/battle)

2026-11-10: The damage implementation slot now has a built-in default and unload fallback inside the existing formula mechanism. Execution and AI/AUTO previews share the selected implementation; successful submissions retain formula provenance and results. Web and native contracts passed. See the [Battle reference](/en/plugins/battle).

2026-11-10: Active skills can bind Growth levels to explicit cooldown/effect tables, resolved once at battle setup. Growth save metadata now writes schema 2, reads legacy saves and protects skill dependencies. Missing definitions block affected skills and battle setup. Shared contracts and actual process-restart checks passed on both hosts. See [Growth](/en/plugins/growth) and [Battle](/en/plugins/battle).

Phase 3 transitions the framework from a visual novel reader to a playable visual novel RPG: combat systems, maps and exploration, character progression, compendiums and shops, and most critically—the third-party module mounting point `gameplay:module@1`. This phase also puts the four-tier extension model to the test against real-world gameplay mechanics for the first time.

**Status: Completed.**

The navigation shell, Home / standalone Settings / Story screens, skinning engine, and built-in default skin are integrated and verified across web and native hosts. Battle S5, strategy replacement lifecycles, reward tables, resolution mechanisms, explicit claim flags, settlement progress, damage implementations, and `battle:growth-links` progression stat handoffs are completed. Extra's `gameplay:module@1`, controlled mounting, and unmount cleanup are verified across signed external plugin fixtures and native hosts. Explore has completed separation of map logic and presentation, 4 hotspot action types, in-session items, deterministic pathfinding, and bidirectional map-to-story transitions. Growth has completed leveling, enhancement, awakening, equipment, skill enhancement, swappable formulas, mechanism mutation, standalone progression UI, and schema 2 restart missing-definition protection. Collection has completed compendiums, quests, shops, and purchase transactions, persisting long-term states via explicit flags through live Save read/writes. All registered deliverables and the four shared exit criteria are closed; activity schedules belong to Phase 5, and quest rewards, exchanges, and persistent continuation are outside the scope of this phase.

## Goals & Non-Goals

**Goals**

- Establish combat host contracts and lifecycles, unifying combat states, turn progression, and settlements.
- Expose damage, hit rates, and rule adjudication through swappable pipelines, enabling Mods to mutate rules under audit compliance.
- Provide the minimal closed loop for map logic, hotspots, scene interactions, and items.
- Establish content registration surfaces for character progression, compendiums, achievements, quests, and shops.
- Establish `gameplay:module@1`, allowing third-party sub-plugins to load and unload independently without impacting the kernel.
- Equip the shell with a navigation stack and skinning capabilities, providing a unified container for gameplay interfaces.

**Non-Goals**

- Do not implement multiplayer combat or leaderboards; registered online contracts such as accounts and event schedules belong to Phase 5.
- Do not implement cloud saves, cross-platform synchronization, or performance tiering; these belong to Phase 4.
- Do not implement complete scenario authoring tools or live-ops backends; these belong to Phase 6.
- Do not check concrete gameplay balance numbers, level stages, or visual assets into the core framework repository; they must ship as data packs or asset packs.

## Covered Large Plugins

| Large Plugin | Phase Responsibility | Current Status |
| :--- | :--- | :---: |
| Battle | Combat host, runtime payload, state machine, rule pipeline, and mechanism slots | Completed (S5, AUTO, in-session sequences, rewards and damage handoff) |
| Explore | Map logic, hotspots, scene clicks, inventory items | Completed (Current map, in-session items, and story navigation scope; no map save protocol) |
| Growth | Character progression and enhancement, attribute scaling | Completed (current leveling, awakening, equipment, skill enhancement and restart missing-definition protection) |
| Collection | Compendiums, achievements, quests, shops | Completed (Phase 3 closed compendiums, quest states & purchases; optional static rewards added 2026-12-02; live events belong to Phase 5) |
| Extra | `gameplay:module@1` and third-party gameplay module fixtures | Completed (Controlled lifecycle scope) |
| Platform | Screen implementations, navigation stack, skins, and data pack default declarations | Completed (Phase 3 navigation, standalone settings, and skinning scope; Phase 4 software capabilities landed, with hardware verification still open) |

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
| Growth / Battle Numerical Interlock | Battle / Growth | `battle:growth-links`; read-only query to `growth:stats.read` | Completed (Explicit attributes, optional levels, sequences, and Save interlock; this row covers base stats, while active skills use separate explicit bindings) |
| Active-skill levels and dependencies | Battle/Growth/Save | In-skill `growth` bindings, level tables and schema 2 skill dependencies | Completed (active-skill handoff, legacy migration and actual restart protection) |
| Compendiums, Quests & Shops | Collection | `archive:entries`, `quest:definitions`, `vendor:items`, `archive:gallery`, `quest:registry`, `vendor:shop`, `core:gallery`, `core:quests`, `core:shop` | Completed (Phase 3 closed compendiums, quest states & purchases; optional static rewards added 2026-12-02; live events belong to Phase 5) |
| Gameplay Module Slot | Extra | `gameplay:module@1` | Completed (Controlled lifecycle scope) |
| Third-Party Plugin Sample | Extra | Loadable and unloadable gameplay module | Completed (Authentic signed external plugin fixture) |
| UI Navigation & Defaults | Platform / ScriptPlay | `core:home`, `core:settings`, `core:story`; user preference precedes `ui:screen-defaults`, falling back to built-in | Completed (Integrated into shell; dual-end & native contracts passed) |
| UI Skinning Engine | Platform / Shell | `ui:skins`; design variables, 9-slices, widget properties, light/dark themes; skin name coverage audit | Completed (Integrated into shell; dual-end & native contracts passed) |
| Built-in Default Skin | Builtin Pack | Automatically applied on first run; explicit choice to disable skin persists without unwanted fallback | Completed (Edge, Windows WebView2, and Android verified) |

## Exit Criteria

- [x] Combat plays through completely from initialization to settlement, with verifiable states and rewards.
- [x] A third-party sub-plugin mounts to `gameplay:module@1`, loads, unloads, and leaves the kernel unaffected (authentic signed external plugin fixture).
- [x] A Mod can replace damage formulas, with mutations audited and cleanly reversible.
- [x] Combat rule pipeline preserves lifecycle contracts when swapping implementations (authentic signed plugin fixture, covering settlement, stop, and unload fallback).
- [x] Loading and unloading gameplay modules leaves zero residual registrations, subscriptions, or resources (real DOM and unload cleanup passed).
- [x] Maps can be triggered via script, with hotspots, in-session inventory, pathfinding, story roundtrips, and tear-down cleanup verified across dual hosts.
- [x] Shared contracts for implemented Phase 3 capabilities pass across Web and host runtimes (full regression 1411 passed, 101 environment-skipped; Windows 11 WebView2 157 passes 504 shared contracts with 4 conditional skips, and MuMu Android 15 / WebView 110 passes 499 shared contracts with 4 conditional skips).

Dual-host and native-host evidence is complete across Extra lifecycle, Mod formula replacement, S5 scope, strategy replacement lifecycles, reward claiming, damage implementation, Explore maps and story navigation, Growth leveling/awakening/equipment/skill enhancement and restart missing-definition protection, Collection compendiums/quests/shop purchases, and Platform navigation and skinning. All four shared exit criteria (contract registration, four-tier classification, Guard fine-grained policy & runtime proxy, and dual-end contract suites) are satisfied; Phase 3 is marked "Completed". Activity schedules belong to Phase 5, and quest rewards, exchanges, and persistent continuation are outside this phase.

## Current Status & Evidence

Guard fine-grained policies, damage implementations, and skill dependencies have been checked against implementations committed as of 2026-11-17. Full regression suites and native-host contracts on Windows 11 WebView2 157 and MuMu Android 15 / WebView 110 have been executed; other items retain historical verification scopes and do not imply live re-runs from the documentation site.

| Evidence Type | Location or Content | Conclusion |
| :--- | :--- | :--- |
| Combat Runtime Payload | `test/unit/battle-runtime.test.ts`, `test/contract/battle.test.ts` | Covers seeds, encapsulation, atomic rollback, end-state, single settlement, snapshot isolation, and replay |
| Mechanism Slot Payload | `test/unit/battle-mechanisms.test.ts` | Initial 8 validation cases correspond to 966 passed, 76 skipped; subsequent additions cover inputs, composition rules, events, RNG handoff, and failure rollback |
| UI Implementations & Navigation | `test/contract/platform.test.ts`, `test/ui/screen-host.test.ts`, `test/unit/story-screen.test.ts` | Covers screen selection, default fallbacks, mount revocations, and story completion notifications |
| Skinning | `test/contract/skin-pipeline.test.ts`, `test/ui/skin-engine.test.ts`, `skin-coverage.test.ts`, `skin-hit-area.test.ts` | Covers live loading chain, style application/removal, skin names, and transparent clickable padding |
| Shell Operations | Historical Edge and Android records in [Current Status & Tests](/en/phases/status) | Navigation, settings, 12 built-in screen coverage checks, back button, and default skins verified live |
| Native Shared Contracts | See [Current Status & Tests](/en/phases/status) | Windows 11 WebView2 157 passes 504 shared contracts (4 skipped) and MuMu Android 15 / WebView 110 passes 499 items (4 skipped); S5, Explore, Growth, Collection, Extra, Platform, and Guard runtime proxy verified |
| Battle Damage Implementations & Formula Records | `test/contract/battle-damage.test.ts`, `test/unit/battle-damage.test.ts`, `test/ui/battle-screen.test.ts` | Nine shared contracts passed on both native hosts, covering selection, unloading, mechanism composition, AI/AUTO, atomic rejection, and formula provenance; seven attack categories and hidden UI diagnostics have additional verification |
| Battle Rewards & Settlement UI | `test/contract/battle-rewards.test.ts`, `test/ui/battle-reward.test.ts` | Covers conditions, resolution, idempotent claiming, pre-check failure, sequence abort, Save roundtrip, and settlement errors |
| Extra Lifecycle | `test/contract/extra.test.ts` | Authentic signed external fixture covers registration, real DOM, exit signals, anomaly cleanup, and unmounting; all 7 passed on both native hosts |
| Explore Maps & Items | `test/contract/explore.test.ts`, `explore-command.test.ts`, `test/ui/explore-screen.test.ts` | Covers 4 action types, notifications, inventory consumption, pathfinding fallback, images, keyboard, story roundtrips, and cleanup; no map saves |
| Growth Restart Protection | `test/contract/growth-save.test.ts`, `save.test.ts`, `growth-restart.test.ts` | Shared contracts and three-stage actual process restarts passed on both native hosts; resaving with missing definitions retains protection |
| Growth Awakening, Equipment and Skills | `test/contract/growth-awaken.test.ts`, `growth-equipment.test.ts`, `growth-skills.test.ts`; keyboard screen tests | 13 added contracts passed on both native hosts, including Save roundtrips; restart protection is covered separately below |
| Growth Leveling & Enhancement | `test/contract/growth.test.ts`, `test/ui/growth-screen.test.ts` | Covers data tables, explicit flags, formula mutation, save roundtrips, real DOM, and keyboard; specialized awakening/equipment coverage appears above |
| Growth / Battle Interlock | `test/unit/battle-growth.test.ts`, `test/contract/battle-growth.test.ts` | Covers explicit links, shared targets, formula replacement, formation ordering, snapshots, sequences, and Save re-starts; dual-host verified |
| Collection Compendiums & Shops | `test/contract/collection.test.ts`, `test/ui/collection-screen.test.ts` | Covers idempotent unlocks, quest states and subsequent optional static reward payouts, pricing, purchases, save roundtrips, real DOM, keyboard, and resize listener cleanup; schedules live in `Online` |

The built-in combat pack triggers from script, settles completely, and writes back results; S5 scenarios, statistics, AUTO mode, and sequences have dual-host and native-host contract coverage. Explore maps/story navigation, Growth leveling/enhancement/awakening/equipment/skill enhancement and missing-definition protection, Collection compendiums/purchases, Extra controlled lifecycle, and Platform navigation/skinning have completed verification, closing all registered Phase 3 deliverables and shared exit criteria.

## Non-Scope Boundaries & Notes

| Topic | Description |
| :--- | :--- |
| Cross-Process Combat Continuation | S5, strategy replacement lifecycles, rewards, and the damage implementation handoff are completed; cross-process combat state resumption is outside Phase 3. |
| Explore Session Boundary | Explore maps, hotspots, items, and pathfinding close within a session; maps and inventory do not write automatically to Save. |
| Quest Rewards & Online Events | Collection compendiums, quest states, and shop purchase transactions closed in Phase 3 (with optional static reward payout added and dual-host verified on 2026-12-02); exchanges remain separately scoped and activity schedules belong to Phase 5. |
| Gameplay Module Async Boundary | Extra controlled lifecycle is completed; asynchronous background work is revoked by the module's own scope without cross-module async suspend protocols. |
| Multi-Platform & Future Adaptation | Input routing, performance tiers, accessibility, cloud saves, and full-platform native automation belong to Phase 4; see [Current Status & Tests](/en/phases/status) and [Phase 4–6](/en/phases/phase-4-6). |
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
