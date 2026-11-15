---
title: Orphan Data & Garbage Collection
description: Attribution registration, stable IDs, orphan state machine, boot:settled, GC prompts, safety constraints, and current implementation boundaries.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/orphans) as the authoritative reference.
:::

# Orphan Data & Garbage Collection

Unloading a unit does not equate to deleting the persistent data it has written. Effect rollbacks dismantle in-memory registrations within the process, but cannot reach save slots, IndexedDB, caches, or cloud synchronization state. Consequently, **lingering state after uninstallation is not a bug, but an inherent architectural reality**; this page defines the sole legitimate disposal path for this reality.

Current Status: **Attribution registration and orphan marking are Completed; comprehensive Garbage Collection (GC) belongs to Phase 4 and is currently Unimplemented**. For related interfaces, see [Save Plugin Reference](/en/plugins/save); for manifest fields, see [Package Manifest](/en/reference/manifest).

## Terminology

| Term | Definition |
| --- | --- |
| **Attribution Registration** | Attribution metadata generated **at the moment a data block is written** |
| **Orphan Mark** | State where the unit recorded in attribution metadata is absent from active load set |
| **Claim** | Unit is loaded and **actively interacts with** its data block |
| **Garbage Collection (GC)** | Action of purging orphan data blocks per user configuration |
| **`boot:settled`** | The point in time after all extension content finishes loading and the first frame renders |

## Why Data Cannot Be Purged on Uninstall

| Fact | Consequence |
| --- | --- |
| Unit uninstallation rolls back registrations only, holding no ledger of persistent data | Retroactively writing attribution on uninstall misses data never unmounted |
| Authoritative data block attribution exists nowhere else | Must be registered at write time, and registered exclusively by the framework |
| Self-reported attribution by units can be spoofed | Attribution registration cannot be delegated to extension units |
| Frequent mounting and unmounting is standard behavior | User progress must never be wiped simply because an extension was temporarily unmounted |

Therefore: **Unmounting marks orphans; it never deletes data**. Save slots, user progression, and attribution records are preserved; legacy save files referencing missing units remain loadable, presenting notices for missing extensions.

This is not "anti-pattern double-entry accounting." Runtime dependencies already possess authoritative sources (e.g., inject edges), requiring no duplicate recording; data block attribution exists nowhere else and must be recorded. The criterion is: **Recording is forbidden if and only if the exact same fact is authoritatively tracked elsewhere**.

## Write-Time Attribution Registration

The framework synchronously registers attribution when writing to saves, structured as follows:

| Field | Meaning |
| --- | --- |
| `schema` | Attribution record format version, currently `1` |
| `unitId` | Stable identifier of writing unit |
| `version` | Unit version at the time of write |
| `blockId` | Data block ID; differentiated by backend, slot, and namespace |
| `bytes` | Byte size of data block encoded in UTF-8 |
| `firstWrittenAt` | Timestamp of initial write |
| `lastClaimedAt` | Timestamp of most recent claim |
| `cleanable` | Cleanability declaration, strictly `closed` or `public` |

Rules:

- **Executed exclusively by the framework**. Units may not report attribution themselves, which would allow spoofing "system components" or shifting blame.
- Different versions of the same stable ID **share the same data block and attribution record**; version upgrades do not allocate duplicate blocks, preserving `firstWrittenAt`.
- Data blocks are segmented by backend, slot, and namespace; attribution records across backends never collide.
- If attribution records cannot be read or become corrupted, affected operations **abort and preserve data**, refusing speculative repairs.
- The default IndexedDB backend commits slots and attribution within the same atomic transaction; failed transactions must not broadcast save success.
- External save backends cannot participate in local atomic transactions, and thus register un-cleanable records prior to calling the write; failed writes retain conservative records and report failure.

Implementation locations: `src/core/save/data.ts` defines record schemas and validation, `src/core/save/storage.ts` manages transactional persistence, and `src/core/save/manager.ts` generates and updates attribution during save/load operations.

## Stable Identifiers

Any unit writing persistent data must declare in its manifest:

| Item | Requirement |
| --- | --- |
| Stable ID | Invariant across versions, serving as permanent identity; lowercase alphanumeric start, allows dots and hyphens |
| Version | Valid semver string, updated upon release |
| Human-Readable Name | Displayed in cleanup dialogues, sourced from reviewed manifest |

