---
title: Battle
description: Battle runtime payload, explicit PRNG state, endgame and reward settlement, rule pipeline, and I/O validation for mechanism slots.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/battle) as the authoritative reference.
:::

# Battle

Battle provides combat lifecycles, state snapshots, rule pipelines and mechanism validation. Its built-in disc policy runs complete battles. Damage implementations, formula Mods and AI previews compose through explicit boundaries; successful actions commit once and failed actions preserve the previous state.

Mechanism payloads were originally registered against code baseline `9caf58c`; this page incorporates subsequent commits adding input validation and synthetic rule tests. Contract declarations strictly adhere to `src/core/battle/contract.ts`, runtime payloads are defined in `runtime.ts`, and mechanism types and validations reside in `mechanisms.ts`.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `battle@1` |
| Current Status | In Progress |
| Source Directory | `src/core/battle` |
| Page Positioning | Explains supported runtime boundaries, rule and mechanism handoffs, and gameplay elements pending delivery |

## Public Interfaces

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `battle:host` | Service | `trusted` | `start`, `dispatch`, `settle`, `stop` |
| `battle:state` | Service | `trusted` | `snapshot()` returns an isolated deep copy of current battle state |
| `battle:rewards` | Public registry & trusted service | Entries `public`; Operations `trusted` | Reward table loading, subscription queries, and `claim(reward, result)`; explicit surfaces retain loading authorization |
| `battle:resolve-reward` | Mechanism slot | `trusted` | Receives `{ reward, result, items }`, outputs actual rewards `{ items }` |
| `battle:growth-links` | Registry | `public` | Explicitly associates player units with Growth targets; reads declared attributes at start, optionally linking active level |
| `battle:resolve-formula` | Mechanism slot | `trusted` | Receives state, action, actor, and targets, outputs event list |
| `battle:resolve-turn-order` | Mechanism slot | `trusted` | Receives state and actionable units, outputs unit sequence |
| `battle:resolve-targeting` | Mechanism slot | `trusted` | Receives state, action, actor, and candidate targets, outputs target subset |
| `battle:on-turn` | Notification | — | Payload is `BattleSnapshot` following successful commit |
| `battle:on-action` | Notification | — | Payload is the submitted `BattleAction` wrapper |
| `battle:on-settle` | Notification | — | Payload is `BattleResult` from initial settlement |
| `battle:disc-policy@1` | Implementation slot (single) | `public` | Default `builtin`, falls back on unmount |
| `battle:ai@1` | Implementation slot (single) | `public` | Built-in heuristic search entry, supporting enemy single actions and AUTO full action groups; falls back on unmount |
| `battle:damage-pipeline@1` | Implementation slot (single) | `public` | Default `builtin`, unload fallback; synchronous `resolve(input)` for execution and expectation previews |

## Selecting a damage implementation

`battle:damage-pipeline@1` is a public, single implementation slot with `builtin` as its default and the fallback when a selected external Plugin entry is unloaded. A Plugin registers an entry; the user selects it through the existing implementation controls. Plugins cannot select on the user's behalf or replace the built-in entry by registering the same name.

```ts
interface DamageInput extends FormulaInput {
  readonly expected: boolean
}
interface DamagePipeline {
  resolve(input: DamageInput): FormulaOutput
}
```

`resolve` synchronously receives an isolated read-only copy and returns the existing `events` and optional `random` fields. `builtin` preserves the existing formula and values. Custom disc policies decide whether to use this interface and agree on their data format with the implementation.

Each action submission uses one selected implementation for allied and enemy attacks, counters, follow-up attacks, and AI/AUTO previews. The reference is released after the submission; the next submission reads the selection again. Switching away and back during execution rejects the submission. Registering unrelated, unselected entries does not interrupt it.

The mechanism wraps the implementation: `before → selected damage implementation → after`. With a replace hook, it becomes `before → replace → after`; the displaced implementation is not executed. For example, selecting an external Plugin entry A, loading a formula replace Mod, unloading the Mod, then unloading A's Plugin produces the sequence A → Mod → A → builtin.

