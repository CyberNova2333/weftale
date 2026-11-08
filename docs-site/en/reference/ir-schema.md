---
title: Script IR v1 Schema
description: Top-level fields, nodes and instructions, edges and conditions, text representations, VPath constraints, and validation budgets for script graphs.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/reference/ir-schema) as the authoritative reference.
:::

# Script IR v1 Reference

An IR document represents a **script graph**: a UTF-8 JSON file describing node topology and the linear instruction stream within each node. Script graphs are written to `script:graphs` as data pack registry entries and validated against the rules listed on this page during load time.

The authoritative source for fields and constraints is `src/shared/ir.ts`; the publicly distributed `schema/ir-1.schema.json` is serialized from it. If any discrepancy arises between documentation and code, code takes precedence, and please report it via our [Feedback Channels](/en/project/feedback).

## Top-Level Object

| Field | Type | Required | Constraints & Semantics |
| :--- | :--- | :---: | :--- |
| `ir` | string | Yes | Exact IR version used by the document, written as `major.minor`, e.g., `"1.0"`, `"1.1"`; semver ranges are forbidden |
| `id` | string | Yes | Namespaced ID of the script graph, formatted as `<ns>:<local-name>`; must match the registry entry ID |
| `entry` | string | Yes | Entry node ID; must exist in `nodes` |
| `nodes` | object | Yes | Map of Node ID → `{ "body": instruction[] }` |
| `edges` | array | Yes | Array of edge objects; may be empty |

No extra top-level fields are permitted. Minor versions of `ir` only introduce optional fields and new instructions; breaking compatibility is reserved exclusively for major versions. Graphs utilizing `core:cast.params` must declare `"1.1"`, while `"1.0"` graphs remain fully valid.

## Nodes & Instructions

Nodes hold instruction streams exclusively; graph topology is declared strictly within `edges`:

```json
{
  "start": {
    "body": [
      { "op": "core:say", "args": { "text": "The rain has stopped." } },
      { "op": "core:end" }
    ]
  }
}
```

Each node must include a `body` array, which can be empty. Node bodies execute sequentially; once execution completes, outgoing edges are evaluated. The node field name is `body`; `run` in the schema represents a text segment definition, not a node property.

Fields of an instruction object:

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `op` | string | Yes | Written as `<ns>:<name>`, e.g., `core:say`; local name must match `[a-z][a-z0-9-]{0,63}`; namespace must be provided by a currently loaded unit |
| `args` | object | No | Arguments payload; concrete shapes for built-in instructions are tabulated below |
| `label` | string | No | Intranode jump target for `core:jump` / `core:jump-if`; must be unique within the same node |
| `optional` | `true` | No | If no provider exists, skips instruction with an audit notice; if omitted, execution halts with `SCRIPT_UNKNOWN_COMMAND` |

Node IDs, edge IDs, and labels must be 1–128 characters long, containing no whitespace or `#`. Transitions across nodes must traverse edges; intranode jumps can only target labels within the current node and cannot jump across nodes.

### Built-in Instruction Parameters

| Instruction | Arguments | Key Points |
| :--- | :--- | :--- |
| `core:say` | `{ speaker?: text or null, text: text, voice?: VPath }` | `speaker` empty or `null` denotes narrator; `voice` points to an audio resource |
| `core:choice` | `{ prompt?: text, options: [{ text, edge }] }` | 1 to 64 items; `edge` specifies an edge ID or `"continue"` |
| `core:set` | `{ ops: flag_op[] }` | 1 to 1,024 items |
| `core:jump` | `{ to: label }` | Jumps to a label within the current node |
| `core:jump-if` | `{ when: condition, to: label }` | Jumps only when condition evaluates to true |
| `core:wait` | `{ ms: non-negative integer }` | Duration in milliseconds |
| `core:end` | `{}` | Terminates current playback |
| `core:bg` | `{ asset: VPath or null, transition?: string, ms? }` | `null` clears background |
| `core:cast` | `{ id, action, asset?, position?, layer?, params?, transition?, ms? }` | `action` takes `show` / `hide` / `change` / `move`; `params` max 4 KiB serialized |
| `core:bgm` | `{ action: play / stop, asset?, loop?, volume?, fadeMs? }` | `play` requires `asset`; `volume` ranges 0–1 |
| `core:se` | `{ asset: VPath, volume? }` | Sound effect asset |
| `core:effect` | `{ name: namespaced_name, target?: "screen" or cast_id, params? }` | Visual effect interpreted by implementation positions |
| `core:transition` | `{ name: namespaced_name, ms? }` | Full-screen transition effect |
| `core:camera` | `{ action: shake / zoom / pan / reset, params?, ms? }` | Camera movement |

