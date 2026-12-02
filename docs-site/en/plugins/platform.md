---
title: Platform
description: "Platform large plugin platform@1: host abstraction, backend selection, in-package path redirection, and UI layer interfaces."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/platform) as the authoritative reference.
:::

# Platform

| Item | Details |
| :--- | :--- |
| Contract Version | `platform@1` |
| Current Status | In Progress |
| Source Directory | `src/core/platform/` |
| Page Positioning | Host abstraction and UI layer reference: how backends are selected, asset paths redirected, and screens registered/navigated |

Platform consolidates disparities between standard web browsers and Tauri desktop/mobile hosts behind a unified abstraction, registering shell UI layer interfaces as formal parts of the large plugin contract. It tracks state and dispatches requests only; visual rendering remains the responsibility of the shell.

## Responsibilities

**Responsible for**:

- Story input maps keyboard activation, mouse clicks, and taps to advance, confirm a choice, or go back.
- Host abstraction: Platform host metadata, capability tables, implementation slot selection, and playback viewport DOM handles.
- In-package logical path redirection: Modifying `pack` candidate sources within the Asset resolution stage.
- UI layer: Screen entry registration and resolution, navigation stack management, and skin registries.
- Shell requests: Emitting user requests ("open saves / menu / backlog / settings") as factual notifications, without synchronous callbacks or invoking shell methods directly.

**Not responsible for**:

- Does not probe runtime environments dynamically; host environments are determined once during boot and passed in via `PlatformConfig.host`.
- Does not render UI components, manage modal overlay stacks, or persist player settings.
- Application-wide offline mode is planned.
- Does not read asset bytes; file retrieval is performed by Kernel and Asset.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `platform:host` | Write edges `closed`; read methods `public`; `select` `closed` | `info()`, `surface()`, `language()`, `fonts()`, and `resolveAssetUrl()` permit read-only invocations; `select(name)` is restricted to control plane and blocked by Guard Proxy for extensions |
| `input:route` | Closed write policy, public read-only `resolve` | `resolve(target, signal)` dispatches through the active `input:scheme@1` implementation to resolve advance, confirm, back, choice focus movement, and story-dialogue multi-touch shortcuts (history, toggle hide, toggle AUTO, toggle SKIP). Defaults to `builtin` and player story keys; third-party schemes receive frozen coordinate-free signal snapshots, outputs are sanitized per target (errors/invalid values safely fall back to `undefined`), and system Escape and explicit Back button clicks are always preserved. |
| `perf:tier` | Public read-only `current` | Samples 15 consecutive foreground frame intervals after the first frame. A median of 40 ms or more gives `low`, otherwise `standard`. With insufficient samples, `unknown` uses standard visuals. In low tier, built-in stages omit shake offsets and preserve camera timing. |
| `a11y:reduced-motion` | Public read-only `current` | Returns `true` when the system requests reduced motion. With no request or no media query support, it returns `false`. Changes apply during playback. |
| `ui:navigator` | `trusted` | `open(name, params?)` pushes screen; `back()` pops screen, returning `false` at root; `current()`; `subscribe(listener)` |

### Mechanism Slots

| Name | Policy | Description |
| :--- | :---: | :--- |
| `platform:resolve-asset-url` | `trusted` | Receives `{ vpath, as, source }` and outputs redirected package source `{ scheme: 'pack', unit, version, path }`; targets verified by Asset against active snapshot |

### Notifications

| Name | Payload | Trigger Timing |
| :--- | :--- | :--- |
| `platform:on-capability-change` | Same as `info()` | Active backend changes, including manual slot selection, auto-selection, unregistration, or unit unload |
| `platform:on-ui-request` | `{ view: 'save' \| 'quick-save' \| 'quick-load' \| 'menu' \| 'history' \| 'settings' }` | Renderer requests shell to open designated overlay; carries no callbacks and return values do not affect scenario execution |
| `platform:on-asset-url-change` | None | Redirection slot hooks register, unregister, or active host backend switches |
| `ui:on-navigate` | `{ from?, to }` | Navigation stack changes; factual notification only |

