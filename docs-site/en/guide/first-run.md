---
title: "First Run"
description: "What to expect after launch: home view and chapters, standalone settings, default skin, back navigation, trust adjudication, and offline translation task board."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/first-run) as the authoritative reference.
:::

# First Run

This page walks through what you see upon opening the application for the first time, what happens behind the scenes at each step, and which outcomes require your personal adjudication. All UI elements described here reflect committed code in the built-in shell and trust page; unimplemented entrypoints are explicitly labeled as grayed out or "Not yet available".

## Before Launch

First, start the development server as described in [Installation, Running & Building](/en/guide/install):

```bash
cd weftale
pnpm run dev
```

Then open `http://localhost:5173/` in your browser. `http://localhost:5174/` is the trust page origin and does not need to be opened directly; it is embedded by the shell via iframe and displayed only when adjudication or trust management is required.

## Startup Sequence

Launching is far more than simply "loading a webpage". The shell systematically verifies artifacts, loads root plugins, and finally loads built-in packages:

| Stage | UI Title | Actual Action |
| :--- | :--- | :--- |
| Artifact Verification | Verifying artifacts | Reads `rpm.json`, validates build channel, manifest hash, and Kernel entry hash |
| Root Plugin Loading | Loading root plugins | Performs host handshake, reads official signature list, loads RPM root plugins sequentially |
| Readiness | Framework Ready | Built-in data packs and skin asset packs load; displays home view and applies saved UI settings |
| Refusal | Startup Refused | Any startup step fails; stops startup, cleans up scopes created by this run, and displays the reason code |

If startup fails, the main area displays "Startup Refused" and a reason code. Root-plugin scopes, trust channels, and shell bindings created during that run are unwound through the cleanup stack, leaving no partially initialized runtime scopes. For the complete reason code registry, see [Loader Pipeline & Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard).

::: warning Startup Refusal Cannot Be Bypassed by Refreshing
Startup refusal indicates mismatched artifacts, channels, or manifests. Verify that frontend and host channels align and that `dist/` contains fresh artifacts before restarting; refreshing repeatedly will not bypass security verification.
:::

## A Tour of the Shell

Once "Framework Ready" is achieved, the interface is organized into a top bar, left info panel, main area, and bottom docked bar. The initial run automatically applies the "Core Built-in Default Skin"; subsequent launches follow your saved preferences.

### Top Navigation Bar

| Capsule Button | Current Behavior |
| :--- | :--- |
| Logs | Opens "Runtime Logs (Last 300 entries)", displaying loading results, rejection reasons, and telemetry |
| Offline Import | Opens "Offline Import Extension Units" dialog to select directories or ZIP archives |
| Offline Translation | Opens the "Offline Translation Task Board" |
| Trust Management | Requests trust page to open the revocation interface, listing stored publisher keys |
| Routes / Online Hub / Gacha / Store | Active when `Online` is loaded (route config, live-ops/mail/social, gacha, host-isolated payments); grayed out ("Not yet available") otherwise |
| `Aa 100%` | Toggles display scaling between 90%, 100%, 110%, and 125% |
| Light / Dark | Toggles color theme; trust page synchronizes with the same theme enum |

Telemetry records in the logs represent observation trails and do not imply that an invocation was blocked. Do not confuse observed entries with rejected entries.

In portrait mode, top bar buttons wrap automatically. When navigating to standalone settings, the top and bottom bars remain visible; during small-screen script playback, both hide to maximize the playback stage.

### Left Info Panel

The left panel displays the runtime environment, build channel, build identifier, loaded extension unit count, official signature list status, and trust storage location. On narrow viewports, this collapses into a compact capsule: "Runtime: … · Loaded … units", expandable upon clicking.

### Main Area

The home view main area consists of:

