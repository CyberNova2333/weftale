---
title: Orphan Data & Garbage Collection
description: Attribution registration, stable IDs, orphan state machine, boot:settled, GC prompts, safety constraints, and current implementation boundaries.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/orphans) as the authoritative reference.
:::

# Orphan Data & Garbage Collection

Unloading a unit does not equate to deleting the persistent data it has written. Effect rollbacks dismantle in-memory registrations within the process, but cannot reach save slots, IndexedDB, caches, or cloud synchronization state. Consequently, **lingering state after uninstallation is not a bug, but an inherent architectural reality**; this page defines the sole legitimate disposal path for this reality.

Current Status: **Attribution registration, orphan marking, full Garbage Collection (GC), and cloud deletion propagation are Completed, with recorded Web and native-host acceptance**. Remote cleanup suggestions still require local claimed-data protection and secondary confirmation, as described below. For related interfaces, see [Save Plugin Reference](/en/plugins/save); for manifest fields, see [Package Manifest](/en/reference/manifest).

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
| `schema` | Attribution record format version, currently `2` (forward-migrates legacy `schema: 1` records on read) |
| `unitId` | Stable identifier of writing unit |
| `unitName` | Human-readable display name from reviewed manifest (falls back to `unitId` when forward-migrated) |
| `version` | Unit version at the time of write |
| `blockId` | Data block ID; differentiated by backend, slot, and namespace |
| `bytes` | Byte size of data block encoded in UTF-8 |
| `summary` | Neutral framework-generated block summary (e.g., slot and flag count hints, never unit-supplied) |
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

<DiagramFrame
  src="/diagrams/orphan-lifecycle.html"
  title="Weftale Orphan Data Lifecycle (Interactive Dynamic Diagram)"
  aspect="1144 / 368"
  new-tab-label="Open in Fullscreen ↗"
/>

| State | Condition | Description |
| --- | --- | --- |
| Claimed | Unit is in active load set; touching data refreshes last claimed timestamp | Transitions to claimed upon mount, preserving attribution even if untouched |
| Orphan | Unit stable ID is absent from active load set | Status changes only; data preserved |
| Cleanup checklist item | Every orphan data block | Thresholds affect prompts, ordering, and defaults; deletion still requires explicit selection and secondary confirmation |
| Purged | Deleted by framework upon user confirmation | Equivalent to "this data never existed" |

Two critical nuances:

- **Timers baseline against the last claim timestamp, not the unmount timestamp**. Actual data access refreshes the timestamp; mounting and unmounting alone do not. Age and size thresholds affect prompts, ordering, and default selection of public blocks; users can manually select other orphans.
- **Mounting alone does not refresh claim timestamps**. Mounting transitions state to claimed, but only active data access refreshes `lastClaimedAt`; attribution marks are never deleted. This prevents losing attribution when mounted and immediately unmounted, while avoiding false "still active" classifications for idle units.

In the current implementation, `save:orphans.list()` computes `orphan` based on whether the unit's stable ID exists in the active set; `lastClaimedAt` updates during save, load, and `readPublicBlock` operations. The complete state machine and threshold evaluation live in `src/core/save/gc.ts` and `src/core/save/manager.ts` (`scanGc`, `skipGcBatch`, `purgeOrphans`).

## `boot:settled`

| Rule | Specification |
| --- | --- |
| BS1 | Sequential ordering: All loading complete → First frame rendered → Fire `boot:settled` |
| BS2 | `boot:settled` coordinates three deferred actions: GC prompts, hot update checks, cloud sync pull |
| BS3 | **Must not block first frame rendering**; subsequent tasks execute asynchronously without backpressuring the render pipeline |
| BS4 | **Prompt fatigue must be prevented**; the same batch of orphans cannot prompt repeatedly; user rejection logs "skip this session" or "do not prompt for N days" |