### Implementation Slots and Registries

| Name | Category | Policy | Cardinality / Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `host:backend@1` | Implementation slot | `public` | `single` / `builtin` | Boot-selected host backend registered under fixed name `builtin` (`selectPolicy: never`); web and Tauri provide separate implementations under the same name; data-pack scenario declarations are intentionally disallowed; supports standalone Settings selection and strict local persistence, falling back to `builtin` on unmount while remembering the selection and restoring on reload |
| `input:scheme@1` | Implementation slot | `public` | `single` / `builtin` | Third-party story input scheme slot (`selectPolicy: never`); entry `{ label?, resolve(target, signal) }`, uses "Registration + Selection" without replacing `builtin` automatically; falls back to `builtin` on unmount while remembering the selection and restoring on reload |
| `ui:screen@1` | Implementation slot | `public` | `multi` / — | Entry `{ screen, render(container, { params, navigate, back }) }`, registered under its own implementation name, declaring served screen; vacant on unmount |
| `ui:skins` | Registry | `public` | — | Entry `{ name, tokens?, slices?, controls? }`; files must be `.json` under `assets/<ns>/skin/`, containing at least one section |
| `ui:screen-defaults` | Registry | `public` | — | Entry `{ screen, impl }`; data pack declaration of default screen implementation, taking last declaration in loading order |

## Key Semantics

### Host Information and Backend Selection

`info()` returns an isolated snapshot:

```ts
{
  backend: string,
  tier: 'web' | 'tauri-desktop' | 'tauri-mobile',
  capabilities: Array<{
    name: string,
    sensitivity: 'T1' | 'T2' | 'T3',
    available: boolean
  }>
}
```

Mutating returned arrays or capability descriptors does not affect the host's internal capability table. Marked unavailability indicates factual lack of capability, not that the host provided a polyfill.

Selection precedence order:

1. Explicit user selection (`select(name)` / startup `restore(name)`): can lock `builtin` (ignoring tier auto-matching) or pick a loaded third-party backend;
2. Tier matching (active only when set to "Follow Auto", i.e. `undefined`): earliest registered entry matching the current host tier;
3. Default built-in entry (`builtin`).

Data-pack scenario declarations are intentionally disallowed for `host:backend@1`: because the host backend governs `caps:*` and module execution, untrusted data packs must not silently switch it. `select(undefined)` returns to automatic mode; unknown names passed to `select` throw `SlotError` while preserving existing selection. Choices made under Settings → Host & Platform are saved via strict IndexedDB transactions on the device (never in story saves), invalid records safely fall back to automatic mode, and write failures display an error without changing the active choice. Selecting the already active backend does not emit duplicate notifications; unmounting inactive entries leaves the active backend untouched; unmounting a user-selected third-party backend falls back directly to `builtin` (never silently jumping to another tiered backend), broadcasts `platform:on-capability-change` and `platform:on-asset-url-change`, marks the remembered choice as "Unmounted" in Settings, and automatically restores it when the plugin reloads.

`platform:host.select` as well as slot `select` and `restore` belong exclusively to the control plane (`selectPolicy: never`). Extension units attempting to select or restore implementations via service proxies are rejected by Guard; registering a backend or screen implementation grants no authority to alter user preferences.

### Pinning Backend During Loading

On each invocation of `load`, Kernel queries the active entry of `host:backend@1` via Cordis, pinning this backend prior to reading sources. Admission checks, re-evaluation after user adjudication, capability construction, and module execution all utilize this identical backend instance, shared across all units in a bundle pack. Mid-flight switching or revoking backend registrations does not alter active load operations; subsequent loads consume the updated backend, while already loaded units retain their original capability instances.

Host entries are defined by `HostBackend`:

