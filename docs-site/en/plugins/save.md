---
title: Save & Progress
description: Slot saves, serialization, flag ownership, orphan tracking, and read dialogue statistics of the save@1 large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/save) as the authoritative reference.
:::

# Save (Progress & Save States)

Save records and restores scenario playback progress, and registers flag namespace ownership for each extension unit. It decouples "who wrote which flags" from "gameplay progress itself", ensuring that unmounting units never deletes player save progress.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `save@1` |
| Current Status | Completed |
| Source Directory | `src/core/save` |
| Page Positioning | Guides small plugin authors and shell integrators regarding slots, backends, flag ownership, and orphan data boundaries |

## Responsibilities

**Responsible for**:

- Saving, reading, deleting, and summarizing manual save slots;
- Serialization, deserialization, and structural validation of save payload objects;
- Ownership registration and orphan state management for flag namespaces;
- Cloud save host contracts (`save:cloud` / `save:cloud@1`), IndexedDB `DB_VERSION = 4` persistent offline sync queue, `baseDigest` 3-way conflict detection & resolution, cross-host `SaveBundle` interchange, and cloud orphan deletion propagation;
- Querying and batched persistence of read dialogue keys;
- Saving and restoring Stage snapshots when Stage is present.

**Not responsible for**:

- Defining script VM states or managing scenario resumption (see [ScriptPlay](/en/plugins/scriptplay));
- Concrete presentation execution for visuals or audio (see [Stage](/en/plugins/stage) and [Audio](/en/plugins/audio));
- Built-in centralized remote cloud account backends, autosaves, and New Game+; these belong to subsequent phases or external implementation slot providers;
- The visual presentation of save management screens; the built-in shell merely consumes services from this plugin.

## Public Interfaces

