---
title: Authoring & Ops
description: "Author large plugin author@1: editor:doc draft model, interface declarations, and editor build targets."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/author) as the authoritative reference.
:::

# Author (Authoring & Ops)

Author carries authoring tools and backend operations capabilities. The built-in editor workbench now implements `editor:doc` (including read-only multi-graph/multi-chapter project inspection), single-chapter and whole-project `bundle` (multi-graph, multi-chapter, aggregated assets, and optional signed command plugins) export/read-back, media/localization/skin/workshop panels, whole-project isomorphic playtest, `ops:console`, and `telemetry:sink`. External slots `editor:view@1` and `telemetry:sink-impl@1` remain declared and vacant until third-party plugins register. This plugin enters the Root Plugin Manifest (RPM) solely for the editor build target and is excluded from runtime game distribution artifacts.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `author@1` |
| Current Status | Completed |
| Source Directory | `src/core/author` |
| Page Positioning | Explains draft and multi-graph/multi-chapter project authoring semantics, read-only boundaries, ops/telemetry isolation, and vacant slot status |

## Responsibilities

**Responsible for**:

- Draft document models built on internal script IR with synchronized Blocks / Split / IR JSON views and graph mutations;
- Multi-graph and multi-chapter project workspace orchestration (cross-graph edge verification, `after`/`before` ordering with cycle/anchor checks, `requires` guards, `flagNamespaces`), aggregated media/language/skin assets, optional publisher-signed command plugin attachment, and compact `units/assets` → `units/plugins/<id>` → `units/data` standard `bundle` export and read-back;
- Caller-triggered IR v1 validation, node preview, and single-chapter or whole-project isomorphic playtest;
- Decoupling interim draft saves from validated formal exports and single-chapter datapack outputs;
- Editor-only operations config console (`ops:console`) and default-disabled zero-PII anonymous telemetry (`telemetry:sink`);
- Declaring node display hooks, change notifications, and external view/telemetry-sink implementation slots.

**Not responsible for**:

- Runtime game persistence, settlement flows, or long-lived production playback state;
- Bundling Mods or write-edge extensions (including `editor:resolve-node` hooks) inside whole-project distribution bundles;
- Runtime live-ops player services (see [Online Plugin](/en/plugins/online)).

## Public Interfaces