- `expected: true` requests an expectation preview. Neither the implementation nor the final mechanism output may contain `random`, even with an unchanged state. Changing a hint inside frame data cannot override the caller's mode.
- Missing methods, asynchronous results, exceptions, sparse event arrays, non-cloneable data, invalid targets and invalid random states reject calculation. Implementation output is validated before after hooks, so an after hook cannot repair an invalid implementation result. After hooks receive an independent mutable copy, preserving existing in-place event adjustments before final validation.
- Final events are checked against the original target set. Any failure rolls back the whole action, including state, randomness, statistics and logs, without success notifications.
- `builtin` attack formulas cover ordinary cards, finishers, avatars, counters and follow-up attacks. Poison, self-damage, barriers and the other attack stages retain their existing responsibilities.

The latest successful submission's `PackState.log` includes `t: 'formula'` records containing `slot`, actual `source`, the original input summary `input`, final `events`, and formula-stage `random: { before, after }`. The source is either `{ kind: 'implementation', name }` or `{ kind: 'replace' }`; replacement does not invent an implementation or Mod name. Previews do not append records, and the screen does not display diagnostic fields. These records are not standalone replay saves.

`guard:report` continues to record trusted write activation and removal; formula results belong to the battle snapshot. Implementation: `src/core/battle/damage.ts`. Shared contracts: `test/contract/battle-damage.test.ts`.

### Retargeting within an attack group

Before invoking the targeting mechanism for each hit, the built-in policy checks the living opposing candidates again. If an earlier hit defeated the original target, it selects the living candidate with the lowest core-cell index and clears the old target's explicit cell. Before hooks receive the updated `current.target`, and coverage starts from the new target's core cell. A still-valid target retains its explicit cell and strict validation. With no candidates, the existing empty-target or battle-ending rules apply.

This rule serves both the default formula and selected implementations. A Mod may still return a valid subset or no targets; its output order does not change the geometric origin. Existing multi-cell coverage for valid targets is preserved.

### binary32-basic: a restricted single-precision implementation

`binary32-basic` is an additional built-in entry; registering it does not change the default selection. The framework control plane enables it with `select('binary32-basic')`. Calling `select('builtin')` or `select(undefined)` restores the original implementation. The entry lives with the Battle root plugin and cannot be individually unloaded like an external Plugin entry.

#### Rosters without critical-hit or guard passives

| Supported scope | Conditions |
| --- | --- |
| Battle and units | Built-in `format: 1`, 1–5 allies and 1–9 enemies (2–14 total); globally unique IDs and one core cell per unit in 0–8. Cells cannot overlap on the same side; opposing sides may use the same index. Five directionless `gather` cards or `'row'` / `'column'` `pierce` cards per unit, with `deal.hand >= 3` |
| Attributes and effects | Nonnegative int32 attack, defense, HP and maximum HP; all units use element `none`. No finisher or avatar definitions, skills, passives, statuses, card bonuses, relay damage or effects, stacks, or per-cell defense. Normal MP and gauge accumulation is allowed. Any passive or status anywhere on the roster restricts the encounter to single-target `gather` and rejects `pierce` |
| Current attack | Directionless `gather` or `'row'` / `'column'` `pierce` (`slash` / `backslash` and other kinds stay out of scope), valid position and combo, `chain = -1`, and zero relay damage. `gather` handles one opposing core cell; `pierce` targets 0–3 surviving (`hp > 0`) opposing core cells on the primary target's row or column sorted strictly ascending by `cell`, with zeroed four-flag target rolls, no `varianceWord`, and no linear or per-cell status rolls |

Roster counts, identity, occupied cells and supported-domain checks cover every unit, including defeated and uninvolved members. Reordering the list does not change attack/defense bindings, while `pierce` includes only surviving opponents (`hp > 0`) along the selected row or column strictly ordered by ascending `cell`. Normal MP and gauge growth, and existing actor handoffs with no additional damage or effects, remain allowed. `slash` / `backslash` pierce lines, multi-cell units, and additional effects remain outside this implementation's scope.

