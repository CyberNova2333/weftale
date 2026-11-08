---
title: Kernel
description: "Kernel large plugin contract kernel@1: loader, guard admission, signature verification, capability injection, and pack reading."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/kernel) as the authoritative reference.
:::

# Kernel

| Item | Details |
| :--- | :--- |
| Contract Version | `kernel@1` |
| Current Status | Completed |
| Source Directory | `src/core/kernel/` |
| Page Positioning | Kernel and loader pipeline reference: how units are read, verified, admitted, executed, and unloaded |

Kernel is the root plugin that bears no gameplay functionality: it determines "what may enter the framework, under what identity, and what capabilities it can obtain", but does not interpret scripts, render visuals, or play audio.

## Responsibilities

**Responsible for**:

- Bootstrapping and lifecycle: Organizing the RPM, host backend, trust bindings, and root entry into a coherent launch sequence.
- Loader: Unified reading and admission across three package formats: directories, ZIP archives, and built-ins.
- Guard admission and auditing: Four-tier extension model validation, write edge checks, and reason code recording.
- Signature verification and trust store binding: Official manifest signature verification, monotonic sequence counter anti-rollback checks, and user authorizations.
- Manifest and version resolution: Entry points, dependencies, budgets, file lists, and archive hashes.
- Capability injection: Injecting tailored capabilities based on unit manifests and host availability.
- Package reader implementation slot: `kernel:pack-reader@1` managing three built-in formats and third-party custom formats.

**Not responsible for**:

- Does not expose a unit-facing load entry point; `kernel:loader` provides read-only queries and verification without exposing `load`.
- Does not provide any mechanism slots; admission evaluations and loader pipelines cannot be altered by mods.
- Does not parse script IR, define asset delivery formats, or perform text layout or presentation staging.
- Does not read the entire personal trust store; the loader only retrieves relevant snapshots for the unit under evaluation, official list views, and adjudication results.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `kernel:loader` | `closed` | `units()` returns loaded unit metadata; `pending()` returns stable IDs currently undergoing admission or awaiting adjudication; `authorize(caller, request)` enables internal slot validation of caller ownership against manifest declarations, not constituting an end-user authorization entry point |
| `caps:*` | `closed` | Per-unit injected capability services; provided exclusively within that unit's isolated scope for approved and available capabilities |
| `guard:report` | `closed` | `entries()` returns admission adjudication reports; visible only within Kernel's own isolated scope |
| `kernel:unit-files` | `closed` | Read-only access to loaded data and asset packs: `read(unitId, path)` re-verifies SHA-256 on every access; `files(unitId)` lists content file paths; code unit files and manifests are not exposed through this |

Each item returned by `units()` includes `id`, `version`, `name`, `publisher`, `kind`, `signed`, as well as manifest-declared `flagNamespaces` / `persistence`; returns a read-only copy.

### Mechanism Slots

**None.** Kernel exposes zero hooks for altering admission adjudication, signature verification, or the loader pipeline. This is an intentional architectural hard boundary: any entry point that "grants clearance before checking" would undermine the integrity of the RPM and guard.

### Notifications

| Name | Payload | Trigger Timing |
| :--- | :--- | :--- |
| `kernel:on-unit-loaded` | `UnitInfo` | Unit completes the current loading sequence |
| `kernel:on-unit-rejected` | `{ id, code }` | Unit is rejected or fails post-mount verification; `"(unrecognized)"` when ID cannot be determined |
| `kernel:on-unit-unloaded` | Same as `kernel:on-unit-loaded` | Unit has unloaded, including unloading triggered by post-mount verification failures |

Notifications are broadcast via Cordis. Callback return values do not participate in loading decisions; broadcasts clone the subscriber list beforehand, and a single listener throwing synchronous errors or rejecting asynchronously logs warnings without interrupting other listeners. Declarations in `flagNamespaces` are released upon unit unloading, but saved flags and namespace ownership records are **not deleted**; `core` / `sui` are reserved for the framework.

### Implementation Slots

| Name | Policy | Cardinality | Unload Behavior | Description |
| :--- | :---: | :---: | :--- | :--- |
| `kernel:pack-reader@1` | `public` | `multi` | `vacant` | Dispatched by package format; built-in readers are `directory`, `zip`, and `builtin`, where the implementation name matches the format name |