1. **Phase Card**: Displays current bootstrap or package loading status;
2. **Chapter Catalog**: Lists only currently registered chapters with their source data pack; playable chapters are marked "Unlocked" with an "Enter Chapter" button; locked chapters display "Locked" without speculative unlock hints;
3. **Quick Entries**: "Save/Load" opens 20 manual slots, 10 read-only auto slots, and 6 quick slots; "Settings" navigates to standalone settings;
4. **Tasks & Loaded Units List**: Displays loading states, rejection reason codes, or unit names, IDs, versions, tiers, and an "Uninstall" button.

When no chapters are registered, the home view clearly states that no script chapters exist and provides shortcuts for offline import and trust status. The built-in home view does not pre-populate formation or battle entries; content enters gameplay through the corresponding interfaces.

The bottom bar permanently shows "Trust Storage: Isolated Origin · Security confirmations performed exclusively within isolated trust page" along with the current build channel and identifier.

The chapter catalog belongs to the customizable home page implementation, whereas runtime telemetry, phase cards, tasks, and unit lists belong to the framework shell control plane. Switching home page implementations will never remove these control entrypoints. Navigating to standalone settings temporarily hides the left info panel, phase cards, tasks, and docked bar, restoring them when returning home.

## Built-in Sample "A Belated Letter"

The built-in sample is an original data pack bundled directly with build artifacts, requiring no external assets:

| Property | Value |
| :--- | :--- |
| Package ID | `framework.sample` |
| Name | A Belated Letter |
| Version | 1.0.0 |
| Tier | Data Pack (`datapack`) |
| Flag Namespace | `sample` |
| Chapters | "A Belated Letter: Crossroads", "A Belated Letter: Chimes" |

### What You Can Experience

1. In the "A Belated Letter: Crossroads" chapter card, click "Enter Chapter" to begin playback;
2. Read two narration blocks and the courier's lines, followed by a three-way branch choice;
3. Choosing "Walk along the river, listening to the water" or "Cut through the alley, watching the streetlamps" writes to the `sample:route` flag;
4. "Unlock the locked shortcut" requires the `sample:key` flag; if unsatisfied, it displays "Requires belfry key" and is disabled;
5. Completing "Crossroads" unlocks "Chimes" as the sequential chapter; reaching the conclusion displays "Chapter playback ended".

This sample exercises Script IR dialogue, branching choices, flags, conditional edges, and chapter progression; **it contains no stage images, audio, or custom font assets**. The bundled `framework.skins` package supplies UI skinning textures, which do not substitute for stage, audio, or story asset override testing. The sample manifest and file table can be inspected in `builtin/framework.sample/pack.json`.

### Basic Playback Controls

| Action | Result |
| :--- | :--- |
| Click dialogue box or empty stage | Advances dialogue by one line |
| Click choice button | Enters corresponding branch |
| "Menu" | Returns home, opens save/load, opens playback settings, or resumes |
| "Save/Load" | Opens 20 manual slots, read-only auto slots (`auto-01`–`auto-10`), and quick slots (`quick-01`–`quick-06`); `F5`/`F9` and toolbar "Quick Save"/"Quick Load" also operate in-story |
| "Settings" | Opens audio and typography drawer |
| First browser audio playback | Displays "Click to unlock audio" capsule; unlocks on any interaction |

In the Display settings group, clicking "Restore Group Defaults" prompts for confirmation, then resets to the light theme, 100% scale, default UI implementation, clears skin preference history, and reapplies the built-in default skin; if the default skin is missing, built-in styles are used. This action does not erase save files or loaded extension units.

### Back Navigation and Dismissal

Home, standalone settings, and script playback share a unified navigation stack. The top-left "Back" button in settings pops the top route; script playback is exited via "Return Home" in the playback menu, stopping playback upon exit.

The Esc key and Android physical back button are dispatched based on active modal context: standard modal layers close first; if dialogue is hidden, it reappears; if auto/fast-forward is active, it disengages; otherwise, the playback menu opens. In standalone settings, it pops one level; at the root of the home view, back events are absorbed without closing the application.

