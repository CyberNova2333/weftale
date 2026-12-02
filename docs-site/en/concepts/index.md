---
title: "Concept Map & Capability Boundaries"
description: "Reading order from classification criteria and capability boundaries to implementation anchors: tier limits, host capabilities, write edges, slots, and packaging."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/index) as the authoritative reference.
:::

# Concept Map & Capability Boundaries

Weftale's extension architecture is built on objective criteria and hard capability boundaries rather than naming habits. Whether a unit is called a "plugin" or a "data pack" is not decided by author self-declaration, but by whether it contains executable code, whether it produces write edges, and whether it acts upon content or presentation.

## Core Capability Boundaries

Before diving into individual contracts, distinguish what Weftale and each extension tier **can and cannot do**:

| Boundary Dimension | Permitted / Supported Scope | Explicit Limits & Non-Goals | Reference |
| :--- | :--- | :--- | :--- |
| **Large Plugins & Phase Scope** | **All 16** architectural large plugins implemented (`15` runtime incl. `Online` / `16` editor); Phase 0–3, Phase 5 (`Online` Batches 1–4), and Phase 6 (`Author` workbench / project bundle / ops config & zero-PII telemetry) passed Web & 4 native hosts; Phase 4 Save orphan GC, cloud sync, auto/quick slots, inputs & gestures, offline & Linux WebDriver landed | Physical controller, physical Android phone touch, stable-WebGL macOS Pixi reruns & iOS testing remain pending; `Online` provides open client protocols & host-isolated vaults without bundled servers; `Author` third-party view/telemetry slots remain vacant by design | [Plugins Summary](/en/plugins/) · [Status](/en/phases/status) |
| **Four-Tier Extension Ceiling** | Data Packs populate `public` registries; Asset Packs override non-SUI paths; Plugins register implementations under slot policies and call services under method policies; Mods declare and obtain approval for writes to `public`/`trusted` targets | Third parties **cannot add large plugins** or mutate `closed` contracts; Data/Asset Packs carry **zero code** | [Four-Tier Model](/en/concepts/four-tiers) · [Policy & Writes](/en/concepts/policy-and-writes) |
| **Host Capabilities (`caps:*`)** | `caps:raw-bytes` (T3) & `caps:fs-read` (T2) active; Tauri fills only native FS & storage gaps over the web baseline | `caps:net-fetch` (T2) **currently unavailable**; **no live capability handles passed to units** (`createCap` throws; framework proxies reads) | [Web & Tauri](/en/architecture/platform#capabilities-and-degradation) |
| **Content & Security-Critical UI** | Original built-in sample runs out of the box; allowlisted skin tokens & 9-slice props; isolated `translate:codec@1` | **No third-party scripts/assets or legacy auto-migration**; `assets/sui/` forbidden (`GUARD_SECURE_UI_OVERRIDE`); trust UI & compositor non-skinnable | [Trust Boundaries](/en/concepts/trust) · [Isolated Execution](/en/architecture/isolation) |

This page provides a reading map: examine criteria and boundaries first, inspect architecture next, and conclude with implementation. Each section points to its corresponding concept page.

## Single Mainline: Criteria → Architecture → Implementation

| Order | Question to Answer | Corresponding Page | Takeaway |
| :--- | :--- | :--- | :--- |
| 1. Criteria | Which tier does this unit belong to? | [Four-Tier Extension Model](/en/concepts/four-tiers) | Able to independently determine the tier of an extension unit |
| 2. Architecture | What can it modify, and where does it attach? | [Policy & Write Edges](/en/concepts/policy-and-writes), [Slots & Implementation Positions](/en/concepts/slots) | Able to judge whether it is permitted and what happens after uninstallation |
| 3. Implementation | How is it packaged, declared, and parsed? | [Packages & Structure](/en/concepts/packaging), [Package Manifest](/en/reference/manifest) | Able to author a loadable extension package |
| 4. Runtime | Who checks it during loading? | [Loading Pipeline & Guard](/en/architecture/loader-guard) | Able to map rejection codes to concrete rules |

This order cannot be reversed. If you look at APIs first to decide the tier, you run the risk of mistaking "which API I used" for "which tier I belong to." The framework only honors the declarations and factual content in the manifest, never the author's subjective self-description of their tier.

## Three-Question Decision Matrix

| Step | Question | If "No" | If "Yes" |
| :--- | :--- | :--- | :--- |
| Question 1 | Does it contain executable code? | Proceed to Question 3 | Proceed to Question 2 |
| Question 2 | Does it produce write edges? | **Plugin** | **Mod**; admissibility is determined by policy, `closed` is rejected directly |
| Question 3 | Is its surface of impact content or presentation? | Content → **Data Pack** | Presentation → **Asset Pack** |

Beyond these three questions lies a strict boundary: Data Packs and Asset Packs contain no code, and therefore diverge prior to Question 2. **In principle, it is impossible** for them to become Plugins or Mods. They may override existing content or assets, but this does not constitute a write edge.

## Four-Tier Summary

| Tier | Contains Code | Surface of Impact | Typical Anchor Point |
| :--- | :---: | :--- | :--- |
| Data Pack | No | Registry entries | Entry files under `data/` |
| Asset Pack | No | Asset paths | Virtual path overrides under `assets/` |
| Plugin | Yes | New capability nodes | Implementation position registrations |
| Mod | Yes | Existing capability nodes | Mechanism slots, `intercept`, isolate-domain `provide` |

## What Each Concept Page Answers

| Page | Question Answered | Key Takeaway |
| :--- | :--- | :--- |
| [Four-Tier Extension Model](/en/concepts/four-tiers) | Which tier does a unit belong to? How does the Deletion Test differentiate content from presentation? | Tier determination and boundary cases |
| [Policy & Write Edges](/en/concepts/policy-and-writes) | What is it permitted to write? What remains on failure? How does it restore upon uninstallation? | Admission outcomes and rollback mechanisms |
| [Slots & Implementation Positions](/en/concepts/slots) | Where does it attach? What are the differences between notification, rewrite, and registration anchors? | Extension point selection |
| [Trust & Signatures](/en/concepts/trust) | Who signed it? How are unsigned packages or publisher conflicts handled? | Trust determination and user adjudication |
| [Translation Layer](/en/concepts/translation) | How do external inputs convert into data consumable by the framework? | Division of labor between rules, translators, and artifacts |
| [Script IR](/en/concepts/ir) | What shape is content stored and executed in? | Node graphs and instruction streams |
| [Packages & Structure](/en/concepts/packaging) | What does a loadable package look like? | `pack.json`, directory layout, and signatures |

## How the Concepts Interlock

**Criteria determine the tier; policy determines admission.** If a unit possesses write edges, it is a Mod. However, whether write edges can actually be applied depends on the policy declared by the target being modified. `closed` rejects immediately, `public` admits, and `trusted` requires higher trust. Policy plays no role in judging "what a unit is."

**Slots are entry points for write edges; implementation positions are entry points for new capabilities.** Rewrite slots create Mod write edges. Registering an implementation under its policy does not itself create a write edge; a unit with other write edges must still declare itself a Mod. The implementation slot separately controls selection: registering a new entry does not authorize selecting it or directly replacing an active provider.

**Package structures encapsulate all of the above declarations.** `pack.json` documents tier, dependencies, capabilities, write edges, and registration items. The loader uses this to compute the tier, prune context, register write edges, and conduct post-load verification. The package structure is not an incidental format; it is the contract itself.

## Recommended Reading Paths

```text
First Encounter
  /en/concepts/four-tiers
    -> /en/concepts/policy-and-writes
    -> /en/concepts/slots
    -> /en/concepts/packaging

Authoring an Extension Package
  /en/concepts/packaging
    -> /en/reference/manifest
    -> /en/architecture/loader-guard
    -> /en/reference/error-codes

Reading or Modifying Framework Code
  /en/architecture/
    -> /en/architecture/large-plugins
    -> /en/architecture/rpm
    -> /en/plugins/kernel

Input Sources and Translation
  /en/concepts/translation
    -> /en/concepts/ir
    -> /en/plugins/translate
    -> /en/concepts/trust
```

## Common Misconceptions

::: warning Common Misconceptions
- **"My package is named plugin, so it's a plugin."** Tiers are computed from content and write edge declarations. A self-declared `kind` that mismatches the computed result is rejected.
- **"I'll pick the API first, then decide which tier to build."** Interfaces are the consequence of a tier, not its cause. Perform the deletion test and write edge evaluation first, then choose the anchor point.
- **"A data pack overrides content written by others, so it produces write edges."** Write edges strictly describe code altering the observable behavior of existing nodes; overrides in codeless units do not constitute write edges.
- **"Policy determines whether a unit is a Mod."** Policy only governs "permission to write"; the tier itself is determined by write edges.
:::

## Next Steps

- Establish intuitive classification: Read [Four-Tier Extension Model](/en/concepts/four-tiers).
- Learn how packages are admitted or rejected: Read [Policy & Write Edges](/en/concepts/policy-and-writes).
- Ready to package directly: Read [Packages & Structure](/en/concepts/packaging) and [Package Manifest](/en/reference/manifest).