Third parties may add readers under new format names by invoking `register` via the Cordis service proxy and declaring the matching slot and implementation name in their manifest `registers`; duplicate name registrations are rejected. The three built-in entries do not unload when extensions unload; once a third-party format reader is revoked, that format is no longer available.

## Key Semantics

### Sequence of a Load Operation

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Kernel Unit Loader Pipeline (Interactive Diagram)
    </span>
    <a href="/diagrams/admission-workflow.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open Fullscreen in New Window ↗
    </a>
  </div>
  <iframe src="/diagrams/admission-workflow.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

Execution steps during load:
1. Reads `host:backend@1` via Cordis, fixing the loader backend for the current run;
2. Reads package source (`directory` / `zip` / `builtin`);
3. Performs mechanical validation of manifest, entry point, and file table;
4. Verifies archive hash and digital signatures;
5. Evaluates guard admission: four-tier model check, policy compliance, and write edge declarations;
6. Awaits user adjudication if required; upon answer, re-reads trust snapshot and re-evaluates;
7. Constructs capability objects (per required / optional declarations in manifest);
8. Executes code entry point (single-file ESM);
9. Audits actual runtime write edges against manifest `registers` declarations post-mount;
10. Broadcasts `kernel:on-unit-loaded`.

Units within a bundle package are evaluated individually without cross-inheriting outcomes; each unit returns its own `LoadOutcome`. Success returns `{ status: 'loaded', id, kind, notices }`, while rejection returns `{ status: 'rejected', id?, code }`.

### Waiting, Conflicts, and Unloading

- Awaiting user adjudication is not a final outcome: `load` remains pending and re-evaluates once an answer arrives.
- When an identical ID is already loaded or undergoing evaluation, rejection code is `LOADER_VERSION_UNSATISFIED`.
- If `unload` is called while a unit is actively loading (undergoing evaluation, awaiting adjudication, executing entry point, or mounting), loading is aborted at the next checkpoint, ending with `LOADER_UNLOADED` without firing `kernel:on-unit-loaded`.
- `unload(id)` revokes the unit scope; if the ID does not exist, the operation completes immediately.

### Write Edge Verification

The `apply` method of a code unit receives a context tailored strictly to its manifest:

- Names passed to `intercept(name)` must exist in `writes.intercepts`;
- Names passed to `provide(name)` within an isolate scope must exist in `writes.isolateProvides`;
- Calling `provide` outside an isolate scope triggers an immediate error; units cannot inject services into the public namespace;
- Undeclared calls throw `SlotError`;
- Write edges that were declared in the manifest but never executed at runtime are likewise judged non-compliant and trigger unit unloading.

Sub-plugins and contexts derived via `isolate` or `intercept` inherit this restricted sandbox; calls circumventing this via `ctx.root` or similar escape hatches do not belong to compliant operations.

### Shell Control Plane

Bootstrapping receives `KernelControl` through `KernelConfig.onControl`. This control object is never registered as an extension service and units cannot retrieve it via Cordis.

Selecting implementations on behalf of users is strictly confined to the control plane: implementation slot `select`, as well as UI implementation slot `choose` / `restore`, may only be invoked by the root context and framework core. Calls from extension units via service proxies are rejected, and this capability cannot be obtained through manifest declarations; procedural constraints within the same JavaScript realm do not equate to a hardware security sandbox.

| Method | Parameters and Return Values |
| :--- | :--- |
| `load(ref)` | `ref` is `{ form, source }`, returns `LoadOutcome[]` |
| `unload(id)` | Revokes unit scope; completes immediately if ID does not exist |
| `registrySources(registry, entryId)` | All packages that wrote to this entry (name and version, in overlay order); accessible only to control plane |
| `implSource(slot, name)` | Queries which loaded unit registered an implementation, for displaying provenance in settings UI; returns `undefined` for core framework registrations; control plane only |
| `updateSigningList(input)` | Hands over to trust store binding for verification; returns `true` on acceptance, `false` if sequence counter is not greater than current list, or rejects Promise on format/signature/storage errors |
| `units()`, `pending()` | Same queries as provided by `kernel:loader` |
| `report()` | List of `{ unitId, code, at }`, where `at` is UTC milliseconds |
| `observations()` | Root-level records of unknown subtrees and CSP dynamic code interception; indicates passive observation, not necessarily pre-emptive blocking |

## Package Sources and Verification

