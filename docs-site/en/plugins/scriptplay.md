---
title: ScriptPlay
description: "ScriptPlay large plugin scriptplay@1: script VM, chapter progression, flags, presentation dispatch, dialogue box, history, and autoplay."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/scriptplay) as the authoritative reference.
:::

# ScriptPlay

| Item | Details |
| :--- | :--- |
| Contract Version | `scriptplay@1` |
| Current Status | Completed (registered Phase 2 scope) |
| Source Directory | `src/core/scriptplay/` |
| Page Positioning | Script execution reference: how IR is advanced, commands are dispatched, and UI/autoplay components integrate |

ScriptPlay transforms scenario script IR into a playable, savable, rewindable, and auto-advancing experience. It decides strictly "what comes next" and "who executes it", delegating concrete visuals, audio, and text typography to their respective large plugins.

## Responsibilities

**Responsible for**:

- Script VM: Bootstrapping, step-by-step instruction execution, stopping, snapshotting, and restoration.
- Command and condition parsing: Dispatching by namespace, reading flags, and branching.
- Chapter progression: Sorting by insertion anchor points, cross-graph jumping, and seamless inter-chapter transitions.
- Presentation dispatch: Forwarding presentation commands to executors registered with `script:presentation@1` and awaiting step completion.
- Flag read/write arbitration: Namespace declaration enforcement and caller ownership validation on write.
- Built-in dialogue box, branching choices, history backlog panel, auto-play, and fast-forward policies.

**Not responsible for**:

