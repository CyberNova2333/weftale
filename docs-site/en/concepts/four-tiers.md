---
title: Four-Tier Extension Model
description: Differentiating data packs, asset packs, plugins, and mods using three questions and the deletion test, defining the authority boundaries of each tier.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/four-tiers) as the authoritative reference.
:::

# Four-Tier Extension Model

The framework categorizes extension units into four distinct tiers: Data Packs, Asset Packs, Plugins, and Mods. These four tiers do not represent four directory folders; rather, they define four distinct authority boundaries: whether executable code may run, whether existing nodes may be altered, whether cross-node modifications must be reverted upon uninstallation, and how much trust is required.

An extension unit can belong to only one tier. The tier is not a label self-declared by the author, but an authoritative conclusion computed jointly from the package contents and the manifest declarations.

## The Three Questions

| Order | Question | Determination |
| :--- | :--- | :--- |
| Question 1 | Does it contain executable code? | No → Proceed to Question 3; Yes → Proceed to Question 2 |
| Question 2 | Does it produce write edges? | No → **Plugin**; Yes → **Mod** |
| Question 3 | Is its surface of impact content or presentation? | Content → **Data Pack**; Presentation → **Asset Pack** |

**Write edges** refer to altering the observable behavior of **existing nodes** outside an extension's own subtree. Subscribing to notifications, `inject`-ing services, or registering a new item to an implementation position do not modify the behavior of existing nodes; they represent read edges or purely additive additions, and thus do not constitute write edges.

**Codeless units diverge before Question 2.** Data Packs and Asset Packs contain no executable code, and therefore lack any capability to "alter logical behavior." They may override existing entries or asset paths, but that operates under override semantics, not write edges.

## Four-Tier Comparison

| Dimension | Data Pack | Asset Pack | Plugin | Mod |
| :--- | :--- | :--- | :--- | :--- |
| Contains Executable Code | No | No | Yes | Yes |
| Surface of Impact | Registry entries | Asset paths | **New** capability nodes | **Existing** capability nodes |
| Write Edges | None | None | None | At least one |
| Typical Anchor Point | Entry files in `data/` | Virtual paths in `assets/` | Implementation position registrations | Mechanism slots, `intercept`, isolate-domain `provide` |
| Override Semantics | Field-level `replace` / `merge` / `append` | Path-level complete replacement, merging prohibited | Additive only | Overlay layer rewrites |
| Uninstallation Obligation | Revert entries it wrote | Detach source layers it pushed | No cross-node obligations | Precisely revert cross-node modifications |
| Trust Level | Permissive, subject to schema & budget | Permissive, subject to resource constraints | Same-realm reviewed code | Same-realm reviewed code, mandatory review required |

"Uninstallation obligations" are not polite agreements, but revocations actively executed by the loader: every layer of a Data Pack, every source layer of an Asset Pack, every entry of a third-party implementation, and every hook of a mechanism slot is attached to the corresponding unit's effect context and automatically dismantled when the unit unloads. Built-in entries registered by root large plugins do not unload with extensions.

## The Deletion Test

Distinguishing between "content" and "presentation" does not rely on file extensions, nor on whether the author considers an asset important; it is decided by the observed outcome after removing the unit entirely.

| Observation After Deletion | Conclusion | Tier |
| :--- | :--- | :--- |
| Logical flow remains completely runnable, but assets are unseen, unheard, or unreadable | Presentation | Asset Pack |
| Progression halts, or existing content cannot be correctly interpreted | Content | Data Pack |

"Interpretation" vs. "Consumption" marks the central distinction of this criterion:

| Framework Behavior | Meaning | Examples |
| :--- | :--- | :--- |
| Semantically consumed | Indexed, referenced, evaluated, executed | Chapter nodes, conditions, variables, instructions |
| Pure rendering, text lookup, table query | Plays no role in logical branching | Character art, backgrounds, BGM, fonts, `lang` text tables |

### Boundary Case Studies

| Unit Content | Outcome After Removal | Tier |
| :--- | :--- | :--- |
| Nodes and dialogues for a newly added chapter | Chapter does not exist; storyline progression terminates here | Data Pack |
| Replacement character portrait art | Progression proceeds normally; character display falls back | Asset Pack |
| UI localized text table | Progression proceeds normally; text falls back | Asset Pack |
| A new cutscene transition renderer | Progression proceeds normally; that specific transition effect is unavailable | Plugin (registers implementation position) |
| A hook modifying the damage calculation formula | Numerical results change; existing combat logic is modified | Mod |