Iron rules:

- **Content hashes are strictly forbidden as identity**. Otherwise, every update generates a new identity, orphaning old data permanently and duplicating writes.
- Upgrading a unit with the same stable ID must never cause data loss or duplication.
- Display names originate strictly from the manifest, **never designated dynamically by running units**; otherwise units could spoof "system components" to deceive users.
- Manifest validation is codified in `src/core/kernel/manifest.ts`; stable IDs and versions also enter save file unit manifests.

## The Orphan State Machine

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Orphan Data Lifecycle (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/orphan-lifecycle.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/orphan-lifecycle.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

| State | Condition | Description |
| --- | --- | --- |
| Claimed | Unit is in active load set; touching data refreshes last claimed timestamp | Transitions to claimed upon mount, preserving attribution even if untouched |
| Orphan | Unit stable ID is absent from active load set | Status changes only; data preserved |
| GC Candidate | Orphan + declared `public` + threshold exceeded | Requires explicit user confirmation; never purged automatically |
| Purged | Deleted by framework upon user confirmation | Equivalent to "this data never existed" |

Two critical nuances:

- **Timers baseline against the last claim timestamp, not the unmount timestamp**. Units frequently mounted and unmounted refresh timestamps upon every claim, preventing accidental cleanup; only units absent for extended periods accumulate toward candidacy.
- **Mounting alone does not refresh claim timestamps**. Mounting transitions state to claimed, but only active data access refreshes `lastClaimedAt`; attribution marks are never deleted. This prevents losing attribution when mounted and immediately unmounted, while avoiding false "still active" classifications for idle units.

In the current implementation, `save:orphans.list()` computes `orphan` based on whether the unit's stable ID exists in the active set; `lastClaimedAt` updates during save and load operations. Complete state machine automation and threshold checks belong to Phase 4.

## `boot:settled`

| Rule | Specification |
| --- | --- |
| BS1 | Sequential ordering: All loading complete → First frame rendered → Fire `boot:settled` |
| BS2 | `boot:settled` coordinates three deferred actions: GC prompts, hot update checks, cloud sync pull |
| BS3 | **Must not block first frame rendering**; subsequent tasks execute asynchronously without backpressuring the render pipeline |
| BS4 | **Prompt fatigue must be prevented**; the same batch of orphans cannot prompt repeatedly; user rejection logs "skip this session" or "do not prompt for N days" |

`boot:settled` is **unimplemented in current code**, and post-boot orphan scanning, prompting, and purging pipelines are absent. This lifecycle timing and GC are scheduled for Phase 4; see [Phase 4–6](/en/phases/phase-4-6).

## What GC Prompts Must Present

| Mandatory Item | Source | Purpose |
| --- | --- | --- |
| Human-Readable Name | Reviewed manifest | Allows user to identify owning extension |
| Stable ID | Attribution registry | Differentiates units sharing identical names |
| Last Claimed Timestamp | `lastClaimedAt` | Communicates how long data has been dormant |
| Storage Footprint | `bytes` | Demonstrates reclaimable disk space |
| Block Digest | Content summary | Clarifies what data is slated for deletion |
| Candidate Category | Inactivity timeout vs. storage quota | Explains why the block was nominated |

Constraints:

- **Prohibited from using filesystem paths as origin identifiers**. Paths confuse users and leak internal filesystem structures.
- Display names derive strictly from reviewed manifests, never supplied ad-hoc by running units.
- Purging requires an **itemized checklist with checkboxes**; irreversible actions mandate secondary confirmation.
- Repeated popups for the same orphan batch are forbidden; user dismissal persists a skip policy.

Current attribution records capture stable ID, version, byte count, first written time, and last claimed time, but **omit display names and block summaries**; the UI dialogue is unimplemented. These fields will be synthesized from manifests and data blocks when GC is delivered.

## Safety Constraints on Cleanup Actions

| Identifier | Constraint |
| --- | --- |
| GC1 | Authority is restricted strictly to data blocks within the **orphan pool**; whitelisted only. **Trust store is explicitly excluded**. |
| GC2 | **Forbidden from deleting**: un-marked data, claimed data, framework/system internal data, core save slots. |
| GC3 | Must present an itemized checklist before deletion; irreversible actions require secondary confirmation. |
| GC4 | Purging is executed strictly by framework built-in routines; no extension unit may purge orphan data independently. |
| GC5 | This mechanism **exposes no mechanism slots**; irreversible deletion and safety adjudication components cannot be rewritten. |
| GC6 | If attribution records are corrupted or unreadable, **do not purge** (fail-closed). |

Additionally:

- The trust store is permanently immune to GC, excluded from effect management, and unmanaged by hot reload; see [Trust & Signatures](/en/concepts/trust).
- Purging targets the orphan pool only; "cleanup" cannot be weaponized to delete data actively used by others.
- **Current code contains no deletion pathways for orphan data**; `save:orphans` exposes read-only queries without registration or purge methods.

## Cleanability Declarations

Units declare cleanability via `persistence` in their manifest:

| Value | Meaning | Typical Use Case |
| --- | --- | --- |
| `none` | Writes no persistent data | Pure presentation or calculation units |
| `closed` | Permanently non-cleanable | User progression, irreversible gameplay data |
| `public` | Cleanable | Caches, reconstructible derived state |

Strict requirements:

- Units declaring `public` **must withstand block deletion**; purging is equivalent to "this data never existed," requiring units to initialize as on first launch.
- Data failing this criterion (e.g., user progression) **must** be declared `closed`.
- Code units must declare `persistence` in manifests; omission causes guard rejection with `GUARD_PERSISTENCE_UNDECLARED`. Data units do not declare cleanability.
- Upon first runtime write, the framework compares physical write locations with declarations; discrepancies log alerts and **treat the block as `closed`**. In current code, this check protects user progression owners.
- Consistency checks cannot occur at load time: writes have not yet happened, making pre-evaluation impossible.

Flag ownership operates under a parallel rule: packages declare owned flag namespaces via `flagNamespaces`; each namespace permits exactly one active owner, with `core` and `sui` reserved. Writing new flags requires an active owner; flags from missing units in legacy saves retain original values and can be re-saved, but cannot accept new writes without an owner. If an owner declares cleanability for user progression, save routines log an alert and treat the data as `closed`.

## User Configuration

| Setting | Default | User Configurable | Unit Overridable |
| --- | --- | --- | --- |
| Master Switch | **Enabled** | Yes | No (`closed`) |
| Dormancy Threshold | Pending specification | Yes | No |
| Storage Quota Threshold | Pending specification | Yes | No |
| Prompt Frequency | Pending specification | Yes | No |

- **When Disabled**: Prompts and purging cease, but orphan tracking continues in background.
- Consequences of disabling must be stated transparently: orphan data will **accumulate indefinitely**.
- Configuration itself is strictly `closed`. If units could rewrite thresholds, they could immunize themselves against cleanup or induce deletion of others' data.
- The settings and UI screens above are **currently unimplemented**.

## Platform Considerations

GC prompts **must not use host-native message boxes**; they must be implemented as in-app UI modals rendered by the application UI layer, shared identically between Web and Tauri hosts. This modal layer is currently unimplemented.

## Current Implementation Status

| Capability | Status | Description |
| --- | --- | --- |
| Write-time attribution registration | Completed | Written by framework during save/load, segmented by backend/slot/namespace |
| Stable ID & version validation | Completed | Validated across manifests and save payloads |
| Unmounting marks orphans without deleting data | Completed | Unmounting does not delete flags or attribution records |
| `save:orphans.list()` read-only query | Completed | Returns attribution snapshot annotated with `orphan` state |
| `save:on-orphan-detected` notification | Completed | Broadcasts affected attribution records upon unit unmount |
| Missing unit notices during load | Completed | Retains flags and state while notifying user of missing units |
| Post-`boot:settled` scanning | Unimplemented | Lifecycle trigger not yet implemented |
| GC prompt & itemized checklist UI | Unimplemented | Scheduled for Phase 4 |
| User configuration & thresholds | Unimplemented | Scheduled for Phase 4 |
| Purging orphan data | Unimplemented | No physical deletion pathways exist in current codebase |
| `save:on-gc-completed` event | Unimplemented | Declared contractually, pending GC implementation |
| In-app cleanup modal layer | Unimplemented | Must not be substituted with host-native dialogs |

Related Reading: [Save Plugin Reference](/en/plugins/save), [Policy & Write Edges](/en/concepts/policy-and-writes), [Four-Tier Extension Model](/en/concepts/four-tiers), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Phase 4–6](/en/phases/phase-4-6).
