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
- Cloud save host contracts (`save:cloud` / `save:cloud@1`), IndexedDB `DB_VERSION = 5` persistent offline sync queue (adding `'autoSaveConfig'` alongside `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, and `'remoteTombstones'`), revision- and digest-based conflict detection and resolution, cross-host `SaveBundle` interchange, and cloud orphan deletion propagation;
- Rotating auto-save slots (`auto-01`–`auto-10`, captured on scene entry and `core:choice` with state fingerprint deduplication) and rotating quick-save slots (`quick-01`–`quick-06`, via playback toolbar "Quick Save"/"Quick Load" and `F5`/`F9`);
- Querying and batched persistence of read dialogue keys;
- Saving and restoring Stage snapshots when Stage is present.

**Not responsible for**:

- Defining script VM states or managing scenario resumption (see [ScriptPlay](/en/plugins/scriptplay));
- Concrete presentation execution for visuals or audio (see [Stage](/en/plugins/stage) and [Audio](/en/plugins/audio));
- Built-in centralized remote cloud account backends (delegated to external `save:cloud@1` providers);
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

## Starting a new playthrough

Choose **新周目** on an occupied save slot, review the destination chapter and the data to keep, then confirm an empty target slot. The original save stays playable. In the bundled story, a save from any chapter can restart at the crossroads.

Authors register rules in `data/save/inheritance/<namespace>/<name>.json`. The `value` object requires a `title`, a list of source graph IDs in `fromGraphs`, and a `startChapter`. Optional `endings` match any listed flag/value pair in the source save. Omit the list to allow an ungated restart. List permanent gallery and ending flags in `permanent`. Local settings and read lines are shared across playthroughs.

Each entry in `groups` has a `kind`, a display `label`, and `entries`. Use profile IDs for `levels`, skill-up IDs for `skills`, equipment IDs for `equipment`, item IDs for `items`, and flag names for `currency`. An optional group with a missing dependency is skipped as a whole. Set `required: true` to block creation until its dependencies are available.

Legacy saves without a round number produce a slot marked “first carryover”. Its next descendant shows “second carryover”. For a known first playthrough, the new slot displays round two. The count survives saving, loading and bundle transfer.

Call `save:slots.previewInheritance(source)`, then pass the selected rule ID and its token to `inherit(source, target, id, token)`. Reopen the preview if its source or rule changes. The destination must still be empty at write time. Auto and quick slots may both serve as inheritance sources, but neither may be the new playthrough's destination.

### Storage plugin support

Supply a stable `inheritanceId` for the active account or storage location and implement `createInherited({ id, source, target })` on the save backend. In one transaction, compare the stored source snapshot, create the destination only if empty, and persist the operation ID with its result. Return `created`, `occupied`, or `source-changed`. Replaying an ID must return the original result even if the target was later deleted.

The framework journals the confirmed request before calling the backend. When the same provider and storage location return, it can recover the operation and record ownership and one sync entry. Players using older plugins can transfer the original through a save bundle and start New Game+ in built-in storage.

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

- **Persistent offline queue.** IndexedDB version 4 adds `syncMeta`, `syncQueue`, `syncConflicts`, and `remoteTombstones`. Local saves and deletions enqueue changes even when no cloud transport is selected.
- **Conflicts.** Sync compares the remote revision against `baseRevision` and checks whether the local slot is dirty. Identical content converges. Divergent edits produce a conflict containing both snapshots. Pass `keep-local`, `use-remote`, or `keep-both` to `resolveConflict(slot, resolution)`. Keeping both leaves the local save in place and writes the remote save to the first free copy slot, such as `01-sync-1`.
- **Cross-Host Portable Save Bundles (`SaveBundle`)**: `exportBundle` and `importBundle` use `format: 1` and `bundle: 'weftale-save-bundle'` with a JCS + SHA-256 integrity digest over slots, ownership records, and `closed` orphan tombstones; any field tampering, slot mismatch, or digest discrepancy fails closed before mutating local storage, enabling lossless interchange between Web and Tauri hosts.
- **Cloud Orphan Deletion Propagation Boundaries**: `public` blocks never emit cloud tombstones; `closed` tombstones obey claimed-wins (`claimed-wins`) and unloaded `pending-confirm` rules while remote slot pulls preserve flags covered by a locally claimed or pending tombstone (see [Orphan Tracking and Cleanup](/en/architecture/orphans#cloud-sync-orphan-deletion-propagation)).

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

- **Completed**: Manual slot saving, loading, deletion, and summaries; rotating auto-save slots (`auto-01`–`auto-10`, read-only Auto tab, disallowed from manual overwrite, excluded from New Game+ targets, cloud sync, and default bundle export, but available for explicitly selected export) and quick-save slots (`quick-01`–`quick-06`, excluded from New Game+ targets but included in cloud sync and default bundle export, `F5`/`F9`, toolbar triggers, and Storage & Cleanup auto-save toggle); JSON codec; IndexedDB `DB_VERSION = 5` backend with `'gcConfig'`, `'publicBlocks'`, `'syncMeta'`, `'syncQueue'`, `'syncConflicts'`, `'remoteTombstones'`, and `'autoSaveConfig'` stores and transactional atomic commits; flag ownership (`schema: 2` forward-migrating `schema: 1`), orphan flagging, and write restrictions; complete orphan GC (`boot:settled` non-blocking trigger, default `30`-day dormancy / `64 MiB` quota / `7`-day anti-fatigue cooldown, shared in-app confirmation modal + `core:settings` Storage & Cleanup tab, default `public` purge plus explicit opt-in & secondary-confirmed stripping of unloaded units' `closed` flag blocks from save slots, and `save:on-gc-completed` emission); cloud save host contracts (`save:cloud` / `save:cloud@1`), persistent offline sync queue, conflict detection using the base revision and content digests, with choices to keep the local save, use the remote save, or keep both, JCS + SHA-256 verified cross-host `SaveBundle` interchange, and cloud orphan deletion propagation (`public` local-only, `closed` claimed-wins and `pending-confirm`); read dialogue tracking; Stage snapshot persistence and restoration; built-in shell with 20 manual slots plus on-demand copy slots, overwrite confirmation dialogs, and missing unit notifications.
- **Unimplemented**: Built-in centralized remote cloud account backends are not implemented (`save:cloud@1` remains a host/third-party implementation slot).
- By design, unloading units marks data as orphaned without deleting progress; orphan GC and cloud `closed` tombstones clean only after conditions and explicit local in-app confirmation (never auto-cleaning `closed` blocks without explicit opt-in and secondary confirmation).
- Closed `SaveGcControl` handles (`config.onGcControl`), `SaveCloudControl` handles (`status`, `conflicts`, `queue`, `pendingTombstones`, `syncNow`, `resolveConflict`, `exportBundle`, `importBundle`, `dismissTombstone` via `config.onCloudControl`), and `SaveAutoQuickControl` handles (`config.onAutoQuickControl`) are injected strictly into the built-in shell, staying absent from ordinary `ctx` services and exposing zero mechanism slots while `save:slots` stays at 6 public methods and `save:orphans` stays read-only (`list()`).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Fallback rules for single implementation slots like `save:backend@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Why `save:orphans` enforces `closed` policy.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Relationship between unit unload notifications and ownership transitions.
- [Orphan Tracking and Cleanup](/en/architecture/orphans): Full lifecycle architecture, `boot:settled`, GC thresholds, and two-step safety boundaries.
- [ScriptPlay](/en/plugins/scriptplay): VM states, flags, and scenario resumption entry points.

2026-12-02 verification note: Building on the 2026-11-18 orphan GC and cloud save contracts, rotating auto/quick save slots (IndexedDB `DB_VERSION = 5`, `auto-01`–`auto-10`, `quick-01`–`quick-06`, and auto-save settings toggle) are landed and verified (`1805 passed | 191 skipped` across Node & Web over 270 passed / 11 skipped files; Linux WebKitGTK `709 passed / 17 skipped`; native packages on a Windows 11 VM, Android 14 emulator, and macOS 15.8.3 VM each pass interactive end-to-end auto/quick save/load loops plus all 41 shared native contracts covering `save-auto-quick` 9, `save-inheritance` 6, `save-indexeddb` 6, `save-cloud` 10, and `playback-renderers` 10; latest full test matrix tracked on [Current Status & Tests](/en/phases/status)).
