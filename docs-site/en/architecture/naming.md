---
title: Interface Naming Conventions
description: Naming patterns, examples, and validation rules for contract versions, services, notifications, mechanism slots, implementation positions, and capabilities.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/naming) as the authoritative reference.
:::

# Interface Naming Conventions

Interface names are not decorative comments; they are binding components of the contract. Contracts are registered as string literals in `src/core/<plugin>/contract.ts`, generating the Root Plugin Manifest (RPM) at build time and rejecting out-of-contract provides and declarations at runtime. An incorrectly spelled name is not a "style issue"—it causes immediate load rejection.

This page maps to the classifications in [Slots & Implementation Positions](/en/concepts/slots), focusing strictly on naming patterns; policy, cardinality, and unload behaviors are independent declarative fields not encoded into names.

## The Six Name Categories

| Category | Pattern | Examples |
| --- | --- | --- |
| Large Plugin Contract Version | `<plugin>@<major>` | `asset@1`, `scriptplay@1`, `save@1`, `platform@1` |
| Service | `<domain>:<name>` | `asset:acquire`, `script:vm`, `save:slots`, `platform:host`, `text:view` |
| Notification | `<domain>:on-<event>` | `asset:on-invalidate`, `save:on-load`, `script:on-choice`, `platform:on-ui-request`, `audio:on-track-end` |
| Mechanism Slot | `<domain>:<verb>-<object>` | `asset:resolve-path`, `script:resolve-command`, `stage:resolve-composition`, `text:compute-measure`, `save:resolve-field` |
| Implementation Position | `<domain>:<name>@<major>` | `asset:decoder@1`, `stage:cast-renderer@1`, `save:backend@1`, `host:backend@1`, `battle:damage-pipeline@1` |
| Capability | `caps:<name>` | `caps:fs-read`, `caps:net-fetch`, `caps:raw-bytes` |

## Literal Validation Rules

All interface names are mechanically validated against a unified set of rules (`src/shared/contract-decl.ts`):

| Rule | Specification |
| --- | --- |
| Lowercase | Strictly lowercase alphanumeric characters and hyphens; uppercase, underscores, and spaces are rejected |
| Domain Segment | Starts with a letter, containing lowercase letters and digits only |
| Name Segment | Starts with a letter, containing digits and hyphens; consecutive hyphens and trailing hyphens are forbidden |
| Delimiters | Colon (`:`) separates domain and name; at-sign (`@`) indicates versions; `@` appears only at the end of implementation positions and contract versions |
| Major Version | Positive integer starting at `1`; `@0` and omitted versions are rejected |

**Entry names** beneath implementation positions represent a separate naming tier registered by plugins themselves, with relaxed constraints: begins with lowercase alphanumeric, allows dots, underscores, and hyphens, up to 64 characters (e.g., `builtin`, `exact`, `canvas`, `indexeddb`, `webaudio`, `hca-pcm`). Entry names are not interface names; do not conflate them with implementation position identifiers.

## Contract Versions

Pattern: `<plugin>@<major>`.

| Example | Owning Large Plugin |
| --- | --- |
| `asset@1` | Asset Pipeline |
| `scriptplay@1` | ScriptPlay Playback Engine |
| `save@1` | Save & Progression |
| `platform@1` | Platform Host Abstraction |
| `kernel@1` | Kernel |

Rules:

- Contract versions declare the major version only, omitting minor and patch numbers; minor releases do not alter interface names.
- Major versions increment only upon **breaking changes**; the loader accepts the current major version alongside the previous major version (N-1 compatibility window).
- The `contract` field in a declaration must match the directory `id`; e.g., the `asset` directory must declare `asset@1`.
- Script IR versions for Data Packs and Asset Packs use `ir: "^N"` declarations, reserving contract version syntax for plugins.

## Services

Pattern: `<domain>:<name>`. A service represents an invokable, injectable capability; its name describes "what it does," encoding no policy metadata.

