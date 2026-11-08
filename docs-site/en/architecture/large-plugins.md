---
title: Large & Small Plugins
description: Large Plugins are immutable functional subtrees, Small Plugins are swappable implementation items; detailed breakdown of rules L1–L11 and swapping implementations vs. mutating mechanisms.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/large-plugins) as the authoritative reference.
:::

# Large & Small Plugins

The framework divides functionality and implementation through two core concepts: **Large Plugins** encapsulate complete functional subsystems, while **Small Plugins** represent swappable implementation items beneath them. They are not simply differing sizes of the same construct, but two fundamentally distinct mutability commitments.

- A Large Plugin is a Cordis subtree rooted at itself whose functional boundaries, skeleton, contracts, and internal mechanisms are immutable.
- A Small Plugin is an entry registered inside a Large Plugin's **implementation position**, capable of being individually registered, selected, and unloaded.

Related pages: [Root Plugin Manifest (RPM)](/en/architecture/rpm), [Slots & Implementation Positions](/en/concepts/slots), [Policy & Write Edges](/en/concepts/policy-and-writes), [Large Plugins Summary](/en/plugins/).

## Two Fundamental Concepts

| Concept | Definition | Mutability | Who Can Influence It |
| :--- | :--- | :--- | :--- |
| **Large Plugin** | A functional subsystem; outwardly an isolated Cordis subtree rooted at itself. Functional boundaries, skeleton, contracts (service names, slot names, implementation position lists), and operating mechanisms are immutable | **Immutable** | Mods may alter mechanisms via mechanism slots only, never altering structure |
| **Sub-Plugin / Small Plugin** | A sub-item within a Large Plugin, existing as an entry registered in an implementation position | **Mutable** | Plugins register, select, and unload entries |
| **Mechanism Slot** | Outward-facing rewrite entrypoint on a Large Plugin; policy is `public` or `trusted` | Stacked by Mods | Mods; no `closed` outward-facing mechanism slots exist |
| **Implementation Position** | Outward-facing registry slot on a Large Plugin; policy declared by contract | Populated by Plugins | Plugins; cannot be created or renamed |

**Criterion: If a sub-task cannot be swapped out, it is not a Small Plugin, but an integral part of the Large Plugin's core mechanism.** Conversely, anything declared as a Small Plugin must be swappable.

