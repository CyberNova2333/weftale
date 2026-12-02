---
title: Policy & Write Edges
description: Differences between read and write edges, outcomes of three policies, Mod whitelists, rollback on uninstallation, and scope of post-load verification.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/policy-and-writes) as the authoritative reference.
:::

# Policy & Write Edges

The four-tier model answers "what this is." This page answers two subsequent questions: **what it can modify**, and **how those modifications are reverted**.

The former is determined by write edges and the policy of the target being written to; the latter is determined by effects attached during registration. Neither relies on the self-discipline of extension code: undeclared write edges fail immediately when called, and overlay layers detach automatically upon uninstallation.

## Read Edges vs. Write Edges

| Behavior | Alters Observable Behavior of Existing Nodes | Classification |
| :--- | :---: | :--- |
| `inject`-ing others' services, subscribing to notification slots | No | Read Edge |
| Adding a new entry to an implementation position | No | Additive addition, not a write edge |
| Attaching `before` / `after` / `replace` to a rewrite slot | Yes | Write Edge |
| Calling `intercept` on a target service's resolved config | Yes | Write Edge |
| Calling `provide` inside an isolate domain to replace the active provider | Yes | Write Edge |
| Writing registry entries from a Data Pack | Not applicable (codeless) | Content override, does not count as write edge |

A write edge means **altering the observable behavior of existing nodes outside an extension's own subtree**. Reading a service or subscribing to notifications does not itself create a write edge. Service calls are checked separately against method policies: `public` calls need no additional grant; `trusted` calls must be declared in `writes.invokes` and approved; `ask-on-use` methods declared `async: true` request consent when called; and `closed` methods are unavailable to extensions. Declaring or making an approved method call alone does not reclassify a Plugin as a Mod.

Code units must declare all write edges within `writes` in their manifest:

| Field | Corresponding Behavior |
| :--- | :--- |
| `writes.hooks` | Rewrite slots and their phase (`before` / `after` / `replace`; can be differentiated per phase via `phasePolicies`) |
| `writes.intercepts` | Service names targeted for `intercept` (can be scoped via `writePolicies.intercept`) |
| `writes.isolateProvides` | Service names targeted for `provide` within an isolate domain (can be scoped via `writePolicies['isolate-provide']`) |
| `writes.invokes` | Optional pre-declared service or method calls (e.g. `save:slots#remove`) to authorize `trusted` invocations during Phase A; declaring only `invokes` preserves `Plugin` classification |

If any of `hooks`, `intercepts`, or `isolateProvides` is non-empty, the unit is classified as a Mod; otherwise it remains a Plugin. The loader calculates the tier based on this rule; any discrepancy with `kind` is rejected with `GUARD_CLASSIFICATION_MISMATCH`.

## Who Declares Policy

Policy is the **static degree of openness declared by the target being modified**. A caller cannot redefine it. Approval determines whether that caller receives a grant under the declared policy, including runtime consent for async `ask-on-use` methods; approval does not change the policy itself.

| Question | Rule |
| :--- | :--- |
| Who declares it? | The Large Plugin owning the target, or the entry itself |
| When is it determined? | Statically determined during contract and entry definition |
| What is its granularity? | The minimal writable unit: a slot, a service, an implementation position, a registry entry, or an asset path |
| Why can't the caller declare it? | Externalities are borne by the modified party; openness must be decided by that party |

This ownership rule addresses "who bears the consequences": if callers could declare policies, any extension could claim a target authorized modification, rendering policies meaningless.

## Three Policies

| Policy | Semantics | Loader Outcome | Typical Target |
| :--- | :--- | :--- | :--- |
| `closed` | Target exclusive | Rejected, original value preserved; `GUARD_POLICY_CLOSED` | Kernel query services, capability services, audit reports, sensitive storage |
| `public` | Pre-authorized override | Admitted; standard Mod | Most implementation positions, mechanism slots open to content extensions |
| `trusted` | Allowed, but requires elevated trust | Admitted; special Mod or gated service method; requires trusted publisher signature or per-item user consent; consent is logged to trust store and emits `AUDIT_TRUSTED_WRITE_ON` / `AUDIT_TRUSTED_WRITE_OFF` with canonical `action` nodes | Script flow, stage composition, save deletion, and critical `@replace` hooks |
| `ask-on-use` (`async: true` methods only) | Runtime on-demand escalation | Permitted strictly on service methods declared with `async: true`; skips load-time prompt, suspends the returned Promise upon first call to confirm via the independent trust page, and caches `approvedActions` per archive hash | `save:slots#save`, `save:slots#load` |

Important boundary nuances:

- **Mechanism slots do not have a `closed` tier.** If a slot does not permit external rewrites, it should never be declared as a mechanism slot.
- **Registry entries take only `closed` or `public`.** Data entries cannot declare `trusted`.
- **Overriding existing entries cannot change their policy.** If the original entry is `closed`, overrides are rejected; attempting to modify policies upon override is judged an invalid manifest.
- **Elevation to `trusted` is never automatic.** If the publisher is not trusted, keys conflict, an unsigned unit is permitted into the approval pipeline (unsigned code is rejected outright in release mode), or extra capabilities require consent, loading halts in a pending adjudication state until explicitly approved by the user.

## Mod Authority Whitelist

A Mod can only produce write edges through three sanctioned entry points:

| Entry Point | Action | Constraints |
| :--- | :--- | :--- |
| `intercept(target, config)` | Overrides the resolved config of the target service | Service name must appear in `writes.intercepts`, and target cannot be `closed` |
| `hook: <slot>@before\|@after\|@replace` | Rewrites the output of a mechanism slot | Restricted to rewrite slots; policy must be `public` or `trusted`; `replace` is unique per slot |
| `provide` in isolate domain | Replaces the active provider | Service name must appear in `writes.isolateProvides`; `provide` outside isolate domains throws an error |