| Example | Owning Plugin | Description |
| --- | --- | --- |
| `asset:acquire` | Asset | Acquire resource handles |
| `script:vm` | ScriptPlay | Control scenario script VM |
| `save:slots` | Save | Read and write save slots |
| `platform:host` | Platform | Host information, backend selection, playback viewport |
| `text:view` | Text | Formatted text views |
| `translate:detect` | Translate | Input source identification |

Notes:

- Service names must not start with `on-`; that prefix is reserved for notifications, and validators reject such names immediately.
- `caps:*` is a capability wildcard in Kernel declarations, not a standard service name.
- Policies (`closed` / `trusted` / `public`) are declared in metadata, not deduced from names. For instance, `asset:acquire` and `asset:list` are `trusted`, while `platform:host` is `closed`.
- Do not register placeholder services. If no concrete implementation exists, omit the name; the name itself represents a binding commitment.

## Notifications

Pattern: `<domain>:on-<event>`. Notifications broadcast occurrences unidirectionally, carrying no callbacks; return values do not participate in engine decisions.

| Example | Payload Highlights |
| --- | --- |
| `asset:on-invalidate` | `{ vpaths }`: invalidated resource paths |
| `save:on-load` | Load outcomes and missing extension units |
| `save:on-orphan-detected` | Affected persistent attribution records |
| `script:on-choice` | Selected choice option |
| `platform:on-ui-request` | `{ view: 'save'｜'menu'｜'history'｜'settings' }` |
| `platform:on-asset-url-change` | No payload; signals redirection rules or active backend mutations |
| `audio:on-track-end` | Audio track playback termination |

Rules:

- `on-` is the immutable prefix for notifications; variations like `notify-` or `event-` are rejected.
- Notifications pass no callbacks and do not invoke shell functions directly; subscribers determine their own reaction logic.
- An event name must not be simultaneously registered as both a service and a notification; duplicate names fail validation.
- Events describe "what happened," not "please do something." For example, `save:on-save` indicates a save completed, not a request to perform a save.

## Mechanism Slots

Pattern: `<domain>:<verb>-<object>`. Mechanism slots serve as sanctioned rewrite points for Mods.

**The verb is strictly restricted to four options**:

| Verb | Semantics | Examples |
| --- | --- | --- |
| `resolve-` | Resolves inputs into candidates or a final decision | `asset:resolve-path`, `script:resolve-command`, `stage:resolve-composition`, `platform:resolve-asset-url` |
| `filter-` | Filters, prunes, or sorts a collection | None registered currently; requires design convention update before registration |
| `render-` | Yields rendering or visual output | None registered currently; requires design convention update before registration |
| `compute-` | Computes derived values without side effects | `text:compute-measure` |

Additional registered examples:

| Example | Owning Plugin | Purpose |
| --- | --- | --- |
| `asset:resolve-source-order` | Asset | Reorder candidate source priority |
| `asset:resolve-decoding` | Asset | Determine decoder or variant producer |
| `save:resolve-field` | Save | Evaluate flag values during persistence |
| `translate:resolve-rule` | Translate | Select translation rule |
| `battle:resolve-targeting` | Battle | Determine target entity selection |
| `editor:resolve-node` | Author | Resolve authoring nodes |

Rules:

- Inventing new verbs or custom suffixes beyond the four sanctioned verbs is prohibited. New semantics require updating architecture design conventions first.
- Mechanism slots **have no `closed` tier**; policies are strictly `public` or `trusted`.
- New mechanism slots must not use legacy `<verb>-pipeline` suffixes; `translate:resolve-pipeline` represents a grandfathered exception.
- When a mechanism slot and an implementation position achieve equivalent runtime effects, their audit requirements must be identical, preventing audit bypasses.

## Implementation Positions

Pattern: `<domain>:<name>@<major>`. Implementation positions represent registries for swappable implementations; cardinality (`single` vs. `multi`) is declared in metadata, not in the name.

