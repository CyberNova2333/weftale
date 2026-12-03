---
title: Slots & Implementation Positions
description: Distinctions between notification and rewrite slots, single vs. multi cardinality in implementation positions, registration, duplicate rejection, and uninstallation fallback.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/slots) as the authoritative reference.
:::

# Slots & Implementation Positions

Large Plugins expose only a carefully constrained set of extension points. Understanding the conceptual distinctions among them is far more important than memorizing their individual names:

- **Services** allow extensions to consume capabilities provided by Large Plugins, accessible via `inject`.
- **Notification Slots** inform extensions of "what has occurred." Their return values do not feed back into mainline execution; attaching to them is always a Plugin behavior.
- **Rewrite Slots** (Mechanism Slots) allow extensions to alter "what the outcome is." Attaching to them is invariably a Mod behavior.
- **Implementation Positions** allow extensions to register "who provides the implementation." Multiple entries can coexist, with one selected by rule or dispatched by name.

Services and notification slots produce no write edges; rewrite slots produce write edges; implementation positions serve as registries for swappable implementations.

## Four Types of Extension Points

| Extension Point | Provided By | Consumed By | Data Direction | Produces Write Edge |
| :--- | :--- | :--- | :--- | :---: |
| Service | Large Plugin via `provide` | Any unit via `inject` | Invocations and returns | No |
| Notification Slot | Large Plugin broadcast | Plugin subscription | One-way event broadcast | No |
| Rewrite Slot | Large Plugin internal mechanism call | Mod hook registration | Input → Rewrite → Output | Yes |
| Implementation Position | Large Plugin registers built-ins; Plugin registers new entries | Large Plugin resolves by name | Registry lookup and selection | No |

Although registering an implementation position undergoes loader manifest verification, it does not alter the behavior of existing nodes, and thus does not count as a write edge. This is why "swapping implementations" remains within the Plugin tier.

## Notification Slots

Notification slots dispatch events via broadcast. Subscribers receive payloads to perform side effects such as logging, analytics, or UI alerts, but **their return values do not feed into the core engine flow**, nor can they halt progression. Before broadcasting, subscriber lists are shallow-copied; if a listener throws synchronously or rejects asynchronously, an alert is logged while other listeners continue to receive notifications.

| Large Plugin | Notification Slot Examples |
| :--- | :--- |
| Kernel | `kernel:on-unit-loaded`, `kernel:on-unit-rejected`, `kernel:on-unit-unloaded` |
| ScriptPlay | `script:on-command`, `script:on-scene-enter`, `script:on-choice`, `script:on-advance` |
| Stage | `stage:on-transition`, `stage:on-cast-change` |

Kernel's three notification payloads are structured as follows:

| Notification | Payload | Trigger Timing |
| :--- | :--- | :--- |
| `kernel:on-unit-loaded` | `UnitInfo` | Unit completes current loading flow |
| `kernel:on-unit-rejected` | `{ id, code }` | Unit is rejected or fails post-load verification |
| `kernel:on-unit-unloaded` | `UnitInfo` | Unit is unloaded |

Receivers of notifications do not need to declare "I want to listen" in their manifests because notifications produce no write edges; however, subscriptions remain bound to scoped lifecycles and automatically detach upon unit uninstallation.

::: warning Common Misconception
"Returning `false` in a notification callback cancels the load" is incorrect. Load decisions finish prior to event dispatch; notifications solely communicate outcomes. Return values are uncontracted and play no role in decision-making.
:::

## Rewrite Slots (Mechanism Slots)

When an internal mechanism reaches a decision juncture, a rewrite slot passes inputs to registered hooks, synthesizing final results through distinct lifecycle phases.

| Phase | Semantics | Stacking Rules |
| :--- | :--- | :--- |
| `before` | Rewrites input | Executed sequentially in load order; preceding output becomes subsequent input |
| `replace` | Replaces execution entirely | Only one permitted per slot simultaneously; a second claimant is rejected with `GUARD_SLOT_REPLACE_TAKEN` |
| `after` | Rewrites output | Executed sequentially in load order; receives both synthesized output and rewritten inputs |

Execution order progresses as follows:

```text
input
  -> before[0] -> before[1] -> ... -> before[n]
  -> replace ? replace(input) : defaultImplementation(input)
  -> after[0] -> after[1] -> ... -> after[m]
  -> output
```

`before` and `after` form sequential waterfalls; `replace` functions as a short-circuit bail where the default implementation is bypassed if present. All three are overlay layers: each hook is anchored to the registrant's effect context; upon uninstallation, hooks are removed from lists or the replacement slot is cleared, instantly reverting subsequent invocations to prior behavior.

### Rules Governing Mechanism Slots