| Member | Function |
| :--- | :--- |
| `name`, `tier` | Implementation name and platform tier |
| `capabilities()` | Returns `{ name, sensitivity, available }[]` |
| `createCap(name, unit)` | Constructs capability object for approved unit; concrete interfaces defined per capability |
| `importModule(code, label)` | Executes loader-verified ESM code, returning module exports |
| `language()` | Returns UI language tag; defaults to `und` on read failure or empty value |
| `fonts()` (optional) | Provides chapter font installation; if omitted, Text skips font subsetting and continues with base fonts |

Platform implementations for web and Tauri reside in `src/host/web/` and `src/host/tauri/` respectively. `info().capabilities` reports the three capabilities declared in `src/host/shared/capabilities.ts`: `caps:raw-bytes` (available), `caps:fs-read` (available, isolation only), and `caps:net-fetch` (unavailable). Standard extension units cannot obtain capability objects and calling `createCap` throws an immediate error; module execution utilizes blob URLs and native custom protocols respectively.

UI language queries and font installations are optional services exposed by host adapters; framework core never touches `navigator` or `document.fonts` directly. If the host cannot determine language, it returns `und`; if font mounting is unsupported, Text logs a notice and retains base fonts.

### In-Package Path Redirection

Execution occurs strictly in Stage ① (Resolution) of Asset's five-stage pipeline:

1. Asset resolves candidate sources via `asset:resolve-path` and `asset:resolve-source-order`;
2. For each `pack` candidate, invokes `platform:host.resolveAssetUrl` to redirect paths;
3. From this point onward, the source stack is not re-queried.

Redirection targets may point to any file within any loaded asset pack present in the current resolution snapshot. Targets absent from the snapshot, version mismatches, malformed paths, or non-existent files trigger `redirect-invalid` without falling back to arbitrary files.

`asset:acquire`, `asset:exists`, and `asset:fingerprint` share this redirection; `asset:list` continues enumerating physical package paths without fabricating virtual aliases. Cache keys incorporate physical targets; unmounting either source or target packs invalidates associated paths. Upon receiving `platform:on-asset-url-change`, Asset conservatively flushes in-memory caches and emits `asset:on-invalidate` for cached paths.

### UI Layer

Screen identifiers and command names share the `<ns>:<name>` syntax. Multiple implementations may register under the same screen ID, resolved via "Registration + Selection":

1. Implementation explicitly selected by the user and currently registered;
2. Implementation declared in data packs via `ui:screen-defaults` and currently registered;
3. Built-in implementation; if absent, the earliest registered implementation for that screen.

Registering plugin entries does not overwrite built-in screens automatically. Declarations in data packs take the latest layer in load order, picking the later declaration within the same layer; unmounting restores declarations from preceding layers. Declared implementations that are not registered fall back to built-ins without loading code automatically on behalf of users.

`screens.ts` exposes `candidates(screen)`, `resolve(screen)`, and `picked(screen)` to query candidates, active implementations, and recorded choices. `choose(screen, name)` records choices (`undefined` clears); `restore(screen, name)` restores choices before registrations occur during boot. Both write APIs belong to the control plane and are rejected when called by loaded units through service proxies.

The shell persists user screen implementation preferences across sessions. If a chosen implementation unmounts, the system renders the default implementation while marking the entry as "Unmounted" in settings, restoring selection upon re-registration; passing non-existent or incompatible entries to `choose` directly throws an error.

Navigation semantics:

- `open` accepts only screens with registered entries; parameters must be objects, cloned and frozen layer-by-layer via structured cloning; non-cloneable arguments reject without mutating the navigation stack;
- `back()` returns `false` at root of stack;
- Every stack modification emits `ui:on-navigate` with payload `{ from?, to }`;
- The shell mounts the top of the stack only, unmounting older screens upon navigation; rendering exceptions clear the failed container, display error notices, and pop back to the prior screen rather than leaving broken views in the foreground.