The rules must also meet restricted numeric conditions: `baseMin >= 1` and `max >= baseMin`, both nonnegative int32 values exactly representable in binary32; `theoreticalMin = baseMin / 2`. The variance interval lies within `[0, 2]` and is symmetric around 1. All four gather coefficients are finite values in `0–100`; when an effect-free roster contains or executes `pierce`, all four `cardBase.pierce` entries must be finite in `0–100` and all three `piercePosition` entries must be finite in `1–100`. The element-none and ordinary-attack modifiers are absent or 1, and relevant status intervals contain their neutral values. See `src/core/battle/README.md`, `pack/binary32-basic.ts` and `pack/binary32-scalar.ts` for the complete bounds and arithmetic steps.

Calculation rounds to binary32 at specified steps: variance multiplies first, then the card coefficient; for `pierce`, any `piercePosition[position]` above `1` multiplies next as a separate rounded binary32 step (without pre-combining the two factors), followed by the upper cap check and a single low-result replacement before rounding to the nearest integer with ties away from zero. Damage events retain the requested integer in target order; HP removal and damage statistics count only HP actually removed, excluding overkill.

Real, non-empty `pierce` calls iterate surviving targets in ascending cell order over one shared Mulberry32 stream: each target consumes one sample, or two when the low-result replacement branch runs, so a target's redraw advances the stream for subsequent targets in the same strike. A zero variance half-width still consumes samples according to the branch taken. This count covers only the formula stage, excluding existing stages such as dealing. `expected: true` evaluates each target with fixed midpoint samples through the full rounding chain: it is a midpoint estimate, not an exact mathematical expectation. It does not advance the real random state and omits `random` entirely. A valid empty target set returns no events and consumes no samples after validating the full roster, current attack and numeric parameters (including `cardBase.pierce` and `piercePosition`). It invents no opposing attributes and performs no variance, damage or integer-conversion calculation.

Inputs after `before` hooks must also satisfy the supported scope. Out-of-domain inputs fail explicitly and use the existing transaction rollback; they never silently switch to `builtin`. A `replace` hook bypasses this implementation. There is no new Shell selection UI or selection persistence, and no guarantee of identical trajectories for the same seed across implementations or versions.

Validation retains `battle-binary32-basic.test.ts`, `battle-binary32-vectors.test.ts` and `battle-damage-stages.test.ts`. Shared contracts cover full-roster validation in `battle-binary32-roster.test.ts`, row/column `pierce` multi-target contracts in `battle-binary32-pierce.test.ts`, actual host multi-turn / mixed-deck / mid-turn KO / AUTO / replay and rollback checks in `battle-binary32-roster-host.test.ts` and `battle-binary32-pierce-host.test.ts`, and target/cell consistency in `battle-targeting-current.test.ts`.

#### Critical hits and single-use guards in a single-cell attack

Encounters with two to fourteen units support any legal split (1–5 allies and 1–9 enemies). Defeated units still count. Both sides draw from the same random sequence, and each defender keeps its own guard charge. When attacks switch from the first defender to the last and back to the first, each hit uses its target’s remaining guard. In a five-on-one encounter, once the lone defender blocks a critical hit, later hits skip that spent guard roll. Once a target is selected, other units’ positions and guard charges do not affect which random values the hit consumes. For neutral, single-cell units, a battle-start passive may grant its owner one critical-hit effect (`crit`) and one single-use critical guard (`crit-guard`). Omit the probability for a full chance or supply a positive probability exactly expressible in thousandths. The gather coefficient can range from 0 to 1. The critical multiplier is 2. After resolving the guard, the formula clamps damage strictly above the configured cap. A hit exactly at the cap resolves directly. Both cases preserve the next random draw.