Current code implements the complete non-blocking lifecycle: `afterFirstFrame()` in `src/boot/main.ts` asynchronously emits `boot:settled` after first-frame presentation (setting `document.documentElement.dataset.advBootSettled = 'true'` and invoking `shell.settle()`); following BS2, `shell.settle()` first triggers an asynchronous `cloud.syncNow()` pass (pulling remote deltas and orphan tombstones when a cloud provider is present) and then, when auto-prompts are enabled, runs at most one scan and in-app modal prompt per `boot:settled`, suppressing unchanged batch digests within `cooldownDays`.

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

Attribution records have been upgraded to `schema: 2` (capturing manifest-derived `unitName` and framework-generated neutral `summary`, while forward-migrating `schema: 1` records on read); prompts present unit name, stable ID, last claim time, byte size, data summary, and `public` vs. `closed` classification with mandatory secondary confirmation before deletion.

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
- Only orphaned `public` blocks that meet an age or size threshold are default-checked; orphaned `closed` flag blocks stored in save slots for unloaded units are **never auto-cleaned or default-checked**, and are stripped only if the user **explicitly checks them and confirms the secondary confirmation dialog** in the in-app modal or Settings Storage & Cleanup manual scan (removing only that unloaded unit's namespaced flags, `record.units` entry, and orphaned `growth` metadata while keeping slot containers, `core:`/`sui:`, and other units intact).
- Closed `SaveGcControl` handles are injected privately into the built-in shell via `config.onGcControl`, omitted from ordinary `ctx` services, and expose zero mechanism slots; `save:orphans` remains read-only (`list()`), preventing extensions from registering, scanning, or purging orphan data.

## Cleanability Declarations

Units declare cleanability via `persistence` in their manifest:

| Value | Meaning | Typical Use Case |
| --- | --- | --- |
| `none` | Writes no persistent data | Pure presentation or calculation units |
| `closed` | Never auto-cleaned or selected by default; unloaded units' save-slot flag blocks may be stripped only after explicit selection and secondary confirmation | User progression and non-reconstructible data; slot containers and other units remain intact |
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
| Master Switch | **Enabled** (`enabled: true`) | Yes | No (`closed`) |
| Dormancy Threshold | `30` days (`maxAgeDays`, from `lastClaimedAt`) | Yes | No |
| Storage Quota Threshold | `64 MiB` (`maxBytes = 67108864` B, per-unit orphan sum) | Yes | No |
| Prompt Frequency | `7`-day cooldown (`cooldownDays`: `0` same batch once / `7` / `30` days) | Yes | No |

- **When Disabled**: Automated prompts and sweeps cease, while orphan tracking continues in the background and users can still initiate manual scans with explicit secondary confirmation from Settings.
- Consequences of disabling are surfaced transparently via a persistent warning banner: orphan data will **accumulate indefinitely**.
- Configuration persists in the dedicated `closed` IndexedDB object store `'gcConfig'` (`DB_VERSION = 3` introduced, carried forward into `DB_VERSION = 4` alongside `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'`, and into `DB_VERSION = 5` alongside `'autoSaveConfig'`). If units could rewrite thresholds, they could immunize themselves against cleanup or induce deletion of others' data.
- All configuration options, default thresholds, and the `core:settings` Storage & Cleanup tab are **now implemented**.

## Platform Considerations

GC prompts **must not use host-native message boxes**; they are implemented as an in-app UI modal (`src/shell/gc-modal.ts`) styled via allowlisted skin tokens, shared identically between Web and Tauri hosts.

## Current Implementation Status

| Capability | Status | Description |
| --- | --- | --- |
| Write-time attribution registration | Completed | `schema: 2` (forward-migrates `schema: 1`), atomically written during save/load; IDB `DB_VERSION = 3` adds `'gcConfig'` & `'publicBlocks'` |
| Stable ID & version validation | Completed | Validated across manifests and save payloads; `unitName` sourced strictly from reviewed manifest |
| Unmounting marks orphans without deleting data | Completed | Unmounting does not delete flags or attribution records |
| `save:orphans.list()` read-only query | Completed | Returns attribution snapshot annotated with `orphan` state |
| `save:on-orphan-detected` notification | Completed | Broadcasts affected attribution records upon unit unmount |
| Missing unit notices during load | Completed | Retains flags and state while notifying user of missing units |
| Post-`boot:settled` scanning | Completed | `afterFirstFrame()` asynchronously emits `boot:settled` after first frame and invokes `shell.settle()` |
| GC prompt & itemized checklist UI | Completed | Displays name, ID, last claim time, byte size, neutral summary, and classification; qualifying `public` blocks default-checked, `closed` never auto-cleaned |
| User configuration & thresholds | Completed | Enabled by default (`30d / 64 MiB / 7d` cooldown across `0`/`7`/`30` days) plus `core:settings` Storage & Cleanup panel |
| Purging orphan data | Completed | `purgeOrphans` enforces GC1–GC6 fail-closed cleanup of `'publicBlocks'` and explicit opt-in secondary-confirmed stripping of unloaded units' `closed` slot flag blocks |
| `save:on-gc-completed` event | Completed | Emits cleanup outcome summary upon each successful `purgeOrphans` execution |
| In-app cleanup modal layer | Completed | `src/shell/gc-modal.ts` shared across Web and Tauri hosts; zero host-native dialogs |
| Cloud sync orphan deletion propagation | Completed | `public` blocks remain device-local and emit zero tombstones; only explicit opt-in `closed` stripping emits `OrphanPurgeTombstone`; incoming remote `closed` tombstones obey `claimed-wins` when loaded or enter `pending-confirm` ("Cleaned on cloud" badge + "Dismiss cloud suggestion", `defaultChecked: false`) when unloaded; remote slot pulls preserve flags covered by a locally claimed or pending tombstone |

## Cloud Sync Orphan Deletion Propagation

Across devices or Web/Tauri hosts, active extension load sets frequently diverge: after Device A unloads a unit and explicitly strips its `closed` save-slot flags, Device B may still have that unit loaded or may keep it unloaded while wishing to preserve progress. Cloud sync and `SaveBundle` interchange enforce four propagation boundaries (`src/core/save/cloud.ts` and `src/core/save/cloud-sync.ts`):

1. **`public` Blocks Never Emit Cloud Tombstones**: `public` orphan blocks are strictly device-local reconstructible caches; purging `'publicBlocks'` never writes tombstones to `'syncQueue'` or remote storage.
2. **`closed` Blocks Emit Tombstones Only After Explicit Opt-In Stripping**: Only when a user explicitly checks an unloaded unit's `closed` save-slot flag block in the GC checklist and confirms the secondary confirmation dialog does `purgeOrphans` generate an `OrphanPurgeTombstone` for the affected slots and namespaces.
3. **Incoming Remote Tombstones Obey Claimed-Wins (`claimed-wins`) and Local Secondary Confirmation**:
   - If the tombstone's `unitId` is currently **loaded** on this device (claimed), the sync coordinator immediately marks the tombstone `ignored` and leaves local save-slot flags and attribution records untouched;
   - If the `unitId` is currently **unloaded** locally, the tombstone enters `pending-confirm` (persisted in `'remoteTombstones'`) without auto-deleting any local save data; when the GC modal or Settings Storage & Cleanup panel opens, matching candidates display a "Cleaned on cloud" badge and a "Dismiss cloud suggestion" button while keeping `defaultChecked: false`, requiring explicit local opt-in and secondary confirmation before stripping.
4. **Protected Namespace Preservation During Remote Slot Pulls (`preserveProtectedNamespaces`)**: When automatically applying a remote slot update, the coordinator checks the tombstones for that slot. For namespaces owned by a loaded unit or awaiting local confirmation, it restores flags missing from the remote record using the local save.

Related Reading: [Save Plugin Reference](/en/plugins/save), [Policy & Write Edges](/en/concepts/policy-and-writes), [Four-Tier Extension Model](/en/concepts/four-tiers), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Phase 4–6](/en/phases/phase-4-6).