While the isolated trust page is active, Android physical back button events are forwarded into the iframe with identical semantics to Esc: rejecting the pending adjudication or closing trust management, never granting approval. Underlying playback, menus, and the navigation stack ignore back events while the trust page is open.

## Why the Trust Page is an Isolated Origin

The trust page is not a simple popup dialog within the shell; it is a document served from a separate origin:

| Runtime Model | Trust Page Origin | Trust Storage |
| :--- | :--- | :--- |
| Web Dev | `http://localhost:5174` | IndexedDB in trust page's isolated origin |
| Tauri Desktop / Mobile | Custom isolated protocol origin | Application data file held exclusively by Rust |

The shell embeds the trust page via `iframe` and communicates over a dedicated `MessageChannel`. The trust page header prominently displays "🛡 Isolated Security Origin: …" and "Shell and extension code cannot read this document; trust records can only be written via user clicks within this page". The shell may request adjudications, read trust snapshots, update official signature lists, and open the revocation view, but can never write personal trust records on behalf of the user.

Once connected, non-interactive requests (signature lists, snapshots, theme syncing) have a strict 10s timeout, after which late responses are rejected and discarded; user-facing adjudication and management actions have no automatic timeout, awaiting explicit user interaction or dismissal.

This is why the development server runs two separate ports: if the trust page and shell shared the same origin, extension JavaScript running in the shell could access trust DOM and storage, completely undermining the security boundary.

## Loading External Packages

### Web Runtime

1. Click "Offline Import" in the top bar;
2. In "Offline Import Extension Units", choose "Select Directory…" or "Select ZIP File…";
3. Directory selection uses standard browser folder upload APIs; ZIP input accepts only `.zip` archives;
4. The shell hands the source to Kernel, which parses manifests, verifies cryptographic signatures, and performs admission checks per unit;
5. Successfully admitted units enter the loaded units list; rejected units retain their reason codes in the task slot.

When OPFS is available, the web client can list previously saved packages in site-private storage; package export additionally requires Web Locks and the file handle’s `createWritable` method. Without OPFS, saved-artifact listing and writing are unavailable; if either of the latter two capabilities is missing, loading saved packages or external folders/ZIPs remains functional, but the UI clearly indicates that exporting artifacts is unsupported on the current host.

### Tauri Runtime

The Tauri host supports two sources:

- Native file picker: select a directory or ZIP file identically to the web client;
- Application data directory `packs/`: opening the import dialog lists already stored packages, ready for instant loading.

The import dialog relies on pickers and saved packages; the offline translation board additionally supports drag-and-dropping directories or ZIP files directly into the window.

### Interpreting Loading Outcomes

- Each extension unit is evaluated independently; success of one unit in a multi-unit package does not cascade to others;
- Code units permit exactly one bundled single-file ESM entrypoint; multi-file entrypoints or missing files are rejected as invalid manifests;
- When a loaded unit displays "Unsigned, name unverified", it signifies that no cryptographic signature exists, and its displayed name cannot be relied upon as identity;
- Clicking "Uninstall" revokes the unit's scope; flags written by it are marked as orphans, but existing user progression is never deleted.

For a quick overview of extension tiers see [Packs, Skins & Extensions](/en/concepts/packs-and-extensions), or consult [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation) for exact manifest layouts.

## Adjudicating Unsigned Units

Unsigned data units and unsigned code units in the debug channel can enter user adjudication; release rejects unsigned code outright. When confirmation is required, the isolated trust page displays the adjudication dialog. Dialog titles, action buttons, and validation rules vary by trigger condition:

| Trigger Reason | Dialog Title | Confirmation Button | Additional Rules |
| :--- | :--- | :--- | :--- |
| Publisher outside official manifest (TOFU) | First-time load of third-party extension (TOFU) | Trust public key and load | Records public key; subsequent loads from same publisher key bypass prompt |
| Unsigned unit first load | Unsigned unit initial load approval | Approve and record archive hash | Records archive hash; any content change requires re-approval |
| Unsigned unit content modified | Unsigned unit content changed, re-approval required | Approve and record archive hash | Itemizes changed entries; requires manual review |
| Conflicting keys for same publisher | Publisher key conflict (Same name, different key) | Trust new key (Overwrites previous record with audit trail) | Overwriting existing record requires secondary confirmation |
| Sensitive capability or mechanic write edge | Extension requests permissions requiring consent | Consent and load | Displays requested capability cards and `trusted` target |