`core:cast` with `show` requires `asset`; `change` requires at least one of `asset` or `params` at the schema level; `hide` / `move` do not accept `params`. If a cast `id` is not currently staged, receiving `change` is handled as `show`, in which case `asset` is mandatory.

`core:bg`, `core:cast`, `core:bgm`, `core:se`, `core:effect`, `core:transition`, and `core:camera` are staging instructions: before their corresponding executors mount, they are handled as "recognized, executor pending", advancing normally while emitting a graceful degradation notice.

## Edges & Flow Control

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `id` | string | No | Edge ID; must be unique within graph, forbidden to equal `continue`; mandatory when referenced by a choice option |
| `from` | string | Yes | Originating node ID, must exist |
| `to` | string | Yes | Destination node ID within current graph, or cross-graph target `<graph_id>#<node_id>` |
| `when` | condition | No | Edge unavailable when condition evaluates to false |
| `weight` | number | No | Positive number; participates in weighted random selection |
| `once` | boolean | No | Evaluated only once; traversed edges excluded from future evaluation; recorded under reserved namespace `core` |
| `unmet` | `hide` / `disable` | No | Display behavior when condition of edge referenced by choice option is unmet; defaults to `hide` |
| `unmetText` | text | No | Disabled prompt hint when `disable`; defaults to "Condition unmet" |

When node body execution finishes without exiting through a choice, candidate edges are collected in the order they appear in the array: `from` matches current node, `when` evaluates to true, and `once` edge has not been traversed. If any candidate edge specifies `weight`, a weighted random selection is performed (candidates without weight default to 1); otherwise, the first matching edge is selected. If no candidates exist, the current graph concludes and control returns to the chapter workflow. RNG state used for selection is persisted in save states, guaranteeing deterministic replay on load.

`script:resolve-flow` can override default edge selection, but the returned edge must belong to the filtered candidate set for the current evaluation; returning an edge outside the candidate set logs a warning and falls back to default selection.

Choice options do not carry topology: each option in `core:choice` references an edge ID or `"continue"` to proceed with subsequent instructions in the current node. `continue` is a reserved keyword and cannot be used as an edge ID.

## Conditions & Flags

Conditions read `state:flags` declaratively and do not embed procedural evaluation logic:

| Form | Fields | Description |
| :--- | :--- | :--- |
| Comparison | `{ "flag": namespaced_name, "op": ..., "value"?: ... }` | `op` takes `eq` / `ne` / `lt` / `le` / `gt` / `ge` / `set` / `unset` |
| All true | `{ "all": condition[] }` | At least 1 item |
| Any true | `{ "any": condition[] }` | At least 1 item |
| Invert | `{ "not": condition }` | Single-level boolean inversion |

`eq` / `ne` require `value`; `lt` / `le` / `gt` / `ge` require numeric `value`; `set` / `unset` must not provide `value`. Condition nesting depth must not exceed 16 levels.

Flag operations take `{ flag, op, value? }`, where `op` is `set` / `add` / `toggle` / `unset`. `set` requires a value, `add` requires a number, and `toggle` / `unset` must not provide a value. Flag values are restricted to booleans, finite numbers, and strings; flag names must be namespaced, and the namespace must be pre-declared under `flagNamespaces` in a loaded unit's manifest before writing.

## Three Text Representations

| Form | Example | Usage |
| :--- | :--- | :--- |
| String | `"text": "The rain has stopped."` | Inline narrative; no markup parsing, newlines written as `\n` |
| Segment Array | `[{ "text": "Old Clocktower", "bold": true, "color": "accent" }]` | Bold formatting and semantic coloring; `bold` only accepts `true`, `color` takes `accent` / `success` / `warning` / `danger` / `neutral` |
| Key Reference | `{ "key": "example:arrival.open" }` | References asset pack `lang` table, used for localization without altering script graphs |

If a key reference cannot be resolved, `<ns>:<key>` is displayed verbatim, a degradation notice is logged, and script playback advances normally. Dialogue lines, speakers, choice options, and prompt hints all share this unified text representation model.

## Namespaces & VPaths