Current built-in screens:

| Screen | Registrant and Behavior |
| :--- | :--- |
| `core:home` | Registered by Platform, rendered by shell; serves as root of navigation stack at boot, displaying chapters, save/load, and standalone settings |
| `core:settings` | Registered by Platform, rendered by shell; features Audio, Text, Display, Story Keyboard, Storage & Cleanup, Host & Platform, plus Online-backed Download Routes and Account sections (disabled when Online is unavailable) |
| `core:story` | Registered by ScriptPlay; accepts `{ chapter: <chapterId> }` or `{ resume: true }` only, starting playback on mount, halting on unmount |

`core:story` rejects invocations with missing arguments, combining both parameters, or passing unrecognized fields; loading saves requires the shell to call Save first before entering story mode with `{ resume: true }`. Normal scenario ends, halts on unknown instructions, and runtime errors emit `script:on-flow-end` to notify the shell; manual stops suppress this event. See [ScriptPlay](/en/plugins/scriptplay).

Save/load dialogs, in-game menus, backlog logs, and quick setting drawers open via `platform:on-ui-request` without entering the navigation stack. Shell telemetry, boot statuses, tasks, and unit lists belong to the control plane and cannot be replaced by custom home screens; standalone settings temporarily hide these panels while retaining top/bottom chrome bars.

### Hardware Back Button

Esc and Android physical back buttons share unified routing: active modal overlays close first; dialogue boxes restore if hidden; autoplay or fast-forward halts if running; otherwise the playback menu opens; other screens pop to previous layers, absorbing silently at root. Scenarios exit via "Return to Title" in the menu; Android back buttons do not trigger WebView history back navigation or quit the application.

When admission adjudication or trust management screens are visible, the shell intercepts Android back events and routes them to the trust view. Adjudication dialogs treat back as rejection, while management screens simply close; underlying scenarios, menus, and navigation stacks remain untouched, ensuring back buttons never accidentally authorize untrusted extensions.

### Skins

Data packs register `ui:skins` entries, while asset packs provide JSON descriptors and sprite textures. All three JSON files reside under `assets/<ns>/skin/` and undergo granular property validation; invalid entries are logged under `rejected` with degradation notices, leaving valid rules functional:

| File | Content | Validation Rules |
| :--- | :--- | :--- |
| `tokens.json` | Flat table of design tokens, or `{ light: {…}, dark: {…} }` | Whitelisted color variables only; excludes font families; values restricted to `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`; rejects `url(`, `var(`, `;`, `}` |
| `slices.json` | "Skin Name → `{ image, slice, repeat? }`" | `image` must reside in `assets/<ns>/skin/`; `slice` specifies top, right, bottom, left offsets (integers 0–1024); `repeat` accepts `stretch` (default) or `round` |
| `controls.json` | "Skin Name → Control Properties" | Validated properties for position, dimensions, fill, icon, color, border, radius, padding, typography, shadow, opacity, z-index; invalid properties/values rejected per property |

Flat variable tables apply across both light and dark themes; themed schemas accept only `light` and `dark` top-level keys; supplying a single theme leaves the other on default color schemes.

Skin names follow `<screen>.<control>[.<instance>][:<state>]`, with states supporting `hover`, `pressed`, `disabled`, `active`, `checked`, `playing`. State-specific selectors take precedence over unstated counterparts:

```text
settings.range.track.bgm:disabled
→ settings.range.track:disabled → settings.range:disabled
→ settings.range.track.bgm → settings.range.track → settings.range
```

9-slice scaling selects the first matching rule, overlaying sprites on top of controls' default background colors; semi-transparent sprites do not clear base colors, requiring explicit `background` overrides in `controls.json` when desired. Control properties cascade from general to specific, overriding declared properties only, with landscape and portrait positions inheriting independently. Built-in control names and states are consolidated in `src/shared/skin-names.ts` and generated tables, tagged in DOM via `data-skin`.