Universal rules across all dialogs:

- Default focus is placed on "Reject"; pressing Esc is equivalent to clicking Reject;
- Confirmation buttons enforce a countdown lock (typically 1.5–2 seconds) before becoming clickable;
- If the trust page visible viewport is insufficient (<300px width or <200px height), page hidden, or built-in fonts unready, all write operations lock;
- Rejection leaves no half-loaded units behind; upon approval, the loader re-reads trust snapshots and re-evaluates admission;
- Clearing trust records only affects future loads and does not force-unload active units.

::: danger Approving an Unsigned Unit Does Not Guarantee Security
Trust page records indicate that "you inspected this archive and authorized execution"; it is not a code security audit. Plugins and Mods execute in the same JavaScript realm as the framework without sandboxing; only load units whose code you fully trust.
:::

## Standalone Settings & Playback Settings

Clicking "Settings" on the home view opens standalone settings without requiring active script playback. It comprises eight sections:

| Group | Current Content |
| :--- | :--- |
| Audio Channels | Five volume sliders |
| Text & Reading | Character display rate (CPS), auto-wait delay, skip policies, language selection |
| Display & Skins | Light/Dark theme, UI scaling, skin and UI implementation selectors |
| Story Keyboard | Default bindings plus `input:scheme@1` third-party scheme selector |
| Storage & Cleanup | Orphan GC, auto-save toggle, cloud sync, and `SaveBundle` import/export |
| Host & Platform | `host:backend@1` backend selector (persisted as local shell preference) |
| Download Routes | Unlocked when `Online` is loaded; grayed out ("Not yet available") otherwise |
| Account | Unlocked when `Online` is loaded; grayed out ("Not yet available") otherwise |

Audio, typography, and display groups each offer "Restore Group Defaults", requiring confirmation before applying. Language selection tracks system settings or loaded language tables; it governs script and extension text without translating the shell's native interface.

The "Settings" button in the playback toolbar or menu opens the "Audio & Typography Settings" drawer. The drawer shares the following values with standalone settings; opening it does not pause dialogue or BGM, and slider adjustments take effect immediately without confirmation:

| Group | Adjustable Item | Range & Default |
| :--- | :--- | :--- |
| Audio Channel Volume | Master, BGM, SE (Sound Effects), Voice, Ambient | 0–100%, all default to 100% |
| Text Speed & Auto/Skip Policy | Character Rate (CPS) | 0–120 chars/sec, default 40; 0 means "Instant" |
| Same as above | Auto-play Wait Delay | 0.5–5.0 seconds, default 1.5s |
| Same as above | Fast-Forward Skips Unread Text | Default off; when off, playback pauses at unread lines |

Settings persist in shell local storage; they are reloaded and validated on next launch, falling back to defaults if invalid. When audio services are initializing, volume sliders are disabled with "Audio temporarily unavailable".

### Skins and UI Implementations

Under "Display & Skins", choose between "Core Built-in Default Skin", other registered skins, or "Built-in Styles (No Skin)". First run defaults to the built-in skin; explicitly selecting "No Skin" preserves that choice across refreshes. If a skin's provider unit is uninstalled, the display falls back to built-in styles while retaining the preference, restoring automatically if reloaded. Inability to read a skin does not halt startup, logging details to top bar "Logs".

Clicking "Display & Skins → Restore Group Defaults" resets theme to light, scaling to 100%, and UI implementation to "Follow Default", clears the skin preference, and reapplies the built-in default skin. It falls back to built-in styles if that skin is unavailable.

