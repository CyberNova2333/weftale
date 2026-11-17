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
- Querying and batched persistence of read dialogue keys;
- Saving and restoring Stage snapshots when Stage is present.

**Not responsible for**:

- Defining script VM states or managing scenario resumption (see [ScriptPlay](/en/plugins/scriptplay));
- Concrete presentation execution for visuals or audio (see [Stage](/en/plugins/stage) and [Audio](/en/plugins/audio));
- Cloud saves, cross-device cloud orphan propagation, autosaves, and New Game+; these belong to subsequent phases;
- The visual presentation of save management screens; the built-in shell merely consumes services from this plugin.

## Public Interfaces

Names and policies strictly follow `src/core/save/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `save:slots` | Service | Write edges `trusted`; method-gated (below) | Slot listing (`list`: `public`), saving/loading (`save`/`load`: async `ask-on-use`), deletion (`remove`: `trusted`) |
| `save:codec` | Service | `trusted` | Bidirectional conversion between save objects and JSON strings |
| `save:orphans` | Service | `closed` | Read-only ownership records; registration or mutation not exposed |
| `progress:stats` | Service | `trusted` | Querying and recording read dialogue keys |
| `save:resolve-field` | Mechanism slot | `trusted` | Resolves individual flag values during save generation |
| `save:on-save` | Notification | — | Broadcasts slot summary upon successful save |
| `save:on-load` | Notification | — | Broadcasts results upon completing save load |
| `save:on-orphan-detected` | Notification | — | Broadcasts affected ownership records after unit unloading |
| `save:on-gc-completed` | Notification | — | Broadcasts purge outcome summary after `purgeOrphans` completes cleanup |
| `save:backend@1` | Implementation slot (single) | `trusted` | Default `indexeddb`, falls back on unmount |
| `save:codec-impl@1` | Implementation slot (single) | `trusted` | Default `json`, validates fields and format versions |
| `save:orphan-store@1` | Implementation slot (single) | `closed` | Default `indexeddb`, read-only `list()` |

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
- `save:on-gc-completed` is declared in the contract only and is not currently emitted.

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

- **Completed**: Manual slot saving, loading, deletion, and summaries; JSON codec; IndexedDB `DB_VERSION = 3` backend with `'gcConfig'` and `'publicBlocks'` stores and transactional atomic commits; flag ownership (`schema: 2` forward-migrating `schema: 1`), orphan flagging, and write restrictions; complete orphan GC (`boot:settled` non-blocking trigger, default `30`-day dormancy / `64 MiB` quota / `7`-day anti-fatigue cooldown, shared in-app confirmation modal + `core:settings` Storage & Cleanup tab, default `public` purge plus explicit opt-in & secondary-confirmed stripping of unloaded units' `closed` flag blocks from save slots, and `save:on-gc-completed` emission); read dialogue tracking; Stage snapshot persistence and restoration; built-in shell with 20 manual slots, overwrite confirmation dialogs, and missing unit notifications.
- **Unimplemented**: Autosaves and quick slots are disabled in the UI; cloud synchronization, cross-device cloud orphan propagation, and New Game Plus inheritance are not implemented.
- By design, unloading units marks data as orphaned without deleting progress; orphan GC cleans only after thresholds and explicit in-app confirmation (never auto-cleaning `closed` blocks without explicit opt-in and secondary confirmation).
- Closed `SaveGcControl` handles (`scanGc`, `purgeOrphans`, `skipGcBatch`, `gcConfig`, `setGcConfig`, `resetGcConfig`) are injected strictly into the built-in shell via `config.onGcControl`, staying absent from ordinary `ctx` services and exposing zero mechanism slots while `save:orphans` stays read-only (`list()`).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Fallback rules for single implementation slots like `save:backend@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Why `save:orphans` enforces `closed` policy.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Relationship between unit unload notifications and ownership transitions.
- [Orphan Tracking and Cleanup](/en/architecture/orphans): Full lifecycle architecture, `boot:settled`, GC thresholds, and two-step safety boundaries.
- [ScriptPlay](/en/plugins/scriptplay): VM states, flags, and scenario resumption entry points.

2026-11-17 verification note: Phase 3 completed (`b` deliverables closed), and Phase 4 orphan GC + Linux WebDriver / Android 14 emulator runs verified (`1427 passed | 102 skipped` across Node & Web; Windows 11 & Android 14 `511 passed | 4 skipped`; Linux WebKitGTK `503 passed | 12 skipped`; latest full test matrix tracked on [Current Status & Tests](/en/phases/status)).