Names and policies strictly follow `src/core/author/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `editor:doc` | Service | `closed` (read methods `public`; write & export methods `closed`) | Draft and project query/editing operations; write/export methods are restricted to the built-in editor via `AuthorControl` |
| `ops:console` | Service | `closed` (read/validate methods `public`; admin publish methods `closed` `async`) | Local schema/guard validation, offline JSON export, and controlled adapter publishing for 6 operations config categories |
| `telemetry:sink` | Service | `closed` (`status`/`auditLog` `public` `async`; `record` `trusted` `async`; admin controls `closed` `async`) | Default-disabled (`enabled: false`), 7-day TTL zero-PII allowlist telemetry sink with audit logging |
| `editor:resolve-node` | Mechanism slot | `trusted` | Customizes displayed block titles and existing parameter hints in previews/playtests without mutating source drafts |
| `editor:on-doc-change` | Notification | — | Emits `{ graphId }` upon load or successful modification |
| `editor:view@1` | Implementation slot (single) | `public`, `onUnload: vacant`, `selectPolicy: never` | Reserved external editor view slot; currently vacant by default |
| `telemetry:sink-impl@1` | Implementation slot (single) | `public`, `onUnload: vacant`, `selectPolicy: never` | Third-party anonymous telemetry receiver slot; currently vacant by default |

### `editor:doc` Methods

Public read-only methods (`mode: 'read'`, `policy: 'public'`):

- `inspectBlockPalette()`: Returns cloned templates for built-in blocks and approved extension commands.
- `snapshot()`: Returns a structured clone of the active graph draft; returns `undefined` if none is loaded.
- `validate()`: Audits the active draft against IR v1 schema, returning `{ ok: true }` or `{ ok: false, code, detail }`.
- `saveDraft()`: Outputs raw draft JSON text verbatim.
- `checkIrCompatibility(ir)`: Checks script IR or pack manifest IR compatibility ranges, throwing on unsupported targets.
- `projectSnapshot()`: Returns a read-only project snapshot containing `activeGraphId`, cloned `graphs`, ordered `chapters`, and `flagNamespaces`.
- `listGraphs()`: Returns a sorted array of graph IDs (`string[]`) for the current project; use `projectSnapshot().graphs` for cloned graphs.
- `listChapters()`: Returns cloned chapter definitions (`id`, `title`, `entry`, `after`/`before`, `requires`).

Built-in write and export methods (`mode: 'write'`, `policy: 'closed'`, invoked only by the built-in shell via `AuthorControl`):

- `load(draft)`: Ingests incomplete JSON drafts; rejects explicit higher or unsupported `ir` versions while preserving the existing draft.
- `setEntry(nodeId)`, `putNode(id, node)`, `removeNode(id)`, `addEdge(edge)`, `removeEdge(index)`: Mutate the active graph structure.
- `exportFormal()`: Validates first; outputs canonicalized JSON string upon passing.
- `exportDatapack(options, format)`: Exports a single-chapter datapack as ZIP or directory.

## Key Semantics

### Draft-First, Explicit Validation

- Editing operations do not trigger automatic validation; drafts may remain transiently incomplete.
- Deleting nodes that remain referenced by edges is permitted; referential integrity is checked only during `validate()` or `exportFormal()`.
- Rejects structural errors only, such as non-cloneable values, non-object drafts, or invalid node/edge shapes.
- `validate()` is invoked explicitly by callers; visual previews do not trigger validation automatically.
- Validation failures return error codes and details; formal export failures throw errors with codes.

### Using the Block Workspace

The workbench opens in Blocks mode. Wide screens show the categorized library, current node script, and live node preview in three areas. Narrow screens place them vertically in the same order. Split and Code modes edit the same IR JSON document.

- Drag a template to the beginning, between instructions, or the end of the script and release on a highlighted slot. Drag an existing block by its handle to reorder it. Clicking a template adds it before the node's end instruction so the new content remains reachable.
- Focus a template or handle and press Space or Enter to pick it up. Use the arrow keys to choose a slot, Home / End for the beginning or end, and Enter or Space to place it. Escape cancels; leaving with Tab also cancels. Touch input uses the same slots and placement flow.
- A drag only shows the proposed position until a valid placement is confirmed. Releasing outside the script, cancelling the pointer, switching views, or leaving the page does not commit the drag. Form editing and text selection remain available.
- Conditions can nest `all`, `any`, `not`, and `flag` using the existing IR representation. Invalid JSON stays intact in the code editor and temporarily blocks visual writes until corrected.

Node previews continue to use the production playback implementation and update after block edits. Full playtests and formal exports retain their existing validation gates. Block connections edit this framework's instruction sequence without introducing another project format or virtual machine.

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

### Multi-Graph & Multi-Chapter Project Bundle

The built-in editor uses `AuthorControl` to expose the whole-project workspace (`createProjectWorkspace` and `readProjectBundle`) without opening bundle write endpoints to extensions:

- **Graph & Chapter Checks**: Verifies IR v1 validity and cross-graph transition targets across all project graphs, checks chapter `entry` references, validates `after`/`before` topology (no missing anchors, duplicate ordering conflicts, or cycles) and `requires` conditions, and aggregates PNG/audio media, language tables, and optional control-level skins (live-previewed inside an isolated same-origin `<iframe>`).
- **Signed Command Plugin Attachment & Compact Layout**: Optionally embeds publisher-signed workshop command plugins verified via `verifyWorkshopSignature`; strictly rejects `mod` units, write edges, or `editor:resolve-node` hooks. Exported standard `kind: "bundle"` ZIP or directory packages follow the compact `units/assets` → `units/plugins/<id>` → `units/data` order, load in one call through `KernelControl.load()`, and can be re-imported across sessions for further editing or whole-project isomorphic playtesting.

### Build Targets

- This plugin enters the RPM exclusively for editor builds: `pnpm run build:editor` outputs `dist-editor/`.
- Runtime release builds (`dist/`) exclude Author, project bundles, skin workspaces, `ops:console`, and `telemetry:sink` completely.
- In development, `pnpm run dev:editor` launches the editor target.
- The editor directly reuses runtime IR and VM engines for node previews, single-chapter playtests, and whole-project isomorphic playtests rather than maintaining a separate runtime model.

## Current Implementation Scope

- **Completed**: `editor:doc` read/write contracts including `projectSnapshot`, `listGraphs`, and `listChapters`; multi-graph/multi-chapter project workspace and compact `bundle` (ZIP/directory) export and read-back; single-chapter datapack export; media, localization, control-level skin (isolated `<iframe>` preview), and workshop command plugin workspaces; node preview and whole-project isomorphic playtest; `editor:resolve-node` display hooks; `ops:console` config tooling and default-disabled zero-PII `telemetry:sink` — verified across web browsers and Linux, Windows 11, Android 14, and macOS native WebViews.
- **Optional implementation slots**: External slots `editor:view@1` and `telemetry:sink-impl@1` remain vacant by default when no third-party plugin registers (`selectPolicy: 'never'`).
- **Note**: Unvalidated editing mutations are intentional by design; callers invoke `validate()` explicitly, and formal/datapack/project-bundle exports perform full checks before writing outputs.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Vacant slot semantics for single implementation slots like `editor:view@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Distinctions between `trusted` services and `public` implementation slots.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): How editor builds load Author without polluting runtime artifacts.
- [Script IR](/en/concepts/ir): Document format utilized directly by `editor:doc`.
- [Script IR v1 Schema](/en/reference/ir-schema): Validation rules for `validate()` and `exportFormal()`.