Names and policies strictly follow `src/core/save/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `save:slots` | Service | Write edges `trusted`; method-gated (below) | Slot listing (`list`: `public`), saving/loading (`save`/`load`: async `ask-on-use`), deletion (`remove`: `trusted`) |
| `save:codec` | Service | `trusted` | Bidirectional conversion between save objects and JSON strings |
| `save:orphans` | Service | `closed` | Read-only ownership records; registration or mutation not exposed |
| `save:cloud` | Service | Method-gated (below) | Status, conflict, queue, and pending tombstone queries (`status` / `conflicts` / `queue` / `pendingTombstones`: `public`), manual sync and cross-host bundle interchange (`syncNow` / `exportBundle` / `importBundle`: `ask-on-use`), and conflict resolution (`resolveConflict`: `trusted`) |
| `progress:stats` | Service | `trusted` | Querying and recording read dialogue keys |
| `save:resolve-field` | Mechanism slot | `trusted` | Resolves individual flag values during save generation |
| `save:on-save` | Notification | — | Broadcasts slot summary upon successful save |
| `save:on-load` | Notification | — | Broadcasts results upon completing save load |
| `save:on-orphan-detected` | Notification | — | Broadcasts affected ownership records after unit unloading |
| `save:on-gc-completed` | Notification | — | Broadcasts purge outcome summary after `purgeOrphans` completes cleanup |
| `save:on-sync` | Notification | — | Broadcasts push/pull/conflict/queue summary after cloud sync or bundle import |
| `save:on-conflict` | Notification | — | Broadcasts conflict records when concurrent local/remote edits are detected |
| `save:backend@1` | Implementation slot (single) | `trusted` | Default `indexeddb`, falls back on unmount |
| `save:codec-impl@1` | Implementation slot (single) | `trusted` | Default `json`, validates fields and format versions |
| `save:orphan-store@1` | Implementation slot (single) | `closed` | Default `indexeddb`, read-only `list()` |
| `save:cloud@1` | Implementation slot (single) | `trusted` | `onUnload: 'vacant'` (no built-in remote account backend, vacant on unload; offline sync queue, conflict resolution, and bundle interchange remain available at all times) |

### Slot Methods

- `list()`: Returns an array of slot summaries.
- `save(slot)`: Saves active VM state.
- `load(slot)`: Restores VM state, returning `{ slot, missingUnits }`.
- `remove(slot)`: Explicitly deletes the specified slot.

Slot identifiers are non-empty strings. Summaries contain `slot`, `savedAt`, `position`, `units`; `savedAt` is represented in UTC milliseconds.

### Codec Methods

- `encode(data)`: Serializes save object into JSON string.
- `decode(text)`: Validates and deserializes JSON text into a save object.

Save objects include `format: 1`, slot ID, timestamp, playback position, flags, PRNG state, visited branching history, unit stable IDs, and versions.

`visited` must be a dense array of strings, capped at 1,000,000 entries, with each entry not exceeding 1 KiB UTF-8 byte length. Saves exceeding length limits, containing oversized entries, having non-string elements, or exhibiting array holes are rejected immediately.

### Growth dependencies

Save also carries the optional `growth` dependency metadata through the closed `growth:save` service. It uses final serialized flags, validates metadata before restoring state, and rejects codecs that discard the field. Missing definitions restrict Growth calculations without deleting flags. Legacy saves missing original units or versions use conservative restrictions; see [Growth](/en/plugins/growth#missing-definitions-after-restart).

New Growth metadata uses schema 2 with awakening and skill dependencies and separate pending unit lists. Readers accept schema 1 and saves without this field; older programs reject schema 2. Missing skill definitions or changed level-flag bindings block affected skills and bound battle setup. Resaving while definitions are absent preserves protection.

## Key Semantics

### Saving and Loading

- Saving requires lossless round-trip serialization; round-trip discrepancies reject the save.
- Loading halts the active VM before restoring state; the host shell subsequently resumes playback via `script:flow.resume()`.
- If required units are missing, all flags and states are still restored along with notices of missing units; continuing playback requires matching scenario and command implementations.
- Playback position may contain `chapter`. Omitted values in legacy saves resume only within the current graph; unrecorded or unknown chapters surface explicit warnings rather than guessing chapter associations.
- The default backend writes save slots and ownership records in a single atomic transaction; transaction failures suppress success broadcasts.
- External storage backends cannot share transactions with local ownership databases; they register un-cleanable ownership entries first before executing external writes. If writes fail, conservative records are retained and failure is reported, rather than treating failures as successful saves.

### Flag Ownership

- Packages declare owned flag namespaces via optional `flagNamespaces`; each namespace permits exactly one loaded unit declaration, with `core` and `sui` reserved for the framework.
- Writing new flags requires a currently loaded owner unit; ownership is recorded under `closed` policy.
- Ownership records contain `schema: 2`, stable ID, version, manifest display name (`unitName`), data chunk ID, UTF-8 byte count, neutral summary (`summary`), first-written timestamp, last-claimed timestamp, and cleanability flags (forward-migrating legacy `schema: 1` records).
- Chunks are partitioned by backend, slot, and namespace; updating versions under identical stable identities reuses chunks and preserves initial creation timestamps.
- Discrepancies in cleanability declarations across unit versions emit warnings.
- Flags belonging to missing units retain their values in saves and can be saved again; new values cannot be written without an active owner.
- Unloading units marks ownership records as orphaned without deleting player progress; loading does not refresh claim timestamps until actual read or write operations occur.
- Unreadable or corrupted ownership databases abort associated operations while preserving existing data.

### Mechanism Slots and Notifications

- `save:resolve-field` receives `{ name, value }` during saving and returns the resolved flag value.
- It cannot alter ownership determined by the framework or the `closed` policy on player progress; invalid return values abort the save.
- `save:on-save` broadcasts slot summaries; `save:on-load` broadcasts load outcomes; `save:on-orphan-detected` broadcasts affected ownership records.
- `save:on-gc-completed` broadcasts purge outcome summaries (removed count, freed bytes, and kept items) after `purgeOrphans` completes cleanup.
- `save:on-sync` broadcasts sync outcome summaries (`pushedSlots`, `pulledSlots`, `conflicts`, `pendingQueueCount`, `pendingTombstoneCount`) after cloud sync or bundle import; `save:on-conflict` broadcasts conflict records when concurrent edits are detected.

### Cloud Save Contracts, Conflict Resolution, and Cross-Host Bundles

- **Persistent Offline Sync Queue (`DB_VERSION = 4`)**: IndexedDB adds `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'` alongside `'saves'`, `'provenance'`, `'progress'`, `'gcConfig'`, and `'publicBlocks'`. Every local save, slot deletion, or explicit `closed` orphan stripping atomically updates `baseDigest` metadata and enqueues pending sync items, preserving offline mutations even when no `save:cloud@1` provider is mounted.
- **`baseDigest` 3-Way Conflict Detection & Deterministic Resolution**: Sync and bundle import compare local digests, remote digests, and `baseDigest`; when both sides have diverged since the last common baseline, the coordinator records an entry in `'syncConflicts'` (capturing local/remote snapshots and namespace diffs) instead of silently overwriting. Users can resolve conflicts via the in-app modal (`src/shell/cloud-modal.ts`) or `resolveConflict(slot, resolution)` using `keep-local`, `keep-remote`, `keep-newer` (breaking timestamp ties deterministically via `conflictOrderKey`), or `keep-both` (saving the losing snapshot into the first free `slot-21+` copy slot).
- **Cross-Host Portable Save Bundles (`SaveBundle`)**: `exportBundle` and `importBundle` use `format: 'weftale-save-bundle@1'` with a JCS + SHA-256 integrity digest over slots, ownership records, and `closed` orphan tombstones; any field tampering, slot mismatch, or digest discrepancy fails closed before mutating local storage, enabling lossless interchange between Web and Tauri hosts.
- **Cloud Orphan Deletion Propagation Boundaries**: `public` blocks never emit cloud tombstones; `closed` tombstones obey claimed-wins (`claimed-wins`) and unloaded `pending-confirm` rules while remote slot pulls automatically preserve locally orphaned and locally loaded namespaces (see [Orphan Tracking and Cleanup](/en/architecture/orphans#cloud-sync-orphan-deletion-propagation)).

### Save Loading and Stage Snapshots

- When Stage is active, save objects may contain an optional `stage` field, containing the result of `stage:compose.snapshot()`; malformed structures are treated as corrupted saves.
- Loading restores Stage state after restoring the VM: dismisses active character portraits, then successively calls `stage:bg.set`, `stage:cast.apply`, and `stage:camera.apply`, all with `ms: 0`.
- Stage restoration is skipped when Stage is absent or legacy saves omit `stage`.
- Stage restoration failures emit console warnings without aborting save restoration; full-screen blackout curtains are not captured in snapshots and remain unaffected during loading.

### Read Dialogue Statistics

- `progress:stats` exposes `isRead(key)` and `markRead(key)`, where keys are formatted as `<graphId>#<nodeId>#<instructionIndex>`.
- Read markers are stored in the `progress` table of the same IndexedDB database; clearing save slots does not purge read markers.
- Loaded into memory at startup for synchronous lookups; newly recorded keys are batched to disk; load or persist errors log warnings only.
- Environments without IndexedDB maintain read markers in memory only.

## Current Implementation Scope

- **Completed**: Manual slot saving, loading, deletion, and summaries; JSON codec; IndexedDB `DB_VERSION = 4` backend with `'gcConfig'`, `'publicBlocks'`, `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'` stores and transactional atomic commits; flag ownership (`schema: 2` forward-migrating `schema: 1`), orphan flagging, and write restrictions; complete orphan GC (`boot:settled` non-blocking trigger, default `30`-day dormancy / `64 MiB` quota / `7`-day anti-fatigue cooldown, shared in-app confirmation modal + `core:settings` Storage & Cleanup tab, default `public` purge plus explicit opt-in & secondary-confirmed stripping of unloaded units' `closed` flag blocks from save slots, and `save:on-gc-completed` emission); cloud save host contracts (`save:cloud` / `save:cloud@1`), persistent offline sync queue, `baseDigest` 3-way conflict detection and 4-mode deterministic resolution (including `keep-both` copy slots `slot-21+`), JCS + SHA-256 verified cross-host `SaveBundle` interchange, and cloud orphan deletion propagation (`public` local-only, `closed` claimed-wins and `pending-confirm`); read dialogue tracking; Stage snapshot persistence and restoration; built-in shell with 20 manual slots plus on-demand copy slots, overwrite confirmation dialogs, and missing unit notifications.
- **Unimplemented**: Autosaves and quick slots are disabled in the UI; built-in centralized remote cloud account backends and New Game Plus inheritance are not implemented.
- By design, unloading units marks data as orphaned without deleting progress; orphan GC and cloud `closed` tombstones clean only after conditions and explicit local in-app confirmation (never auto-cleaning `closed` blocks without explicit opt-in and secondary confirmation).
- Closed `SaveGcControl` handles (`config.onGcControl`) and `SaveCloudControl` handles (`status`, `conflicts`, `queue`, `pendingTombstones`, `syncNow`, `resolveConflict`, `exportBundle`, `importBundle`, `dismissTombstone` via `config.onCloudControl`) are injected strictly into the built-in shell, staying absent from ordinary `ctx` services and exposing zero mechanism slots while `save:orphans` stays read-only (`list()`).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Fallback rules for single implementation slots like `save:backend@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Why `save:orphans` enforces `closed` policy.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Relationship between unit unload notifications and ownership transitions.
- [Orphan Tracking and Cleanup](/en/architecture/orphans): Full lifecycle architecture, `boot:settled`, GC thresholds, and two-step safety boundaries.
- [ScriptPlay](/en/plugins/scriptplay): VM states, flags, and scenario resumption entry points.

2026-11-18 verification note: Phase 4 full orphan GC and cloud save host contracts / IndexedDB `DB_VERSION = 4` offline sync queue / 3-way conflict resolution / cross-host `SaveBundle` interchange / cloud orphan deletion propagation are verified (`1444 passed | 105 skipped` across Node & Web; Windows 11 & Android 14 `519 passed | 4 skipped`; Linux WebKitGTK `511 passed | 12 skipped`; latest full test matrix tracked on [Current Status & Tests](/en/phases/status)).