| Example | Cardinality | Description |
| --- | --- | --- |
| `asset:decoder@1` | multi | Dispatches decoders by asset format |
| `asset:fetcher@1` | multi | Dispatches readers by scheme |
| `stage:cast-renderer@1` | multi | Sprite rendering implementations |
| `save:backend@1` | single | Save backend, falls back to default on unload |
| `host:backend@1` | single | Host backend, falls back to `builtin` on unload |
| `ui:screen@1` | multi | UI screen implementation, dispatched by screen name |
| `battle:damage-pipeline@1` | single | Damage calculation pipeline implementation position |

Notes:

- `battle:damage-pipeline@1` is an **implementation position identifier**; `pipeline` here is part of the name noun, not a mechanism slot verb suffix; do not extrapolate custom slot verbs from it.
- Major versions start at `1`. Major versions express breaking changes in entry shapes; legacy implementations should not register to newer major version positions.
- Default entries are declared in metadata (e.g., `default: 'builtin'`); declaring `onUnload: 'fallback'` requires an explicit default entry, failing contract validation otherwise.
- Implementation position IDs and entry names operate on separate planes: `asset:decoder@1` is the position, while `image` is the entry; consumers query the position, while loaders audit entries.

## Capabilities

Pattern: `caps:<name>`.

| Example | Sensitivity | Currently Available | Purpose |
| --- | --- | --- | --- |
| `caps:raw-bytes` | T3 | Yes | Raw byte streams, reserved for isolated translators |
| `caps:fs-read` | T2 | Yes | Framework proxy reads of user-selected local input |
| `caps:net-fetch` | T2 | No | Network fetching; scheduled for subsequent phases |

Rules:

- Capability names belong to a **closed set** of pre-registered names; never synthesize approximations like `caps:file` or `caps:network`.
- Missing capabilities must trigger graceful degradation or explicit disabling; **crashing is strictly prohibited**.
- Whether physical capability handles are handed to units is determined by the host backend; currently neither host passes raw handles to units, and `createCap` throws explicit errors, proxying reads on behalf of isolated units.
- Capability names do not encode sensitivity tiers; sensitivity is declared separately in metadata.

## Common Naming Anti-Patterns

| Anti-Pattern | Defect | Compliant Syntax |
| --- | --- | --- |
| `Asset:Acquire` | Uppercase characters violate casing rules | `asset:acquire` |
| `asset_acquire` | Underscores used instead of colon separator | `asset:acquire` |
| `asset:resolvePath` | CamelCase used instead of kebab-case | `asset:resolve-path` |
| `asset:resolve` | Missing target object noun | `asset:resolve-path` |
| `asset:dispatch-command` | `dispatch-` is not one of the four sanctioned verbs | Use `resolve-` or update design conventions |
| `asset:decoder` | Implementation position missing major version | `asset:decoder@1` |
| `asset:decoder@0` | Major version must start at 1 | `asset:decoder@1` |
| `asset:on-invalidate` as service | Notifications must not claim service namespaces | Register as notification |
| `caps:FS-Read` | Capability names must be strictly lowercase | `caps:fs-read` |
| `asset:resolve--path` | Consecutive hyphens are prohibited | `asset:resolve-path` |

## Naming is a Commitment

- **No phantom names**. Never register empty services, unused implementation positions, or placeholder plugins for "speculative future features."
- A name must be declared contractually before calling `provide`; Kernel rejects undeclared provides at runtime.
- Once published, renaming an interface constitutes a breaking contract change; increment the major version rather than silently altering semantics.
- Documentation, manifests, and source code must share identical names. Report any discrepancies via [Feedback Channels](/en/project/feedback).

Related Reading: [Slots & Implementation Positions](/en/concepts/slots), [Four-Tier Extension Model](/en/concepts/four-tiers), [Package Manifest](/en/reference/manifest), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Error Reason Codes](/en/reference/error-codes).
