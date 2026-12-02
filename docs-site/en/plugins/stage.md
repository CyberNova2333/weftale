---
title: Stage
description: "Stage large plugin stage@1: backdrops, character portraits, camera, layer composition, transitions, and Canvas/Pixi compositors."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/stage) as the authoritative reference.
:::

# Stage

| Item | Details |
| :--- | :--- |
| Contract Version | `stage@1` |
| Current Status | Completed (registered Phase 2 scope) |
| Source Directory | `src/core/stage/` |
| Page Positioning | Presentation stage reference: mounting viewports, resolving portraits, compositing layers, and switching compositors |

Stage is responsible for "everything visible": backdrops, character portraits, camera work, screen transitions, and layer ordering. It does not parse scripts or decode assets directly; all graphical assets are acquired strictly through the Asset pipeline.

## Responsibilities

**Responsible for**:

- Mounting the stage container into the playback viewport and establishing logical resolution and scaling rules.
- State management for backdrops, character portraits, camera transformations, and full-screen transitions.
- Layer composition: Backdrop → Cast → Visual Effects, with ordering adjustments via mechanism slots.
- Renderer implementation slots: Compositor, cast renderer, backdrop renderer, and transition renderer.
- Runtime switching between default Canvas 2D and on-demand PixiJS rendering backends.
- Re-fetching and re-rendering upon asset invalidation notifications.

**Not responsible for**:

- Does not read or decode asset bytes; textures are acquired via `asset:acquire` with `as: 'texture'`.
- Does not determine when presentation actions occur; commands are orchestrated by ScriptPlay's VM and dispatched to Stage via `script:presentation@1`.
- Does not play audio.
- Does not implement input routing or UI navigation.
- Does not interpret the contents of `params`; they are forwarded verbatim to cast renderers.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `stage:bg` | `trusted` | `set(vpath | null, { transition?, ms? })` |
| `stage:cast` | `trusted` | `apply({ id, action, asset?, position?, layer?, params?, transition?, ms? })`, structurally identical to `core:cast` |
| `stage:camera` | `trusted` | `apply({ action, params?, ms? })` |
| `stage:compose` | `trusted` | `snapshot()` → `{ bg, cast: [{ id, asset, position, layer, params? }], camera: { zoom, x, y } }` (read-only) |

### Mechanism Slots

| Name | Policy | Description |
| :--- | :---: | :--- |
| `stage:resolve-effect` | `trusted` | Receives `{ name, target, params }` and outputs an effect runner `{ run(scene, { target, params, ms, signal }) }`; empty output triggers graceful fallback |
| `stage:resolve-composition` | `trusted` | Receives layer list `[{ kind, id?, layer, seq }]` and outputs a reordered list |

No built-in effects are shipped in the initial phase; `stage:resolve-effect` serves as an extension seam for mods. `stage:resolve-composition` modifies ordering only, without adding or deleting layers.

### Notifications and Implementation Slots

| Name | Category | Policy | Description |
| :--- | :--- | :---: | :--- |
| `stage:on-transition` | Notification | — | `{ kind: 'bg' | 'cast' | 'screen', name, state: 'start' | 'end' }` |
| `stage:on-cast-change` | Notification | — | `{ id, action }` |
| `stage:compositor@1` | Implementation slot (single) | `public` | Built-in `canvas` (default) and `pixi`; `{ backend, mount(root, size) → Scene | Promise<Scene> }` |
| `stage:cast-renderer@1` | Implementation slot (multi) | `public` | Built-in `canvas-image`, `pixi-image`; `{ backend, kinds, mount, update, unmount }` |
| `stage:bg-renderer@1` | Implementation slot (multi) | `public` | Same as above |
| `stage:transition-renderer@1` | Implementation slot (multi, keyed by transition name) | `public` | Built-in `core:fade`, `core:fade-out`, `core:fade-in`; `{ backend (one or more), run(scene, { target, from?, to?, ms, signal }) }` |

Scene shape: `{ layer(kind, order), camera(state, { ms, signal }), screen(opacity), dispose() }`; renderer handles must provide a readable/writable `opacity`.

## Key Semantics

### Mounting and Coordinates

- When the first presentation command arrives, Stage inserts a `div.adv-stage` at the front of `platform:host.surface()`, positioned beneath the dialogue box.
- The logical viewport is 1280×720, uniformly scaled to container dimensions with centered letterboxing/pillarboxing; landscape vs portrait layouts are handled by shell styling.
- Positions `left` / `center` / `right` map horizontally to 0.25 / 0.5 / 0.75; numeric values 0–1 represent the fractional horizontal center of the character portrait.
- `show` defaults to `center` when position is omitted; `layer` defaults to 0.
- Character portraits are placed into the logical canvas at native pixel dimensions, bottom-aligned with canvas baseline; backdrops uniformly cover the canvas, cropping overflow.

### Composition Order

```text
Backdrop Layer
  └─ Cast Layer (sorted ascending by layer; tied layers ordered by arrival time)
       └─ Effect Layer
```

`stage:resolve-composition` receives `[{ kind, id?, layer, seq }]` before sorting and returns an ordered list. Stage does not evaluate sorting reasons, simply composing in the returned order.

### Asset Categories and Renderer Selection