"UI Implementation" appears only when an interface has multiple candidates or a previously selected implementation was uninstalled. User selection takes precedence, followed by data pack specification, then built-in implementations; if a selected implementation is uninstalled, it falls back to default until reinstalled. Skins customize appearance; UI implementations determine which registered component renders the view. Slot contracts are detailed in [Plugin Model & Naming (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/plugin-model).

## Offline Translation Task Board

The top bar's "Offline Translation" button opens the "Offline Translation Task Board". It converts external input assets into framework-compatible data and asset packs, but **does not automatically load the resulting artifacts**.

### Standard Pipeline

1. Drag an input directory or ZIP archive into the task board, or click "Select Directory…" / "Select ZIP File…";
2. The board performs format detection, presenting detected formats, confidence scores, and matched rule sources;
3. Select desired conversion rules; if confidence is below 100% due to missing auxiliary files, an explicit "Initiate Anyway" confirmation is required;
4. The conversion job advances across four stages: format detection & verification, script parsing & IR conversion (isolated Worker), asset byte copying & VPath mapping, manifest packaging & artifact export;
5. Upon completion, exported data and asset packs are listed; clicking "Load" on each unit enters standard admission and trust verification.

### Budgets and Storage Quotas

| Parameter | Default | Configurable Range |
| :--- | :--- | :--- |
| Wall-Clock Execution Time | 30 minutes | 30–240 minutes |
| Total Input Data | 1 GiB | 1–8 GiB |
| Total Output Artifacts | 1 GiB | 1–8 GiB |

On the web, artifacts are written to site-private storage (OPFS) only when OPFS, Web Locks, and the file handle’s `createWritable` method are all available; on Tauri, they are saved to `packs/` in the application data directory. Web completion markers do not exceed 4 KiB, with completed artifact lists capped at 10,000 entries; Tauri staging holds up to 16 packages (4 GiB aggregate), garbage-collected after 1 hour of idle time. If an export fails, you can retry writing without re-running earlier steps; previously written packages are preserved. If resource budgets are exceeded, isolated execution environments are terminated and uncommitted staging data is purged.

If no matching rule data pack is loaded, the task board alerts: "No translation rule recognizes this input." In that case, load the required rule pack first or provide alternate input. For details on translation rules and artifact boundaries, see [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation).

## Capabilities Not Currently Provided

Story input, `input:scheme@1`, `host:backend@1`, tiered camera shake, rotating auto/quick save slots (`auto-01`–`auto-10`, `quick-01`–`quick-06`), all four `Online` batches (routes, account, online hub, gacha, events, social, payment), and the `Author` studio (authoring/localization/operations) are all integrated; only `caps:net-fetch` stays unavailable to isolated third-party units (network I/O runs through `online@1`). Battle supports optional reward tables, idempotent claims, and settlement progression, without mid-battle cross-process resumption; Explore provides maps, hotspots, in-session items, and story navigation, without map persistence or process restore; Growth implements levels, enhancements, and base stat handoffs to Battle via explicit links, with awakening, equipment, and skill enhancement, plus missing-definition protection across restarts; Collection includes galleries, static quests (with optional static reward payout on claim), and store purchases (item exchanges require separate registration, and live event schedules live in Online); Extra implements a controlled lifecycle without constituting full gameplay content. Remaining open items primarily concern hardware checks (physical gamepad, mobile touchscreen feel, iOS device, and stable-WebGL Mac verification). For up-to-date progress coverage, consult [Current Status & Tests](/en/project/status).

## Next Steps

- Authoring your own packages: [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) · [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation)
- Understanding trust dialogs: [Trust Prompts & Safety Basics](/en/concepts/safety-and-trust) · [Signing & TOFU (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/security/signing-and-tofu)
- Troubleshooting startup or loading errors: [Troubleshooting](/en/guide/troubleshooting) → [FAQ](/en/guide/faq)
- Deep Guard reason codes & admission rules: [Loader Pipeline & Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard)