Each hit draws for variance first. An attacker with a critical-hit effect then rolls for a critical hit. A successful critical roll triggers a guard draw only if the target still has a charge. Blocking spends the charge and applies ordinary damage. A failed block preserves the charge for the next hit. For example, when attacks target A, then B, then A again, spending A’s charge on the first hit leaves B’s charge available. A still has zero charges on the third hit. After applying the effective critical multiplier, damage strictly below half the base minimum takes one more draw. The threshold times the new variance factor replaces the entire hit. At equality the hit resolves immediately. The next attack begins at the first unused draw. Enemy AI and AUTO evaluate the normal and critical outcomes separately at midpoint variance, then weight their rounded damage using each defender’s remaining guard probability.

When this formula runs directly, a `before` hook can adjust supported attack and defence values. Changing the random cursor, sampled word, target or critical result rolls back the entire action. A `replace` hook uses the standard critical and guard rolls and takes over the formula. The contract suites are `battle-binary32-critical.test.ts` and `battle-binary32-critical-host.test.ts`.

## Runtime Payloads

```ts
type BattleData = Readonly<Record<string, unknown>>
type BattleResult = BattleData & { readonly reward?: RewardGrant }

interface BattleSpec {
  readonly seed: number
  readonly data: BattleData
  readonly reward?: string
}

type BattleAction =
  | { readonly kind: 'immediate'; readonly action: BattleData }
  | { readonly kind: 'turn'; readonly actions: readonly BattleData[] }

interface BattleFrame {
  readonly data: BattleData
  readonly random: { readonly algorithm: 'mulberry32'; readonly state: number }
  readonly result?: BattleResult
}

type BattleSnapshot =
  | { readonly status: 'idle' }
  | { readonly status: 'active' | 'ended' | 'settled'; readonly frame: BattleFrame }
```

Outer wrappers are strictly standardized; specific gameplay fields in `data`, individual actions, and results are defined by rules. The framework never infers HP, skills, victory/defeat, or rewards based on arbitrary field names.

| Field | Constraints |
| :--- | :--- |
| `seed`, `random.state` | Integers in range `0`–`4294967295`; missing values, out-of-bounds numbers, or floats are rejected without silent truncation |
| `random.algorithm` | Accepts `mulberry32` only |
| `data`, `action`, each `actions` element, `result` | Structurally cloneable, non-`null`, non-array objects; `{}` is permitted |
| `kind: 'turn'` `actions` | Non-empty ordered array; submits entire group of actions atomically |
| `frame.result` | Returned exclusively by rules; top-level parameters in `start` or `dispatch` cannot force endgame directly |

Immediate actions use `immediate`. Tactical choices requiring joint evaluation use `turn`, submitted only once the full combination is validated. Action wrappers impose no predefined disc counts or balancing constants.

Starting a battle requires an explicit random seed; PRNG state begins from this seed and is captured into snapshots. Rules consuming randomness compute from the active state and return the updated state within `BattleFrame`. The framework never samples seeds implicitly from timestamps or `Math.random`, nor does it advance PRNG state automatically per action.

## Lifecycle and Notifications

<DiagramFrame
  src="/diagrams/battle-lifecycle.html"
  title="Weftale Battle Driver Lifecycle (Interactive Diagram)"
  aspect="1130 / 368"
  new-tab-label="Open Fullscreen in New Window ↗"
/>

> `stop()`: Resets active session state, safely returning to `idle` at any time.

| Invocation | Behavior |
| :--- | :--- |
| `start(spec): Promise<void>` | Validates seed and payload data, creating the active rule pipeline; rejects if already running or if no disc policy is available |
| `dispatch(action): Promise<void>` | Callable only when `active`; hands the entire action wrapper to the pipeline, committing only after validating the complete returned frame |
| `settle(): Promise<BattleResult>` | Callable only after reaching endgame; first call transitions status to `settled`, subsequent calls return independent copies of the identical result |
| `stop(): Promise<void>` | Tears down runtime state and the active pipeline; allows restarting afterwards |
| `snapshot(): BattleSnapshot` | Returns `{ status: 'idle' }` before start or after stop; other states include `frame` |