- Asset categories are derived from the "type" segment of the VPath, e.g., `assets/<ns>/image/...`.
- The `image` category is acquired by Stage as `as: 'texture'` and released upon replacement or exit.
- Other categories (such as proprietary Live2D models) are fetched independently by specialized renderers; Stage forwards the VPath verbatim.
- When multiple renderers match the same backend and category, plugin entries take precedence over built-in entries in order of registration.
- If no matching renderer exists, the character portrait retains its logical state without being drawn; presentation execution does not abort.

### Character Portrait Actions

| Action | Semantics |
| :--- | :--- |
| `show` | Treated as `change` if already on stage; defaults to `center` if position omitted |
| `change` | Treated as `show` if not on stage; `asset` may be omitted to retain current asset |
| `hide` | Safe no-op if character is not on stage |
| `move` | Throws `not-found` if character is not on stage |

- `params` represents an opaque payload passed to cast renderers; Stage clones and freezes freezable properties without interpreting contents. If typed arrays are present, renderers and `snapshot()` receive independent copies to avoid mutating array elements and corrupting director state or save files; this does not imply typed arrays themselves are frozen.
- Each command's `params` completely replaces previous parameters without deep merging.
- When the asset remains unchanged, Stage calls renderer `update` without re-mounting or transitioning; changing assets triggers re-acquisition and mounting.
- `hide` / `move` do not carry `params`.
- Both `snapshot()` and save/load cycles preserve `params`.

### Transitions and Camera

- Omitting `transition` triggers an immediate cut; `ms` defaults to 500.
- `core:fade` performs cross-fades; `core:fade-out` / `core:fade-in` execute full-screen blackouts (`core:transition`).
- If a new command targeting the same entity arrives while a transition is active, the active transition jumps immediately to its final state without queueing.
- The `from` / `to` parameters provided to transition renderers are proxy handles with read/write controls; writing to `opacity` after a transition completes or aborts is ignored with a one-time warning. `signal` notifies cooperative cancellation rather than forced termination; the director writes final states using concrete handles once transitions conclude.
- Camera actions: `shake { amplitude?=12 }`, `zoom { scale, x?=0.5, y?=0.5 }`, `pan { x, y }`, `reset`; `ms` defaults to 0.
- Screen shaking is a transient visual effect and does not persist in state; snapshots record only `zoom`, `x`, and `y`.
- The built-in Canvas and Pixi stages suppress shake when the system requests reduced motion. A preference change takes effect on the next rendered frame. Panning, zoom, and instruction timing are preserved. Turning the preference off restores the current quality tier’s behavior.

### Compositor Switching and Invalidation

- Switching `stage:compositor@1` rebuilds the entire stage from current state: reusing already acquired textures and restoring camera and blackout states.
- Stage tracks the viewport DOM node assigned during mounting; if the viewport node is replaced, the stage rebuilds entirely even if the compositor entry hasn't changed, disposing scenes on stale nodes rather than reusing them across elements.
- Character operation tokens increment globally; upon failures, dismissals, or stage teardown, orphaned tokens are cleaned up to prevent failed commands under many unique IDs from accumulating stale state or colliding with new operations.
- When `asset:on-invalidate` affects visible assets, Stage re-acquires and re-draws them; portraits whose assets fail acquisition retain logical state.
- During save loading, Save restores state by successively calling `stage:bg.set`, `stage:cast.apply` (with `params`), and `stage:camera.apply`.

### Canvas and Pixi

- `canvas` is the default compositor using Canvas 2D without extra runtime dependencies.
- The `pixi` compositor loads `pixi.js` 8.22.0 on-demand on first mount, pre-loading `pixi.js/unsafe-eval` to operate smoothly under strict CSP environments without `unsafe-eval`.
- Both backends provide identical service semantics; differences lie strictly in rendering implementations and compatible renderer entries.
- Backend identifiers are declared via the `backend` field in `stage:compositor@1` entries, matching cast, backdrop, and transition renderers by `backend` and category.

## Current Implementation Scope

**Completed**:

- Four services, two mechanism slots, two notifications, four implementation slots, and built-in entries.
- Dispatcher unit tests verifying semantics with mock backends; contract test suites passing in Node and Edge, with Edge verifying real Canvas drawing, plugin renderer priority, and full stage rebuilds on switching to Pixi.
- Pixi backend tested inside development CSP pages covering loading, rendering, camera transformations, and teardown without CSP violations.
- Presentation executors registered for `core:bg`, `core:cast`, `core:camera`, `core:transition`, and `core:effect` with `script:presentation@1`; all complete instantly with `ms: 0` during fast-forward.

**Incomplete / Limitations**:

- Phase 2 complete; verified across 409 automated checks on Windows WebView2 and Android with real scenarios, backed by display-capture evidence from the Android emulator.
- No built-in visual effects are bundled initially; `stage:resolve-effect` provides an extension seam only.
- Renderers for other asset types (e.g., proprietary Live2D formats) are not bundled in this repository and must be registered via plugins.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Asset Pipeline Architecture](/en/architecture/asset)
- [Asset](/en/plugins/asset)
- [ScriptPlay](/en/plugins/scriptplay)
- [Audio](/en/plugins/audio)