**Registering implementation positions is not part of the Mod whitelist.** It serves as the anchor point for Plugins: adding a new entry that coexists with existing implementations, requiring no write edge. Selection is performed by the user via framework or shell controls; neither Plugins nor Mods possess authority to call `select` on behalf of the user. Only when an extension unregisters the current provider and replaces it with its own does it cross the line and elevate to a Mod.

The following behaviors are strictly prohibited:

- Monkey-patching, prototype modification, module loader hijacking;
- Calling `ctx.set` on foreign services, or manipulating fibers in another plugin's registry directly;
- Writing to `closed` targets;
- Any registration that bypasses the effect mechanism.

The justification for prohibition is not stylistic preference, but rollback feasibility: all three whitelist entry points register **overlay layers**. Upon uninstallation, stripping the overlay layer automatically restores the target to its prior state. Modifications bypassing effects retain no undo history, making post-uninstall recovery impossible.

## What Happens Upon Uninstallation

| Write Type | Uninstallation Action | Outcome |
| :--- | :--- | :--- |
| Mechanism slot hook | Removed from `before` / `after` lists, or clears the `replace` slot | Subsequent calls bypass this hook |
| `intercept` config view | Reverts configuration override within that unit's scope | Target service reads original configuration |
| `provide` in isolate domain | Reverts provider replacement in that scope | Dependents rebuild according to Cordis cascading resolution rules |
| Implementation position entry | Deletes entry from implementation position | Falls back to declared default implementation, or leaves slot vacant |
| Registry layer | Removes data pack's entire layer and recalculates | Subsequent layers recalculate; original values restored |
| Asset pack source layer | Pops layer from asset source stack | Asset resolution falls back to prior layer |

These actions are managed by Cordis effect trees, requiring no custom cleanup code from extension authors. Leaving "dangling state after uninstallation" is not an intended path; if lingering state occurs, it indicates writes bypassed effects.

## What Post-Load Verification Checks

Uninstallation rollback answers "what happens after removal," while post-load verification answers "did runtime behavior match manifest promises." They are not the same thing.

| Mechanism | Timing | Inspection Content | Failure Outcome |
| :--- | :--- | :--- | :--- |
| Call-time pruning | Every write edge invocation | Whether the write edge was declared in the manifest | Undeclared calls immediately throw `SlotError` |
| Post-load verification | After unit mounting completes | Whether all declared write edges actually occurred | `LOADER_POST_CHECK_FAILED`, unit is unmounted |

Verification is strictly bidirectional:

- **Invoked without declaration**: Fails immediately at the call site; will not silently take effect.
- **Declared without occurring**: Judged equally non-compliant; unmounted post-load. Declarations are promises, not permissive wishlists.

The `ctx` supplied to code units is uniformly wrapped by `KernelGuard`: combining a root `internal/get` waterfall hook and a unit context proxy layer, it enforces zero-polling synchronous checks at `ctx.get`, `ctx[prop]`, `intercept`, isolate-domain `provide`, and service method call sites against the immutable `UnitPolicyGrant` compiled during Phase A (plus lazy `ask-on-use` escalation strictly on declared `async: true` methods). These call-site checks do not isolate arbitrary extension code within the same realm; the next section distinguishes procedural checks from a security sandbox.

## This Is Not a Security Sandbox Boundary

Policies and verification are **process and architectural constraints**, not hardware or OS-level technical sandboxes.

- Plugins and Mods are same-realm reviewed code sharing the JavaScript runtime with the framework, holding access to `ctx`.
- `isolate` provides service resolution namespace isolation, not process or memory sandboxing.
- Restoration guarantees upon uninstallation depend on extensions obeying the whitelist. Violations become observable only post-uninstallation, which is precisely the problem tackled by orphan marking and garbage collection.
- Sensitive capabilities reside on the host side; without being explicitly `provide`-d, they cannot be obtained. Any security state maintained on the JS side can be tampered with by extension code.

Thus, the proper mental model is: **Policy gives compliant extensions clear boundaries and makes out-of-bounds behavior discoverable; it is not designed to defeat adversarial malware.** Overall ecosystem safety rests ultimately on publication and review pipelines.

## Common Misconceptions

::: warning Common Misconceptions
- **"`closed` is an encryption or sandboxing mechanism."** `closed` only signals that writes will be rejected; it provides no runtime isolation.
- **"Anyone can modify a `public` target, so it is a public API."** `public` indicates pre-authorized overrides; concrete entry points remain bound by whitelist and declaration constraints.
- **"Attaching to a `public` mechanism slot remains a Plugin."** Rewrite slots are universally classified as Mods, regardless of policy tier.
- **"Registering an implementation position is a write edge."** Adding entries and switching selections does not alter existing node behavior; replacing an active provider constitutes a write edge.
- **"Declaring a write edge guarantees success."** If the target is `closed`, contract versions mismatch, or the user declines consent, loading is still rejected.
- **"Restoration upon uninstallation means this mechanism prevents malicious extensions."** It holds only when extensions adhere to the whitelist; it is not a technical security boundary.
:::

## Related Pages

- Where write edges attach: [Slots & Implementation Positions](/en/concepts/slots).
- How tiers are computed: [Four-Tier Extension Model](/en/concepts/four-tiers).
- Signatures, publishers, and pending adjudication: [Trust & Signatures](/en/concepts/trust).
- Rejection codes and evaluation order: [Loading Pipeline & Guard](/en/architecture/loader-guard), [Error Reason Codes](/en/reference/error-codes).
- Handling lingering writes: [Orphan Marking & GC](/en/architecture/orphans).