Once rules return `result`, status transitions to `ended`, rejecting subsequent actions immediately. `settle()` finalizes the outcome already determined by rules; when specifications declare `reward`, rewards are claimed via the reward service and attached as `RewardGrant`, persisting through Save under existing `state:flags` ownership. Reward processing errors return battle outcomes normally and fire initial settlement notifications without forging claim records.

## Reward Claiming and Progression

Data packs provide `battle:rewards` entries under `data/battle/rewards/<ns>/<name>.json`, with stable reward IDs formatted as `<ns>:<name>`. Entry schemas are as follows:

```ts
interface RewardEntry {
  readonly when?: { readonly outcomes: readonly ('win' | 'lose' | 'complete')[] }
  readonly claimed: string
  readonly items?: readonly { readonly flag: string; readonly count: number }[]
}

interface RewardGrant {
  readonly reward: string
  readonly granted: boolean
  readonly claimed: boolean
  readonly items: readonly { readonly flag: string; readonly count: number }[]
}
```

`when.outcomes` must be a non-empty, deduplicated array of outcomes, defaulting to `['win']`. If conditions are unmet, an empty `items` array is returned without writing the claimed flag. Base `items` can be omitted or empty; actual rewards are calculated by `battle:resolve-reward` taking `{ reward, result, items }` and outputting `{ items }`, defaulting to returning the base list verbatim. Mechanisms can generate rewards dynamically based on battle outcomes, turns, or stats, but output must be a non-empty array with unique flags and positive safe integer quantities; exceptions or malformed outputs write no flags.

`battle:rewards.claim(reward, result)` returns a `RewardGrant`. The initial claim evaluates conditions and actual rewards, validates counts, ensures all target flags are mutually distinct, verifies ownership, increments progress item by item, and finally writes `claimed: true`. Redundant claims return `granted: false, claimed: true`, with `items` reflecting the current evaluation rather than historical transaction ledgers. `granted` distinguishes whether writes occurred during this invocation, while `claimed` reflects the active claim status.

`state:flags` does not expose generic transaction APIs; the service pre-checks all predictable rejections before committing item by item, introducing neither extra storage engines nor transactional bypasses. Flags are explicitly declared by entries rather than having the framework heuristically construct player, event, or currency names.

Optional `data.reward` fields in encounters reference reward IDs, handed to the settlement layer via `BattleSpec.reward` without entering unit state or rule tables. In multi-encounter gauntlets, each step claims rewards independently; subsequent encounter failures, retreats, or aborts do not roll back already committed rewards. Re-settling the same step will not duplicate grants. Stopping battles, exiting settlement screens, or unmounting reward entries never clears persistent flags.

The settlement screen continues reusing `core:battle`: displaying awarded items and counts; indicating already-claimed status on duplicate settlements; and rendering error notices without obscuring victory/defeat banners or continue buttons on processing failures. Legacy battles lacking reward specifications preserve original result schemas without displaying reward panels. Daily resets, liveops schedules, token exchanges, gacha pools, and cross-process distributed battle transactions remain outside this scope.

## Growth Stat Interfacing

Entries in the public registry `battle:growth-links` reside at `data/battle/growth-links/<ns>/<name>.json`, explicitly associating player units in built-in battle packs with Growth targets:

```ts
interface GrowthLink {
  readonly unit: string
  readonly target: string
  readonly stats: Readonly<Partial<Record<'hp' | 'atk' | 'def', string>>>
  readonly level?: true
}
```

`stats` must map at least one attribute to a lowercase Growth attribute name; unmapped fields retain their unit base values. Setting `level: true` assigns the active Growth level to `UnitState.level`, without altering ultimate skill levels, abilities, cards, or passive traits. Each active unit supports at most one link; distinct units may share targets, reading each target once per battle initialization.