## The Subtree Model

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Large Plugins and Slot Subtree Model (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/large-plugins-tree.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/large-plugins-tree.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

Refer to `src/core/scriptplay/contract.ts` as an authoritative example. Immutable structure dictates that the count and names of implementation positions, service names, and mechanism slot names are locked by the Large Plugin; Plugins can only register entries into existing positions, and Mods can only stack hooks on existing mechanism slots.

## Why Subtrees Must Be Immutable

1. **The entire subtree is reasoned about as a single functional unit.** Dependencies, lifecycles, and internal coordination are encapsulated within the subtree, hiding internal complexities from external consumers.
2. **Vertical replacement is feasible.** Swapping out an entire Large Plugin leaves no dangling references to internal child plugins, provided external units never `inject` internal sub-plugins.
3. **Contracts can be evaluated statically.** Because Large Plugins are versioned, Mods declare `targets` to verify compatibility without needing to spin up the runtime.
4. **Unload semantics are unambiguous.** Unloading a Large Plugin dismantles its entire subtree; unloading a Small Plugin merely removes its entry from an implementation position, falling back or vacating as contracted.

## Hard Architectural Rules (L1–L11)

| Identifier | Rule | Key Takeaway |
| :--- | :--- | :--- |
| **L1** | Out-of-kernel communication is prohibited. All interactions must proceed via service names or events; the sole exception is the trust store. | Large Plugins never `import` each other or pass private closures; the trust store exists outside the extension architecture, detailed below |
| **L2** | Large Plugins expose only two classes of outward interfaces: mechanism slots, and public services paired with implementation positions. Any unit is forbidden from `inject`-ing a Large Plugin's internal sub-plugins. | External callers inspect contracts only, never touching internal fibers; otherwise Large Plugins cannot be replaced cleanly |
| **L3** | Sub-plugins are forbidden from cross-injecting each other's internal implementations, communicating exclusively through services or implementation positions provided by the parent Large Plugin. | Mandatory prerequisite for individual swappability of sub-plugins |
| **L4** | Component lifting rule: Any component consumed by two or more Large Plugins must be lifted into an independent Large Plugin. | Prevents cross-Large-Plugin coupling to internal logic, preserving L2 |
| **L5** | Swapping an implementation must proceed via registration plus selection, never replacing an active provider. Modeled as a registry-style implementation position, it does not alter existing node behavior. Units requiring direct replacement of an active provider elevate to Mods. | Registering a new entry is not a write edge; preempting an active entry is a write edge |
| **L6** | Large Plugins must version their contracts (e.g., `scriptplay@1`). Mods must declare `targets` and slot names; implementation positions must also be versioned. | Compatibility cannot be evaluated statically without versioning |
| **L7** | Unloading a Large Plugin dismantles its entire subtree; unloading a sub-plugin removes its registered entry, triggering declared fallback or vacating. | `onUnload` must be `fallback` or `vacant`, prohibiting silent hanging states |
| **L8** | The quantity and identifiers of implementation positions are fixed by the Large Plugin. Plugins cannot create implementation positions or slots. | Adding slots mutates Large Plugin architecture, requiring a framework version bump or fork |
| **L9** | Small plugin anchor points are bound by the RPM whitelist. Registrations to implementation positions not declared in `slots` are rejected. | Enforced mechanically, not by convention |
| **L10** | Large Plugins must not hand their internal (non-outward-facing) `ctx` references to external units; outward delivery is restricted to service names and implementation handles. | Handing out internal `ctx` leaks arbitrary `ctx.plugin()` mounting privileges |
| **L11** | No runtime code loading pathway may bypass the loader. All executable units must traverse the loading pipeline; the loader must not expose `eval`, `Function`, dynamic `import`, or passthrough `ctx.plugin` wrappers. | Essential closure condition for compile-time pinned RPM architecture |

### The Sole Exception to L1

The trust store is an external database residing outside the framework and isolated from Cordis service space. It is never exposed via Cordis services; the loader accesses it directly through host bindings that are never registered into `ctx`. No extension unit may read or write it; exposing it through kernel channels would turn it into an injectable service subject to Mod interception.

### The Precise Scope of L11

L11 constrains **loading pathways**: the framework offers no entrypoint accepting arbitrary code strings for immediate execution; the loader ingests packages only, mounting them after pipeline parsing, auditing, and adjudication. It does **not** claim to prevent already executing code in the same realm from invoking `eval` or `new Function`; such activities can be logged and audited, but cannot be claimed as technically blocked.

## The Decision Mantra

> Am I modifying **how** this feature operates, or **who** implements this sub-task?

| Your Objective | Anchor Point | Classification |
| :--- | :--- | :--- |
| Adding a new renderer, codec, instruction set, or backend implementation | Register an entry in an implementation position | **Plugin** |
| Altering observable behavior of existing nodes: changing algorithms, dispatching, or intercepting services | Mechanism slot (`before` / `after` / `replace`), `intercept`, or isolate-domain `provide` | **Mod** |
| Replacing an active provider rather than registering an alternative | Write edge | **Mod** |
| Adding an entirely new functional subsystem or new implementation position | Framework version upgrade or fork, followed by RPM regeneration | Architectural Core |

## Example A: Plugin Swapping Character Sprite Rendering

Stage declares `stage:cast-renderer@1`, with cardinality `multi` and policy `public`. Its built-in entry provides image rendering based on sprite sheets; a third-party plugin registers a `spine` entry, selected when encountering Spine assets.

- The existing `image` entry remains untouched; existing scenes behave identically.
- The new entry activates only when selected by user settings, scene declarations, or host capabilities.
- Uninstallation removes the entry automatically; if no alternative entries exist, the position falls back or vacates per `onUnload`.
- The plugin modified no existing nodes, remaining a **Plugin**, not a Mod.

## Example B: Mod Mutating Presentation Dispatch Mechanisms

ScriptPlay's `script:resolve-presentation` is a mechanism slot. A Mod declares this slot and the `replace` phase in `writes.hooks`, overriding presentation scheduling logic with custom dispatch algorithms.

- It alters "how presentation commands are dispatched," affecting all existing nodes traversing that mechanism slot.
- The hook attaches as an overlay layer to the Mod's scope; uninstallation strips the hook, instantly restoring the default mechanism.
- It must pin the contract version of `scriptplay`; mismatches in `targets` reject loading.
- Producing write edges mandates loading as a Mod; if policy is `trusted`, it must satisfy elevation and consent requirements.

By contrast, if the author merely wanted to add a custom presentation opcode handler, they should register an entry to `script:presentation@1`—which represents Plugin behavior.

## Boundaries Between Sub-items and Core Mechanisms

| Question | Small Plugin (Implementation Position) | Core Mechanism Component |
| :--- | :--- | :--- |
| Can an implementation be swapped without affecting other sub-items? | Yes | No; swapping mutates overall mechanism behavior |
| Does a fixed registration key and entry shape exist? | Yes | Typically no; internal to Large Plugin logic |
| Must uninstallation declare fallback or vacancy? | Yes | Not applicable; unloads with entire subtree |
| Typical Examples | `dialog:renderer@1`, `asset:decoder@1`, `audio:output@1` | Instruction parsing, script flow, condition evaluation, asset source order |

## Common Misconceptions

| Misconception | Architectural Reality |
| :--- | :--- |
| Large Plugins are immutable, so behavior can never change | Structure is immutable; Mods can alter runtime mechanisms via mechanism slots |
| Sub-plugins are independent root plugins that other Large Plugins can `inject` | Sub-plugins reside inside their owning subtree; external units interact only via services or implementation positions |
| Registering an implementation with a colliding name to preempt an existing one is still a Plugin | Preempting an active provider is a write edge, requiring admission as a Mod |
| A `public` policy means zero verification | Must still pass signature, classification, slot, contract, capability, and budget audits |
| Third parties can add new Large Plugins | No; RPM is generated from source by build scripts; third parties must fork or await framework version updates |
| Passing the guard proves code is safe | Guard performs load-time verification; it is not a sandbox and does not evaluate malicious intent |

## Related Pages

- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Loading Pipeline & Guard](/en/architecture/loader-guard)
- [Slots & Implementation Positions](/en/concepts/slots)
- [Policy & Write Edges](/en/concepts/policy-and-writes)
- [Four-Tier Extension Model](/en/concepts/four-tiers)
- [Large Plugins Summary](/en/plugins/)
- [Glossary](/en/reference/glossary)