| Object | Syntax & Rules |
| :--- | :--- |
| Namespace Name | `[a-z0-9][a-z0-9_.-]{0,63}`, lowercase alphanumeric start, containing lowercase letters, digits, `_`, `.`, `-` |
| Cross-Document ID | `<ns>:<local-name>`; local name 1–256 characters, no whitespace or `#` |
| Node / Edge / Label ID | 1–128 characters, no whitespace or `#` |
| Reserved Namespaces | `core` and `sui` are reserved by the framework; extension units cannot register entries under them |
| VPath | `assets/<ns>/<type>/<path>`; first two segments match `[a-z0-9][a-z0-9_.-]{0,63}`, trailing segment 1–512 characters without whitespace; see `schema/ir-1.schema.json` for full regex pattern |

`assets/sui/` is a reserved namespace for security-critical UI; any extension unit containing files under this prefix will be rejected at load time. Asset packs override presentation assets via VPath; registered UI skins can adjust validated widget layout and appearance attributes, but cannot alter interaction event behaviors. Skinning does not belong to script IR instructions; see [Platform](/en/plugins/platform#skinning) for exact boundaries. Map presentation belongs to asset packs, while map logic belongs to data packs.

## Validation Budgets

When loading data packs, validation inspects budgets first, followed by JSON schema, and finally cross-field references:

| Metric | Upper Limit |
| :--- | :--- |
| Nodes per Graph | 10,000 |
| Instructions per Node | 10,000 |
| Total Instructions per Graph | 1,000,000 |
| Edges per Graph | 50,000 |
| Single Text Payload | 16 KiB (UTF-8 bytes) |
| Condition Nesting Depth | 16 levels |
| `core:choice` Options | 64 |
| `core:set` Operations | 1,024 |
| `core:cast.params` Serialized Size | 4 KiB |

Exceeding budgets results in rejection with `GUARD_BUDGET_EXCEEDED`; schema or reference violations reject with `LOADER_MANIFEST_INVALID`. Cross-field validation checks include: `entry` node must exist; edge `from` must exist; local `to` must exist; edge IDs must be unique; choice option edges must exist and originate from current node; intranode labels must be unique, and jump targets must exist.

## Minimal Readable Example

```json
{
  "ir": "1.0",
  "id": "example:arrival",
  "entry": "start",
  "nodes": {
    "start": {
      "body": [
        { "op": "core:say", "args": { "speaker": "Messenger", "text": "Which path do you wish to take?" } },
        { "op": "core:choice", "args": {
          "options": [
            { "text": "Follow along the riverbank", "edge": "river" },
            { "text": "Unlock the secret shortcut", "edge": "shortcut" }
          ]
        } }
      ]
    },
    "river": { "body": [ { "op": "core:end" } ] },
    "shortcut": { "body": [ { "op": "core:end" } ] }
  },
  "edges": [
    { "id": "river", "from": "start", "to": "river" },
    { "id": "shortcut", "from": "start", "to": "shortcut",
      "when": { "flag": "example:key", "op": "set" },
      "unmet": "disable", "unmetText": "Clocktower key required" }
  ]
}
```

This example can be placed directly as the `value` of data pack entry `data/script/graphs/example/arrival.json`, with entry ID `example:arrival` matching the graph's internal `id`.

## Unknown Instructions & Version Evolution

| Scenario | Behavior |
| :--- | :--- |
| Instruction namespace has no provider, and `optional` is not set | Script halts and emits `SCRIPT_UNKNOWN_COMMAND` |
| Instruction namespace has no provider, but `"optional": true` is set | Skips instruction with an audit notice and continues execution |
| Staging instruction recognized, but executor not yet mounted | Advances normally with a graceful degradation record |
| Data pack declares unsupported IR compatibility range | Load rejected with `GUARD_IR_UNSUPPORTED` |
| Editor encounters higher major IR version | Emits an explicit error without silent degradation |

IR evolution follows two distinct tracks: `ir` within the graph specifies the exact document version, while `ir` in the manifest specifies a semver compatibility range (e.g., `^1`). Minor versions only introduce optional fields and new instructions; adding required fields, changing existing semantics, or removing fields constitutes a major version bump. The loader validates strictly against currently supported specifications, never guessing future field semantics.

Related pages: [Script IR Concepts](/en/concepts/ir), [Package Manifest & Layout](/en/reference/manifest), [Error Reason Codes](/en/reference/error-codes), [Loading Pipeline & Guard](/en/architecture/loader-guard), [ScriptPlay](/en/plugins/scriptplay).