Core constraints in `controls.json`:

| Property | Range and Behavior |
| :--- | :--- |
| `position` | `landscape` / `portrait` specify `{ anchor, x, y }`; nine directional anchors, offsets −512 to 512 CSS px; declaring one orientation preserves built-in layout for the other; positions clamped to parent container; list items reject positioning |
| `width`, `height` | 1–2560 CSS px; adjusts visual dimensions without shrinking hit-test bounds |
| `fill`, `icon` | Images must reside in skin directory; fill modes accept `cover` / `contain` / `stretch`; icons apply only to controls with icon slots |
| `borderWidth`, `radius`, `padding` | Borders 0–16 px; radius and padding 0–64 px (single value or 4-value syntax) |
| `fontSize`, `fontWeight`, `textAlign` | Font size 12–48 px; weights 400 / 700; alignment left / center / right |
| `shadow`, `opacity`, `layer` | Shadow offsets −32 to 32 px, blur 0–64 px; opacity 0–1 (interactive controls clamped to ≥ 0.6); z-index integers 0–9 |

Positions and dimensions correspond **one-to-one with CSS pixels**, decoupled from the 1280×720 aspect-ratio scaling of the stage; shell display scaling (90%, 100%, 110%, 125%) applies globally across the entire shell. Interactive controls pad hit areas to at least 44×44 CSS px using transparent margins without inflating visual layout; hit extensions sit beneath control content without occluding adjacent buttons, preserving clickability on extended zones; overlapping hit zones prioritize higher z-index controls. Skins cannot modify event bindings, tab orders, or remove focus outlines; security-critical views like trust dialogues never load custom skins.

### Default Skin, Selection, and Fallbacks

On first boot without skin selection history, the shell selects the `ui:skins` entry named `default`. The built-in data pack registers "Core Built-in Default Skin", accompanied by an asset pack providing three JSON files and sprites, resolved via the unified Asset source stack.

Skin selections in settings persist across restarts. Explicitly selecting "Built-in Styling (No Skin)" preserves unskinned presentation on subsequent boots; unmounting units providing active skins preserves selections while temporarily rendering built-in styling, restoring custom skins upon unit re-registration.

Resetting display settings restores default skins, reverting to the initial first-boot skin choice; built-in styling is used only when default skins are missing. Light mode, 100% display scale, and "Follow Default" screen implementations are simultaneously restored. The built-in skin includes complete dialogue typography color sets and removes fixed button widths on toolbars to prevent text overflow.

Unreadable skin files fall back entirely to built-in styling; illegal fields reject individual properties only; single image load failures skip dependent visual rules and log errors. Missing default skins or skin application failures never block application startup. Switching or unmounting skins flushes old styles and sprite URLs; unsupported CSS selectors skip invalid rules, and support cannot be claimed on legacy browsers based on partial fallback execution.

## Current Implementation Scope

Open Settings → Story Keyboard to change the story controls. Players can change advance/confirm, back, previous choice, and next choice as a group. Conflicts identify both actions. The settings persist on the device and can be reset to their defaults. Escape remains available for system Back. The independent trust page handles its own keyboard input.

Story controls support standard-mapped gamepads. The shell sends fresh button presses to `input:route`. D-pad Up and Down cycle through enabled choices. Confirm reveals a line, advances the story, or selects the focused choice. Each Back press acts on one layer. It closes the top modal if present, otherwise the drawer, and reaches the story only when both are closed. Opening the independent trust page suspends gamepad input. A held button must be released and pressed again after dismissal.