| Format | `source` Shape |
| :--- | :--- |
| `builtin` | `{ files: Record<RelativePath, Uint8Array> }` |
| `directory` | `list()` returns `{ path, size, modifiedAt?, owner? }[]`; `read(path)` returns file bytes |
| `zip` | `{ size, read(offset, length) }` random access; accepts only Store / Deflate, rejecting multi-part volumes, ZIP64, encryption, path traversal, duplicate entries, and out-of-bounds content |

All three formats return a `PackReader`, providing `form`, `files()`, `read(path)`, and optional `sourceInfo()`. Directory file ownership and modification timestamps are recorded per file; external archive source information is passed separately without impersonating internal entry metadata. Timestamps use UTC milliseconds; fields unavailable from the host default to undefined.

Under the Tauri host, directory reading is chunked on the host side by `offset` / `length`, with each chunk capped at 64 MiB; the frontend verifies that the file size remained unchanged during reading before reassembling, rejecting immediately upon changes. The Tauri package list holds up to 10,000 entries; package handles unused continuously for 24 hours expire upon the next registration.

When registries mount or unmount, affected entries are incrementally recalculated while unaffected effective values are reused; entry ordering, merging, cross-checks, and notification semantics match full recalculation.

Code units permit exactly one bundled single-file ESM entry point: `code/` may contain only the file referenced by manifest `entry`; superfluous files or missing entry references trigger `LOADER_MANIFEST_INVALID`. Intra-package relative module `import`s are not supported. The archive hash is calculated across relative paths and SHA-256 hashes of all files (including manifest and signature files), normalized via JCS before computing the final SHA-256; file timestamps and repackaging artifacts do not affect the hash.

Verified readers clone bytes and compare them against private hash snapshots prior to delivery. If content changes post-verification, signed units are rejected with `GUARD_SIGNATURE_INVALID`, while unsigned units are rejected with `LOADER_MANIFEST_INVALID`; subsequent execution receives bytes that no longer share mutable memory with source buffers.

## Trust and Capabilities

- Official lists are signed with Ed25519 and enforce monotonically increasing sequence counters; lists with valid root signatures and higher sequence numbers are automatically accepted and persisted, with re-verification on reboot.
- Revocation rejects new loads only, allowing currently loaded units to continue executing; higher-sequence lists can restore keys.
- Expired lists retain cached entries while surfacing warning notices; user approval still requires explicit action within the trust UI.
- Capabilities are evaluated against unit manifest declarations and host capabilities: missing required capabilities trigger rejection, missing optional capabilities produce degradation notices, and approved capabilities are provided exclusively within that unit's scope.
- Isolation-only capabilities `caps:raw-bytes` and `caps:fs-read` allow the framework to read user-selected inputs on behalf of isolated codecs without exposing capability objects to Workers; regular plugins cannot obtain them. `caps:net-fetch` is currently unavailable.

A load operation fixes its host backend at invocation; switching hosts or revoking backend registrations mid-flight affects only subsequent loads, without migrating existing units or reconstructing capability objects. When the current backend cannot be resolved, loading fails with `GUARD_INDETERMINATE`.

## Current Implementation Scope

**Completed**:

- RPM generation and boot validation; directory, ZIP, and built-in package formats; guard admission and reason codes; Ed25519 signed lists and trust adjudication; capability injection.
- Web and Tauri hosts; built-in shell and trust settings page.
- Data pack integration into content registries; asset packs providing verified reads via `kernel:unit-files`; Asset maintaining source stacks.
- Isolated codec proxy registration, path and budget validation, artifact collation, and writing.

**Incomplete / Limitations**:

- Full phase exits and platform coverage remain anchored to empirical test evidence rather than extrapolating from partial successes.
- Plugins, mods, and the framework execute within the same JavaScript realm without process isolation; write edge auditing is a procedural constraint, not a cryptographic security boundary.
- Memory allocated by translators inside their own Workers is not constrained by the framework, as browsers do not offer per-Worker memory quotas.
- Input/output budgets do not represent hard limits on browser process memory; cancellations cannot forcibly abort external reads already dispatched by source adapters.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Isolated Execution](/en/architecture/isolation)
- [Loader Reason Codes](/en/reference/error-codes)
- [Package Manifest and Directory Layout](/en/reference/manifest)
- [Platform](/en/plugins/platform)