- Does not render backdrops, character portraits, or visual effects (handled by Stage's presentation executors).
- Does not play BGM, sound effects, or voice lines (handled by Audio).
- Does not handle text typography, line wrapping, or font management; dialogue is drawn via `text:view`.
- Does not persist save data or maintain namespace ownership records across sessions (handled by Save).
- Does not determine how the shell renders menus, settings, or save slots; emits `platform:on-ui-request` instead.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `script:vm` | `trusted` | `start(graphId, seed?)`, `play()`, `stop()`, `snapshot()`, `restore(snapshot)`, `notices()`; providing a seed initializes a fresh run |
| `script:flow` | `trusted` | `chapters()` sorts by anchor points and flags whether `requires` conditions are satisfied; `hidden()` lists chapters temporarily hidden due to missing anchors; `play(chapterId)` auto-advances to subsequent chapters upon completion; `resume()` resumes from restored state |
| `state:flags` | `trusted` | Flag reading and writing; writes require units to have declared the target namespace in `flagNamespaces`; `core` / `sui` are reserved exclusively for the framework |

All three services are `trusted`: intercepting (`intercept`) them or providing (`provide`) them in an isolated scope requires permission escalation and security audits, matching mechanism slots.

### Mechanism Slots

| Name | Policy | Description |
| :--- | :---: | :--- |
| `script:resolve-command` | `trusted` | Receives a command and outputs a handler function; defaults to resolving `script:command-set@1` by namespace |
| `script:resolve-condition` | `trusted` | Receives a condition AST and outputs a boolean; defaults to reading `state:flags` |
| `script:resolve-presentation` | `trusted` | Receives presentation commands and outputs an executor `(args, { signal, fast })`; defaults to querying `script:presentation@1` by command name, recording degradation notices and advancing safely if missing |
| `script:resolve-flow` | `trusted` | Receives candidate out-edges and outputs the selected edge; result must belong to candidate set (otherwise emits a warning and falls back to default); default performs weighted sampling (default weight 1), else takes first edge |

`script:resolve-presentation` is the central seam for presentation: it is strictly responsible for "finding an executor", without guaranteeing its presence. If an executor is missing, script execution continues gracefully while logging degradation notices for caller inspection.

### Notifications

| Name | Payload | Trigger Timing |
| :--- | :--- | :--- |
| `script:on-command` | Command object | Command execution |
| `script:on-scene-enter` | Scene metadata | Entering a scene node |
| `script:on-choice` | Choice metadata | User makes a branching selection |
| `script:on-flow-end` | `{ status: 'ended', at }`, `{ status: 'halted', code, op, at }`, or `{ status: 'error', detail, at? }`, optional `chapter` containing active chapter ID | Playback initiated by `core:story` reaches completion, encounters unsupported commands, or errors; intentional user stops do not emit this |
| `script:on-advance` | `{ at, line: { speaker?, text, voice? } }` | Dialogue advances to next line |

Notifications broadcast facts only; return values cannot alter VM progression. Synchronous errors or asynchronous rejections thrown by individual listeners log warnings without interrupting other listeners or aborting internal framework workflows.

### Implementation Slots and Registries

| Name | Category | Policy | Cardinality / Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `script:command-set@1` | Implementation slot | `public` | `multi` / — | Dispatched by namespace; built-in entry `core` does not unload with extensions |
| `script:presentation@1` | Implementation slot | `public` | `multi` / — | Presentation executors `{ run(args, { signal, fast }) }`, where implementation name matches command name |
| `dialog:renderer@1` | Implementation slot | `public` | `single` / `builtin` | Dialogue box renderer; falls back to built-in entry on unmount |
| `choice:renderer@1` | Implementation slot | `public` | `single` / `builtin` | Choice branching UI renderer; falls back to built-in entry on unmount |
| `history:view@1` | Implementation slot | `public` | `single` / `builtin` | `{ render(container, { close }) → Teardown }`; shell provides modal layer container for rendering |
| `autoplay:policy@1` | Implementation slot | `public` | `single` / `builtin` | `{ get() → { mode, delayMs, fastUnread }, set(partialFields, reason?), subscribe(listener) }` |
| `script:graphs` | Registry | `public` | — | Scenario graphs, validated against IR v1 schema; node `id` must match entry ID |
| `script:chapters` | Registry | `public` | — | Chapter sequences; cyclic dependencies trigger `LOADER_REGISTRY_CYCLE` |

Stage registers executors for `core:bg`, `core:cast`, `core:effect`, `core:transition`, and `core:camera` with `script:presentation@1`; Audio registers `core:bgm` and `core:se`. Implementation names match command names, and the VM dispatches by full command names.

### Scenario UI Screen

ScriptPlay registers the built-in screen `core:story` with Platform's `ui:screen@1`. When opened via navigator, it accepts only `{ chapter: <chapterId> }` or `{ resume: true }`; other arguments trigger an error. The screen starts playback on mount and halts on unmount. Stage visuals and dialogue boxes continue rendering directly into `platform:host.surface()`, rather than re-rendering redundantly inside the navigation container.

The shell listens to `script:on-flow-end` to handle post-playback transitions; the notification itself does not dictate navigation jumps. For relationships between home screens, settings, and hardware back buttons, see [Platform](/en/plugins/platform).

## Key Semantics

### Playback and Stopping

```text
start(graphId, seed?) → Initializes VM and PRNG state
play()                → Steps through instructions from current node, pausing at wait points
stop()                → Interrupts active waits for user clicks, choices, or timers
snapshot()            → Captures current node, flag views, PRNG state, etc.
restore(snapshot)     → Validates snapshot holistically before replacing active state
```

- `stop()` simultaneously cancels chapter chaining; calling it between chapters prevents advancing to subsequent chapters.
- `stop()` returns `Promise<void>`; command execution contexts expose a read-only `signal`, and the second parameter of `say(line, signal?)` and `choose(request, signal?)` enables renderers to clean up UI elements.
- Older custom renderers that ignore this parameter do not prevent the VM from stopping, though UI cleanup remains the renderer's responsibility.
- Expired command contexts cannot write flags, select branching edges, or emit progression events post-stop; this does not constitute an arbitrary code sandbox against externally retained references.
- `restore` inspects the entire snapshot before modifying runtime state; corrupted positions, flags, or PRNG states will not partially overwrite valid progress.
- Restoring historical saves preserves flags belonging to absent units; subsequent writes to them must still await their owner's loading.

### Chapters and Resumption

- Chapter playback records identity into the optional `position.chapter` field, preserved across cross-graph jumps.
- `resume()` automatically chains to the next chapter upon chapter completion; missing recorded chapters produces explicit errors.
- Legacy saves lacking chapter identity resume only within the active graph, without heuristically deducing chapters from graph names.
- `chapters()` evaluates whether `requires` conditions are met; `hidden()` lists chapters omitted due to missing anchors, preventing "temporarily hidden" chapters from being misjudged as non-existent. Chapter entries are audited against IR condition depths and text budgets upfront; sorting groups pre-hooks, chapter nodes, and post-hook subtrees into contiguous sequences via explicit stack iteration, avoiding deep recursion and redundant scans.

### Flags

- Writes require units to have declared the target namespace in manifest `flagNamespaces`; `core` and `sui` are reserved for the framework.
- Unloading units marks their flags as orphaned without deleting player progress; Save records stable ID, version, data blob, byte size, first-written timestamp, and last-claimed timestamp.
- Flags belonging to missing units retain their values in saves; writes to them post-restoration remain blocked until their owner unit is reloaded.

### Presentation Dispatch

- The VM awaits completion of each presentation command sequentially; executor errors log degradation entries and continue execution.
- During fast-forward, `ctx.fast` evaluates to true; Stage executors immediately complete transitions and camera motions with `ms: 0`.
- `script:resolve-presentation` can be intercepted by mods to replace or wrap presentation commands, subject to standard `trusted` escalation and audit policies.

### Read Markers, Fast-Forward, and Autoplay

- Dialogue keys are formatted as `<graphId>#<nodeId>#<instructionIndex>`; advancing marks them read via Save's `progress:stats.markRead`. When Save is absent, all dialogue is treated as unread.
- Fast-forward skips read text only: when `fastUnread` is false, encountering unread dialogue halts fast-forward with reason `unread`, switching mode to `off`; encountering branching choices halts with reason `choice`, while auto mode persists.
- The second argument (`reason`) of `set` defaults to `user`; the VM passes `unread` or `choice` when halting automatically.
- Auto mode waits for `delayMs` after text rendering completes and voice playback concludes (or immediately if unvoiced) before advancing; user clicks advance immediately as usual. Fast-forward skips voice playback entirely, advancing as soon as text is drawn.
- When audio is locked, unplayed voice lines are discarded by Audio; dialogue proceeds as unvoiced without waiting for voice-end events.
- When fast-forward stops due to unread text, a "★ New Unread Dialogue" indicator appears next to the speaker name, with a banner above the dialogue box stating "Encountered unread dialogue · Fast-forward halted", disappearing on the next advance.

### Dialogue Box, History Log, and Toolbar

- Built-in dialogue boxes and branching choices render into `platform:host.surface()`; text layout uses `text:view`, and menu requests dispatch via `platform:on-ui-request`.
- Voiced dialogue lines trigger `audio:channel.playVoice`, stopping on progression, manual stops, or save loading; if Audio is missing, the interface displays "Audio currently unavailable".
- `history:view@1` renders inside a modal container provided by the shell; the built-in backlog panel opens pinned to the latest dialogue line, formatting narrations with quotation styling and omitting speaker labels. Voiced entries can be replayed (clicking again interrupts), and scrolling upward reveals a "Jump to Latest" button; changing languages re-renders in the active locale, and closing the panel halts active voice replays.
- In-memory history retains the latest 500 lines across chapters within the current play session; cleared when starting a new game (`start` with seed) or loading saves.
- Backlog entries and contained text segments are deep-frozen copies; listener errors cannot disrupt scenario progression.
- The control toolbar features eight buttons: AUTO, SKIP, LOG, Quick Save, Quick Load, Save/Load, Hide UI, and Settings. Quick Save/Load and `F5`/`F9` emit `quick-save`/`quick-load` through `platform:on-ui-request`, and the shell invokes Save's private controls. AUTO/SKIP update `autoplay:policy@1` modes and highlight active states; LOG and Settings request shell modal overlays via `platform:on-ui-request` with `history` / `settings`. Keyboard shortcuts A / S / L map to Auto, Skip, and History; Esc halts auto or skip first, requesting shell menus only if neither is active. If auto policies are absent, AUTO/SKIP buttons are disabled.
- Includes keyboard support, 150ms debounce against accidental double-clicks, hide-to-resume controls, disabled choice prompts, multilingual re-rendering, and teardown cleanup.

## Current Implementation Scope

**Completed**:

- VM, flags, chapter progression, built-in instruction sets, and four mechanism slots; contract test suites passing in Node and Chromium/Edge.
- Built-in implementations for dialogue box, branching choices, history backlog, autoplay, fast-forward, and toolbar interactions.
- Windows WebView2 verified against 30 contract test suites covering stopping, renderers, chapters, and Save; full branching save/load and chapter transitions verified in browser targets.
- A secondary card-styled dialogue renderer fixture registered as a standard plugin, consuming viewport and text services via Cordis without modifying the VM; verified across Edge and Windows WebView2.

**Incomplete / Limitations**:

- Phase 2 complete; two real branching scenarios, auto-advance, and presentation dispatches verified alongside native export tests.
- Stale command context invalidation operates at the procedural workflow tier and does not represent a hardware sandbox against arbitrary code execution.
- Backlog history is capped at 500 in-memory lines and does not persist across application restarts.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Script IR](/en/concepts/ir)
- [Script IR v1 Schema](/en/reference/ir-schema)
- [Stage](/en/plugins/stage)
- [Audio](/en/plugins/audio)
- [Save](/en/plugins/save)