- **Exclusive to Mods.** Attaching a hook to a rewrite slot produces a write edge; the unit is classified as a Mod regardless of whether the slot policy is `public` or `trusted`.
- **No `closed` tier exists.** Any target prohibiting external rewrites must not be declared as a mechanism slot.
- **Contract versions must be pinned.** A Mod's `targets` declaration must specify the contract version of the Large Plugin owning the slot (e.g., `scriptplay@1`); version mismatches result in load rejection rather than silent omission.
- **`replace` is unique per slot.** A second `replace` hook is rejected during admission checks, never loaded to overwrite an existing one.
- **Deterministic stacking order.** `before` and `after` execute strictly in unit load order, not by self-asserted priority integers.

### Examples in Current Contracts

| Large Plugin | Mechanism Slot | Typical Purpose |
| :--- | :--- | :--- |
| ScriptPlay | `script:resolve-command` | Parse and execute script commands |
| ScriptPlay | `script:resolve-condition` | Evaluate branching conditions |
| ScriptPlay | `script:resolve-presentation` | Determine how visual presentations execute |
| ScriptPlay | `script:resolve-flow` | Determine how script progression advances |
| Stage | `stage:resolve-effect` | Parse visual presentation effects |
| Stage | `stage:resolve-composition` | Resolve viewport composition rules |
| Battle | `battle:resolve-turn-order` | Return action sequence order for combat units |
| Battle | `battle:resolve-targeting` | Select targets from candidate entity sets |
| Battle | `battle:resolve-formula` | Return ordered calculation resolution events |

Policies and concrete signatures for these slots are defined in individual plugin pages and source code; see [ScriptPlay](/en/plugins/scriptplay), [Stage](/en/plugins/stage), and [Battle](/en/plugins/battle). Battle's default board strategy and damage pipeline invoke all three mechanism slots for turn order, targeting, and formulas, with explicit output validation. See the Battle page for the verified gameplay scope and remaining exits.

## Implementation Positions

An implementation position is a registry for "swappable implementations," fundamentally structured as a `Map<ImplementationName, Implementation>` paired with resolution rules, rather than a rigid model where "one service name is monopolized by a single provider." This is why swapping implementations can occur without mutating existing node behaviors.

| Concept | Meaning |
| :--- | :--- |
| Implementation Name | Registration key; unique within that implementation position |
| Built-in Entry | Directly registered by the owning Large Plugin; persists with framework lifecycle, unaffected by extension unloads |
| Third-party Entry | Registered by a Plugin; detached with that unit's scope lifecycle |
| Cardinality | `single`: exactly one active at any moment; `multi`: all entries active simultaneously, dispatched by name |
| Unload Behavior | `fallback`: falls back to declared default entry; `vacant`: position becomes vacant |

### Single vs. Multi Cardinality

| Cardinality | Registration | Activation Rule | Consumption Method | Post-Unload State |
| :--- | :--- | :--- | :--- | :--- |
| `single` | May register multiple entries | Exactly one active at any moment | Determined by selection pointer or default entry | Falls back to `default`, or becomes vacant |
| `multi` | May register multiple entries | All entries simultaneously active | Implementation name serves as dispatch key | Entry disappears; other entries unaffected |

Resolution order for generic `single` implementation positions:

| Priority | Source | Explanation |
| :---: | :--- | :--- |
| 1 | Explicit user selection | Points directly to whichever entry the selection pointer targets |
| 2 | Host capability tier match | Participates in selection when entry's `tiers` matches host capability tier |
| 3 | Default entry | Fallback declared in contract `default` |

Generic implementation positions have not yet integrated scene- or data-driven selection declarations. The UI screen implementation position `ui:screen@1` adopts dedicated resolution logic: for identical screen names, resolution follows "user choice → `ui:screen-defaults` data pack declaration → built-in entry → earliest registered entry," bypassing host tier matching; if the chosen implementation is missing, it falls back sequentially. Because `ui:screen@1` has `multi` cardinality, its UI selection logic must not be generalized to all `single` positions. See [Platform](/en/plugins/platform).

Explicit user choices belong strictly to the framework and shell control plane. Plugins and Mods may register implementations, but lack authority to call `select`, UI `choose` / `restore`, or `platform:host.select` on behalf of users; such calls are rejected. UI selections can be persisted by the shell; unmounting an active implementation preserves selection history, automatically resuming adoption when re-mounted.

A `single` implementation position must declare a default entry if its unload behavior is `fallback`, otherwise the contract is invalid.

`multi` positions have no concept of "single active entry": all entries remain concurrently available, and callers resolve by implementation name. For instance, package readers dispatch by `form`, where the format name serves as the implementation name.

### Registration, Name Collisions, and Revocation

Registering a standard implementation position comprises five steps:

1. The unit declares `{ slot, name }` in its manifest `registers`; `translate:codec@1` registrations must also declare `formats`.
2. The unit calls `register(name, impl)` on the implementation position via its service proxy.
3. The loader checks the current caller instance and manifest permission first. Undeclared calls throw `SlotError`; this check does not yet count as a registration.
4. Occupancy and options are checked, and a cleanup handle is attached to the caller's effect before permission and occupancy are checked again.
5. The entry is inserted and recorded as an actual registration, then change notifications run. Unloading or a failure during registration cleans up that exact entry.