## Maps Must Be Split into Two Layers

Map data is the most frequently conflated domain. The framework strictly requires maps to be split into presentation and logic layers, categorized into different tiers accordingly.

| Layer | What It Contains | Tier |
| :--- | :--- | :--- |
| Map Presentation | Background images, tile textures, map UI skins, icons | Asset Pack |
| Map Logic | Nodes, connection topologies, region and coordinate data | Data Pack |

Mandatory constraint: **Map definitions must not carry execution semantics**. Map data solely describes "what exists, where it is, and what connects to what." All triggers, timings, and conditions are declared on the scenario script side. This ensures the same map can be reused across different chapters without turning a map pack into an un-auditable piece of arbitrary logic.

## Chapter Packs

A Chapter Pack is a distribution pack containing **strictly codeless units**, used to append narrative content. Internally it may contain Data Packs and Asset Packs, but never Plugins or Mods. Consequently, Chapter Packs can never overlap with Plugins or Mods in principle.

| Question Regarding Chapter Packs | Conclusion |
| :--- | :--- |
| Can it contain Plugins or Mods? | No, it can only contain codeless units |
| Does a Chapter Pack count as a single unit? | No, each unit within the distribution pack is evaluated independently |
| Can multiple chapters be bundled into one pack? | Yes, organized via distribution pack, where each unit retains its own `pack.json` |
| Can a Chapter Pack bypass write edge checks? | No, every unit inside the pack is evaluated based on its own contents |

The distribution pack itself is purely a packaging unit and never alters the tier of any contained unit. For concrete directory layouts, see [Packages & Structure](/en/concepts/packaging).

## Anchor Points in Implementation

The loader disregards author verbal descriptions and evaluates two sets of factual evidence:

1. **Package Content**: Presence of `code/`, `data/`, or `assets/` directories.
2. **Manifest Declarations**: Whether `writes.hooks`, `writes.intercepts`, and `writes.isolateProvides` are empty, and whether `registers` and `caps` appear.

This yields several strict rules:

| Condition | Outcome |
| :--- | :--- |
| Code unit whose write edge declarations are non-empty | Computed as `mod` |
| Code unit whose write edge declarations are empty | Computed as `plugin` |
| Computed tier conflicts with manifest `kind` | Rejected with `GUARD_CLASSIFICATION_MISMATCH` |
| Data Pack contains `code/`, registrations, write edges, or capability requests | Rejected with `GUARD_CLASSIFICATION_MISMATCH` |
| Data Pack contains `assets/`, or Asset Pack contains `data/` | Rejected with `GUARD_CLASSIFICATION_MISMATCH` |
| Code unit contains `data/` or `assets/` | Rejected with `GUARD_CLASSIFICATION_MISMATCH` |
| Asset Pack or Data Pack attempts to alter decode pipelines | Rejected with `GUARD_DECODE_PATH_FORBIDDEN` |

For complete definitions of error codes, see [Error Reason Codes](/en/reference/error-codes); for verification execution ordering, see [Loading Pipeline & Guard](/en/architecture/loader-guard).

## Common Misconceptions

::: warning Common Misconceptions
- **"Writing `kind: plugin` in the manifest makes it a plugin."** `kind` must match the result computed from content evidence and write edge declarations; mismatches are rejected.
- **"A data pack overrides existing entries, so it is also a Mod."** Codeless units produce no write edges; override semantics and write edges are fundamentally distinct concepts.
- **"An asset pack can arbitrarily alter the user interface."** Regular asset overrides do not introduce interactive behavior. Registered control skins may adjust whitelisted position, size, and z-index via validated `controls.json`, but cannot alter event bindings, keyboard focus order, or security-critical UI surfaces.
- **"A distribution pack as a whole counts as one extension unit."** Every unit within a distribution pack is evaluated, loaded, and unloaded independently.
- **"A chapter pack can bundle plugins as long as it is called a chapter pack."** Chapter packs by definition contain only codeless units; bundling code forfeits chapter pack status.
:::

## Relationship to Other Concepts

- Once the tier is established, inspect what it is allowed to write: [Policy & Write Edges](/en/concepts/policy-and-writes).
- Learn where each tier attaches: [Slots & Implementation Positions](/en/concepts/slots).
- Encode these declarations into real files: [Packages & Structure](/en/concepts/packaging).
- Understand how Large Plugins fixate extension points: [Large & Small Plugins](/en/architecture/large-plugins).
