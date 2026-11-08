---
title: Authoring & Ops
description: "Author large plugin author@1: editor:doc draft model, interface declarations, and editor build targets."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/author) as the authoritative reference.
:::

# Author (Authoring & Ops)

Author carries authoring tools and operations capabilities. Currently, only the `editor:doc` draft model is implemented; full editor interfaces, liveops consoles, and telemetry pipelines remain to be implemented. This plugin enters the Root Plugin Manifest (RPM) solely for the editor build target and is excluded from runtime game distribution artifacts.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `author@1` |
| Current Status | In Progress |
| Source Directory | `src/core/author` |
| Page Positioning | Explains draft editing semantics, explicit validation boundaries, and registration status of editor interfaces |

## Responsibilities

**Responsible for**:

- Draft document models built on internal script IR;
- Graph editing operations on nodes, edges, and entry points;
- Explicitly triggered IR v1 validation;
- Decoupling draft saves from formal exports;
- Declaring implementation slots for editor views and telemetry sinks.

**Not responsible for**:

- Runtime gameplay playback, save states, and presentation execution;
- Full visual editor screens, editing previews, or "preview full playback" (implemented in subsequent phases);
- Asset management workbenches and localization translation suites;
- Operations consoles and online live services (see Online under [Planned Plugins](/en/plugins/planned)).

## Public Interfaces

Names and policies strictly follow `src/core/author/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `editor:doc` | Service | `trusted` | Draft model and graph editing operations |
| `ops:console` | Service | `trusted` | Contract declaration only; currently unavailable |
| `telemetry:sink` | Service | `trusted` | Contract declaration only; currently unavailable |
| `editor:resolve-node` | Mechanism slot | `trusted` | Contract declaration only; currently unavailable |
| `editor:on-doc-change` | Notification | — | Emits `{ graphId }` upon load or successful modification |
| `editor:view@1` | Implementation slot (single) | `public` | Currently vacant |
| `telemetry:sink-impl@1` | Implementation slot (single) | `public` | Currently vacant |

### `editor:doc` Methods

- `load(draft)`: Ingests arbitrary JSON objects without validation.
- `snapshot()`: Returns a structured clone of the draft; returns `undefined` if none is loaded.
- `setEntry(nodeId)`: Configures the entry node; `nodeId` must be a non-empty string.
- `putNode(id, node)`: Writes or replaces a node.
- `removeNode(id)`: Removes a node; returns whether deletion occurred.
- `addEdge(edge)`: Appends an edge.
- `removeEdge(index)`: Deletes an edge by array index.
- `validate()`: Audits against IR v1 schema, returning `{ ok: true }` or `{ ok: false, code, detail }`.
- `saveDraft()`: Outputs raw draft JSON text verbatim.
- `exportFormal()`: Validates first; outputs canonicalized JSON string upon passing.

## Key Semantics

### Draft-First, Explicit Validation

- Editing operations do not trigger automatic validation; drafts may remain transiently incomplete.
- Deleting nodes that remain referenced by edges is permitted; referential integrity is checked only during `validate()` or `exportFormal()`.
- Rejects structural errors only, such as non-cloneable values, non-object drafts, or invalid node/edge shapes.
- `validate()` is invoked explicitly by callers; visual previews do not trigger validation automatically.
- Validation failures return error codes and details; formal export failures throw errors with codes.

### Draft Saving vs. Formal Export

| Method | Validates? | Output | Purpose |
| --- | :---: | --- | --- |
| `saveDraft()` | No | JSON string of active draft | Interim persistence during editing |
| `exportFormal()` | Yes | Canonicalized JSON passing IR v1 validation | Formal artifact for runtime distribution |

These represent distinct operations and cannot substitute for one another. `exportFormal()` never outputs artifacts unless validation passes.

### Edge Indexing

`removeEdge(index)` removes items by current array index. Indices shift after removal; callers must re-query `snapshot()` before executing subsequent removals rather than caching legacy indices.

### Change Notifications

`editor:on-doc-change` fires upon draft loading and following successful mutations, with payload `{ graphId }`. When a draft lacks a string `id`, `graphId` reports `undefined`.

### Build Targets

- This plugin enters the RPM exclusively for editor builds: `pnpm run build:editor` outputs `dist-editor/`.
- Runtime release builds (`dist/`) exclude Author completely.
- In development, `pnpm run dev:editor` launches the editor target.
- The editor directly reuses runtime IR and VM engines rather than maintaining separate document schemas; full editor UI components arrive in subsequent milestones.

## Current Implementation Scope

- **Completed**: `editor:doc` loading, snapshotting, editing operations, explicit validation, draft saving, and formal export; contract tests pass in Node and Edge, and editor targets boot to ready via dev servers.
- **Unimplemented**: Visual node editor interface, editing preview, asset management, localization workbench, ops console, telemetry, and analytics.
- **Unimplemented**: `editor:view@1` and `telemetry:sink-impl@1` implementation slots are vacant; `ops:console`, `telemetry:sink`, and `editor:resolve-node` are declared in contracts only.
- **Note**: Unvalidated editing is an intentional architectural decision, not an oversight; callers invoke `validate()` explicitly when integrity checks are required.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Vacant slot semantics for single implementation slots like `editor:view@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Distinctions between `trusted` services and `public` implementation slots.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): How editor builds load Author without polluting runtime artifacts.
- [Script IR](/en/concepts/ir): Document format utilized directly by `editor:doc`.
- [Script IR v1 Schema](/en/reference/ir-schema): Validation rules for `validate()` and `exportFormal()`.