Story multi-touch gestures now run through a unified recognizer wired into read-only `input:route` and `input:scheme@1` (never exposing touch coordinates, while keeping `touchstart`/`touchmove`/`touchcancel` passive so native scrolling and pinch-zoom remain unblocked). Alongside **two-finger tap Back** (under 400 ms and 8 CSS px travel/span slop, closing modals then drawers before applying story Back), five additional gestures are active **strictly in pure story dialogue state** (no open modals or drawers, not on choices, editable controls, non-story screens, or the isolated trust page): **two-finger swipe up** opens story history, **two-finger swipe down** and **three-finger tap** toggle dialogue hiding without advancing (note that some mobile OSes or trackpads may intercept three-finger gestures), **two-finger swipe right** toggles AUTO playback, and **two-finger long-press** (≥ 400 ms while stationary within 8 CSS px) toggles SKIP fast-forward (staying active on lift without double-firing). Two-finger swipes require both fingers to move at least 48 CSS px in the same primary direction within 800 ms, lateral drift ≤ 0.55× primary travel, span delta ≤ 24 CSS px (and ≤ 0.35× average primary travel), plus unchanged visual viewport scale and ancestor scroll offsets so native pinch-zoom and scrolling are never hijacked. Third-party input schemes may remap or suppress these symbolic signals while actions remain strictly scoped to the `story` target.

The third-party input scheme slot `input:scheme@1` is now open: plugins can register `{ label?, resolve(target, signal) }` to supply custom story input interpretation schemes without replacing `builtin` automatically. Players manually choose and persist schemes in Settings → Story Keyboard. Selecting `builtin` uses the player's saved story keyboard bindings; selecting a third-party scheme resolves story signals via that scheme while preserving story key bindings so switching back or unloading the plugin immediately restores them (marking the saved choice as "Unmounted" and auto-restoring on reload). Schemes receive only frozen, stripped read-only signal snapshots (no touch coordinates), outputs are validated per target, exceptions or invalid returns safely fall back to `undefined`, system Escape and explicit Back button clicks are always preserved, editable controls, non-story screens, and the isolated trust page remain protected, and Guard blocks extensions from calling `select` or `restore`.

**Completed (Phase 3 scope)**:

- Host abstraction dual-platform skeleton, capability snapshots, implementation slot selection and fallback notifications, and host switching reactivity.
- Integration between `platform:resolve-asset-url` and Asset redirection/invalidation pipelines.
- Basic registration, navigation, and validation logic for `ui:screen@1`, `ui:navigator`, and `ui:skins`.
- Navigation shell, Home/Settings/Story screens, data pack default declarations, user choice persistence, and unmount fallbacks, verified across Web and native hosts.
- Skin engine, design variables, 9-slice sprites, control styling, first-run built-in default skin application, and reset fallbacks, verified across Edge, Windows WebView2, and Android.
- Android hardware back button routing and trust dialog interception integrated and verified on emulator; full test logs and remaining platform gaps are documented in [Current Status and Testing](/en/phases/status).
- Standalone settings (`core:settings`) integrate the "Storage & Cleanup" tab for configuring orphan GC thresholds and cooldowns, launching manual scans, and triggering secondary-confirmed purges; `hasTauri()` and Linux W3C WebDriver automation are integrated.

The host backend slot `host:backend@1` (`selectPolicy: never`) now supports strict local persistence and standalone Settings switching: under Settings → Host & Platform, players can choose "Follow Auto (Tier Match > Built-in)", explicitly lock `builtin`, or pick a loaded third-party backend. Choices persist across restarts; unloading a chosen third-party backend falls back to `builtin` without letting another tiered backend preempt it, marks the choice as "Unmounted", and auto-restores on reload. Switching affects only subsequent loads and translation write jobs without migrating existing units; data-pack scenario declarations are intentionally disallowed.

**Pending Device Checks**:

- Physical gamepads, human-finger touch on physical Android devices, stable-WebGL macOS Pixi reruns, and physical iOS verification.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Web and Tauri Architecture](/en/architecture/platform)
- [Asset Pipeline Architecture](/en/architecture/asset)
- [Kernel](/en/plugins/kernel)
- [Asset](/en/plugins/asset)