Battle reads `growth:stats` via Cordis without importing Growth modules directly or mutating static unit tables. Unused links do not block unrelated battles; when an encounter actively utilizes a link, missing Growth services, units, targets, or attributes explicitly aborts battle initialization. Attributes are validated on complete unit clones via `validateUnit`, without automatic rounding, arbitrary multipliers, or implicit additions.

HP determines both starting current HP and maximum HP cap; attack and defense are handed off before applying existing formation formulas. Level-ups, flag mutations, save loads, or tier revocations occurring after battle start do not retroactively alter the active session snapshot, re-reading only on the next battle. Sequential encounters calculate initial stats for each step before carrying forward current HP/MP according to original rules. Stat handoffs write no flags, emit no growth notifications, and add no Save fields or UI screens.

Successful `dispatch` calls successively broadcast `battle:on-action` followed by `battle:on-turn`. The former retains the submitted action wrapper, while the latter reflects the post-commit state. The first invocation of `settle()` emits `battle:on-settle` once; duplicate settlements do not emit repeated notifications.

Reading snapshots, receiving initialization parameters, ingesting actions, or accepting rule outputs always creates structured clones and freezes plain object layers. Snapshots represent isolated deep copies; typed array views within them cannot be made immutable via `Object.freeze` and must be treated as read-only data by convention.

## Active skill levels

A unit's active skill can declare `growth: { target, skill, levels }`. For example, a level-1 row may provide cooldown 4 and attack buff 0.2, while level 2 provides cooldown 2 and buff 0.4. These are explicit content values; the framework does not interpolate. The local active-skill ID need not match the namespaced Growth skill ID.

Every row contains `{ cooldown, effects }`; keys must cover exactly 1 through the Growth cap, cooldown is an integer from 0 through 99, and every effect uses the existing active-skill vocabulary. Battle reads `growth:skill-ups.read(target, skill)` through Cordis, once per distinct pair per setup. Missing services, definitions, unconfirmed dependencies, invalid reads or incomplete tables reject setup without falling back to static values.

Only current allies use bindings. Enemy units with the same ID and unbound skills keep static parameters. No base-stat link is required. Runtime state holds only the selected cooldown and effects, without the binding or full table. Opening half-cooldown uses the selected value. Later enhancement, save loading or definition unloading affects the next battle only; sequences resolve each step again and do not inherit skill cooldown. AUTO uses the same snapshot and still does not automatically cast pre-selection immediate skills.

Save retains skill dependencies across missing-pack resaves and process restarts. This scope covers active skills; it does not change ultimate levels, avatar unlocking, relays or passive abilities.

## Rule Pipeline and Commit Boundaries

Disc policies expose the following interface:

```ts
interface DiscPolicy {
  create(): RulePipeline<BattleFrame, BattleAction, BattleData>
}
```

The default `builtin` entry establishes three stages: `validate`, `resolve`, and `settle`. Rules execute in order of stages, ascending integer priorities, and registration sequence; duplicate rule names are rejected, and revoked rules cease execution immediately. Rules may return updated `state`, subsequent `action` payloads consumed by downstream rules, and `events` appended to the pipeline.

The stage identifier `settle` represents a rule stage within the pipeline capable of producing endgame results; the service method `battle:host.settle()` finalizes and returns outcomes post-endgame. These occur at distinct execution phases.

A `dispatch` call replaces internal state only after the pipeline completes and the returned `BattleFrame` passes full structural validation. If rules throw exceptions or return invalid PRNG states, new states are not committed, and action/turn notifications are suppressed. Rules must return new state objects rather than mutating input objects in place; this commit boundary cannot retract external side-effects produced independently by extension code within the same JavaScript realm.

The default `builtin` policy integrates built-in rules: full turns, statuses, skills, damage, outcomes, and ratings are driven by concrete rules. Callers may substitute the entire rule set via implementation slots; the generic framework never deduces gameplay from field names.

## Three Mechanism Slots