Duplicate names are rejected outright; "later registrations overwriting earlier ones" is strictly forbidden:

| Scenario | Result |
| :--- | :--- |
| Collides with built-in entry name | Rejected with `GUARD_SLOT_NAME_TAKEN` |
| Collides with already loaded third-party entry name | Rejected with `GUARD_SLOT_NAME_TAKEN` |
| Same unit registers duplicate name repeatedly | Rejected |
| Re-registering identical name after uninstallation | Permitted; previous entry was revoked with its scope |

Calling `register` without prior declaration in the manifest raises a call-site error. Post-load verification additionally checks for "declared in manifest but never registered," unmounting the offending unit. This bidirectional audit turns `registers` into a binding promise rather than a passive suggestion.

Standard implementation and mechanism slots do not count duplicate names, occupied slots, or getter/effect failures before insertion as completed registrations. Post-load verification tracks actions that actually occurred for that loaded instance; removing an entry does not turn this history into a count of current entries.

Activation and removal audits for trusted mechanism hooks are paired by individual request. Multiple hooks for the same action keep separate records, and repeated cleanup cannot remove another hook's audit. If an entry became active before a notification failure or synchronous unload removed it, its actual ON/OFF pair remains. Cleanup covers framework-managed entries and audits; it does not roll back other side effects in listeners or arbitrary JavaScript.

### Unload Fallback

Uninstallation behaviors are contractually fixed by Large Plugins; Plugins cannot choose their own:

| `onUnload` | Post-Unload State | Applicability |
| :--- | :--- | :--- |
| `fallback` | Reverts to contract-declared `default` entry; may become vacant if default is also removed | Positions with stable fallback implementations |
| `vacant` | Implementation name vanishes; callers must handle missing entries | On-demand extension positions without defaults |

Built-in entries never unload with extensions. Taking `kernel:pack-reader@1` as an example: it is `multi`, `onUnload: vacant`, with built-in `directory`, `zip`, and `builtin` forms. Third parties can register a new format name; upon unload, that format becomes unavailable while the three built-in formats persist. See [Kernel](/en/plugins/kernel).

::: warning Common Misconceptions
- **"`single` means only one implementation can be registered."** It means only one is active at any single moment; multiple implementations can be registered concurrently and switched via selection pointers.
- **"Duplicate name registration overwrites the previous implementation, which is how you swap implementations."** Duplicate names are rejected. Overwriting an active implementation is a Mod behavior, not Plugin registration.
- **"Implementation positions can be added arbitrarily by plugins."** The names and count of implementation positions are fixed by Large Plugins; creating a new position requires architectural modification of the Large Plugin.
:::

## Swapping Implementations vs. Mutating Mechanisms

| Approach | Behavior | Tier |
| :--- | :--- | :--- |
| Register to an implementation position, selected by user or control plane | Multiple implementations coexist; unit registers only, cannot select for user | **Plugin** |
| Unload active provider and replace with custom provider | Alters observable behavior of existing nodes | **Mod** |
| Attach hook to a mechanism slot | Rewrites mechanism calculation results | **Mod** |

When making design choices, ask one fundamental question: **"Am I changing how this feature operates, or who implements this specific sub-task?"** The former attaches to mechanism slots; the latter registers to implementation positions.

## Relationship to the Loading Pipeline

Slot registration, write edge audits, and post-load verification take place within the loading pipeline. The admission phase verifies:

- Whether the anchor point is declared in the Root Plugin Manifest (RPM), rejecting with `GUARD_SLOT_UNDECLARED` otherwise;
- If the target policy is `closed`, reject with `GUARD_POLICY_CLOSED`;
- If the `replace` slot is occupied, reject with `GUARD_SLOT_REPLACE_TAKEN`;
- If the implementation name collides, reject with `GUARD_SLOT_NAME_TAKEN`;
- Whether a Mod pins the contract version of the owning Large Plugin, rejecting with `GUARD_CONTRACT_INCOMPATIBLE` otherwise.

For evaluation sequence and rollback behaviors upon failure, see [Loading Pipeline & Guard](/en/architecture/loader-guard); for reason code specifications, consult [Error Reason Codes](/en/reference/error-codes).

## Related Pages

- Write edge definitions and policies: [Policy & Write Edges](/en/concepts/policy-and-writes).
- Why Large Plugins fixate these names: [Large & Small Plugins](/en/architecture/large-plugins).
- How the Root Plugin Manifest locks anchor points: [Root Plugin Manifest (RPM)](/en/architecture/rpm).
- Comprehensive list of slots and implementation positions: [Large Plugins Summary](/en/plugins/).