The built-in disc policy invokes all three mechanism slots at its decision points, validates their outputs, and consumes the results. A replacement disc policy chooses when to invoke them; the root runtime's `start`, `dispatch`, and `settle` do not invoke the mechanisms again outside that policy.

Overriding the three mechanism slots is governed by `trusted` policy: mods altering them must be signed by an official manifest publisher or authorized by users during loader adjudication. Standard rule invocations of slots remain unaffected; replacing the complete disc policy continues via `public` slot `battle:disc-policy@1`.

### Inputs and Outputs

| Slot | Input | Output |
| :--- | :--- | :--- |
| `battle:resolve-turn-order` | `{ frame, units }` | `{ order, random? }` |
| `battle:resolve-targeting` | `{ frame, action, actor, candidates }` | `{ targets, random? }` |
| `battle:resolve-formula` | `{ frame, action, actor, targets }` | `{ events, random? }` |

Across common fields, `frame` is a read-only `BattleFrame`, `action` is a `BattleAction`, and `actor` is a string identifier; units, candidate targets, targets, and orders use string arrays. Callers must supply valid inputs, where `units` should represent a non-empty, deduplicated set of actionable units.

All three outputs may return `random: { algorithm: 'mulberry32', state: number }`. If a mechanism consumes randomness, it must compute and return the updated state from input PRNG state, which rules then write into subsequent states; omitting it denotes zero PRNG consumption. Output validation checks algorithms and numeric ranges only, without advancing or consuming PRNG states on behalf of callers.

### Output Validation

`mechanisms.ts` provides three explicit validation functions that callers must invoke upon receiving mechanism results. They are not triggered automatically by slot names or generic typings, nor do they mutate `BattleFrame` directly.

| Validation Function | Rejection Criteria and Preservation Semantics |
| :--- | :--- |
| `readTurnOrder(input, output)` | Rejects empty, duplicate, or invalid unit inputs upfront, requiring `order` to be a complete permutation of input units; missing items, duplicates, foreign IDs, or empty sequences trigger rejection |
| `readTargets(input, output)` | `targets` must be a deduplicated subset of candidate targets; foreign targets trigger rejection rather than silent filtering; empty target sets permitted |
| `readEvents(input, output)` | Validates event fields and target associations entry-by-entry, preserving original sequence ordering |

An empty target array indicates no valid targets for the current action. Rules decide whether to treat this as a miss or reject the submission; single-target or multi-target limits likewise belong to rule logic.

Formula events use the following schema:

```ts
interface BattleEvent {
  readonly type: string
  readonly target?: string
  readonly amount?: number
  readonly tags?: readonly string[]
}
```

- `type` must be a non-empty string without framework-level built-in enums.
- When provided, `target` must belong to the input `targets` array.
- When provided, `amount` must be a finite number; general validation assumes no sign or magnitude restrictions.
- When provided, elements in `tags` must be non-empty strings without duplicates.
- `events` may be empty; multiple events preserve their original sequence, processed by rules to construct new states.

Validation failures throw errors. When rules propagate errors back to `dispatch`, the active submission is rejected; the framework never filters erroneous events to continue blindly. Default built-in rules invoke all three slots and consume events; mod modifications or unmounts of trusted slots leave auditable records.

## Compatibility Changes and Verification Scope

Legacy code invoking `start`, `dispatch`, or consuming snapshots with arbitrary objects must migrate to the payloads described here; disc policies must return the updated pipeline interfaces. The three mechanism slots have transitioned from opaque blobs to concrete input/output types. Because the contract identifier remains `battle@1`, compatibility cannot be determined solely by version strings.

Committed test suites cover:

- `test/unit/battle-runtime.test.ts`: Seed and action validation, rule error and out-of-bounds rejection, endgame constraints, duplicate settlements, snapshot isolation, and synthetic rule replay.
- `test/unit/battle-mechanisms.test.ts`: Non-empty and deduplicated unit inputs, order permutations, target subsets, event fields, and PRNG state checks; synthetic disc policies invoking three slots in sequence, verifying ordered event consumption, PRNG state passthrough/retention, and full rollbacks on foreign IDs or rule-rejected empty targets.
- `test/contract/battle.test.ts`: Root plugin registration, empty snapshots, lifecycle rejections, default entries, and illegal operation rollbacks; complete rules, AUTO, and multi-encounter sequences covered in dedicated contract suites.
- `test/contract/battle-rewards.test.ts`: Real root plugin reward conditions, resolution intercepts, pre-check rejections, idempotent claims, sequence halts, and real Save round-trips; `test/ui/battle-reward.test.ts` verifying settlement UI reward and error rendering, continuation, and dismissal. Full regression passes 1,277 checks with 83 skipped by environment; Windows WebView2 and MuMu Android 15 / WebView 110 pass 448 shared contracts each with 2 skipped, passing all 5 reward contracts.
- `test/unit/battle-growth.test.ts`: Link validation, explicit level toggles, shared targets, unused links, formation ordering, exceptions, and sequence snapshots; `test/contract/battle-growth.test.ts` verifying formulas, tier unmounting, missing services, missing targets, sequences, and real Save round-trips with real Battle/Growth root plugins. Full regression passes 1,296 checks with 84 skipped; both real hosts pass 455 shared contracts with 2 skipped, passing all 7 boundary contracts.

These suites validate generic boundaries and current built-in gameplay. Public examples use synthetic values; they do not imply that private datasets, all proprietary content, or all host targets have been exhaustively tested.

## Currently Unimplemented Scope

- Save ownership and cross-process resumption for battle runtime state; reward claim facts and progress flags are persisted by Save.
- Persistent events, matchmaking, leaderboards, stamina/attempt limits, and liveops business rules are outside the current battle boundary.
- Further combat gameplay extensions. For in-session maps, items, and shopping scopes in Explore and Collection, consult their respective pages. Phase 5 live-ops schedules belong to the completed [Online](/en/plugins/online) scope and are not delivered Battle gameplay.

Battle does not directly depend on Stage, Audio, Save, or Shell; presentation, UI, and reward progression are realized through their respective public interfaces.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Mechanism hooks, single slots, vacant slots, and fallbacks.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Constraints on `public` implementation slots vs `trusted` mechanism slots.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Admission workflow for disc policies and mechanism intercepts.
- [Phase 3 Gameplay and Content](/en/phases/phase-3): Milestone boundaries for battle and extended gameplay.
- [Explore](/en/plugins/explore): Maps, intra-session items, and scenario navigation.
- [Growth](/en/plugins/growth): Levels, enhancements, explicit flags, and standalone growth screens.
- [Collection](/en/plugins/collection): Gallery, quests, shops, and purchase transactions.
- [Planned Plugins](/en/plugins/planned): Registration status of Online.

2026-11-10 active-skill handoff and dependency verification: Full regression: 1365 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 490 shared contracts with 4 conditional skips. Each host passed three actual process-restart stages with both awakening and skill cases: 6 checks per host, no skips. Type checking, frontend and both native builds passed.The two staged restart cases are skipped in the full suite and run separately; two other cases are conditional host skips. Android verification used an emulator. Phase 3 remains in progress.

2026-11-10 damage-pipeline verification: Full regression: 1392 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 499 shared contracts with 4 conditional skips, including all 9 damage-implementation contracts. Type checking, frontend and both native builds passed. Screen checks ran in system Edge; Android validation used an emulator. This batch changes no save format; the two process-restart cases remain conditional skips, with earlier skill-dependency restart evidence recorded separately.

2026-11-17 Phase 3 closure & Guard proxy re-run: Full regression: 1411 passed, 101 environment-specific skips; Windows 11 WebView2 157 passed 504 shared contracts with 4 conditional skips. All Phase 3 registered deliverables and shared exits are closed and Phase 3 is marked "Completed". Battle overall remains "In Progress" for undelivered combat scope such as cross-process resumption; live-ops schedules belong to [Online's completed Phase 5 scope](/en/plugins/online).
