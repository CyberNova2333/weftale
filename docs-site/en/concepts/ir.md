---
title: Script IR
description: Two-layer hybrid IR model, IR1–IR5 architectural principles, v1 node and edge topology, instructions, conditions, flags, text spans, built-in instruction sets, and extension points.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/ir) as the authoritative reference.
:::

# Script IR

The internal Script IR adopts a **hybrid model: node graph + intra-node instruction stream**. The node graph governs the topology of scenes, chapters, and branching routes; the instruction stream governs linear execution within a single node. Each layer handles its distinct responsibility, never leaking implementation details into the other.

Related pages: [ScriptPlay Large Plugin](/en/plugins/scriptplay), [Script IR v1 Schema](/en/reference/ir-schema), [Translation Layer](/en/concepts/translation), [Package Manifest](/en/reference/manifest).

## Two-Layer Architecture

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Script IR Two-Layer Hybrid Model (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/script-ir-model.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/script-ir-model.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

| Layer | Responsibility | Primary Consumer |
| :--- | :--- | :--- |
| **Node Graph** | Topology of scenes, chapters, and routes; edges carry conditions, weights, and single-use flags | Author (authoring), ScriptPlay (progression) |
| **Instruction Stream** | Linear execution within nodes: dialogue, staging presentation, variable mutations, conditional jumps | Translate (conversion), ScriptPlay (execution) |

A typical progression sequence unfolds as follows: the VM enters a node and executes its instruction stream sequentially; upon encountering a choice or jump, it traverses an edge to select the next node; cross-node state mutations are routed through the flags service.

## Architectural Principles (IR1–IR5)

| Rule | Principle | Actionable Criterion |
| :--- | :--- | :--- |
| **IR1** | Node graph and instruction stream must be strictly decoupled | The graph does not contain instruction execution details; instructions never embed full sub-graphs. Cross-node transitions use edges or jumps, never passing child nodes as instruction parameters |
| **IR2** | The instruction set must be extensible | Built-in instructions are provided by the `core` entry of `script:command-set@1`; custom instructions resolve via `script:resolve-command` (`trusted`) |
| **IR3** | The IR must remain input-source neutral | No structural assumptions specific to an external engine may enter the schema; format discrepancies are resolved exclusively in the translation layer |
| **IR4** | Manifests must declare IR versions | Manifests for Data Packs and Asset Packs must declare `ir` (e.g., `^1`); undeclared versions prevent compatibility checks and are rejected by the loader |
| **IR5** | Cross-node variables and flags must pass through `state:flags` | The IR solely declares "which flag to read/write," embedding no custom expression evaluators, script snippets, or host functions |

## Schema Shape (v1)

The top-level structure is a scenario graph object:

| Field | Type | Description |
| :--- | :--- | :--- |
| `ir` | string | Exact schema version used by the document, e.g., `1.0`, `1.1`; semver ranges are forbidden |
| `id` | string | Namespaced graph identifier; must match the registered entry ID |
| `entry` | string | Entry node ID |
| `nodes` | object | Node ID → `{ body: Instruction[] }` |
| `edges` | array | Array of graph edges |

A node contains only its `body`—an array of instructions. **Nodes never embed subsequent node contents directly**; topology is expressed exclusively through edges.

### Edges

| Field | Required | Description |
| :--- | :---: | :--- |
| `id` | No | Edge ID; choices refer to specific edges using this ID |
| `from` | Yes | Source node ID |
| `to` | Yes | Destination node ID, or `<graphId>#<nodeId>` for cross-graph jumps |
| `when` | No | Condition; handled via `unmet` behavior when unsatisfied |
| `weight` | No | Traversal weight, must be greater than 0; defaults to 1 if omitted |
| `once` | No | Single-use flag |
| `unmet` | No | Behavior when conditions fail: `hide` or `disable` |
| `unmetText` | No | Text displayed when an edge option is disabled |

Default edge selection is governed by `script:resolve-flow`: performing weighted lottery sampling (weights default to 1), or taking the first eligible candidate. Mechanism slots may rewrite edge selection, but the returned edge must remain among the filtered candidates meeting `when` and `once` conditions; out-of-set selections revert to default selection rules. Mechanism slots must be audited and elevated under `trusted` policies.

### Instructions

| Field | Required | Description |
| :--- | :---: | :--- |
| `op` | Yes | Namespaced opcode, e.g., `core:say` |
| `args` | Depends | Arguments object; schema validates argument shape based on `op` |

Opcode names must adhere to the `namespace:name` format. Namespacing facilitates dispatch and prevents name collisions between third-party and built-in instructions.

### Conditions

Conditions evaluate flags only, without executing arbitrary code:

| Format | Meaning |
| :--- | :--- |
| `{ flag, op: "eq"｜"ne", value }` | Equal / not equal; `value` is mandatory |
| `{ flag, op: "lt"｜"le"｜"gt"｜"ge", value }` | Numerical comparison; `value` must be a number |
| `{ flag, op: "set" }` | Flag is set |
| `{ flag, op: "unset" }` | Flag is unset |
| `{ all: Condition[] }` | Logical AND |
| `{ any: Condition[] }` | Logical OR |
| `{ not: Condition }` | Logical NOT |

Condition nesting depth is strictly budgeted to avoid parser and evaluator resource exhaustion caused by arbitrarily deep boolean expression trees.

### Flags

- Flag values are restricted to booleans, numbers, or strings.
- Flag identifiers must be namespaced; mutating units must declare their target namespaces in `flagNamespaces`.
- The `core` and `sui` namespaces are reserved exclusively for framework logic; extensions cannot claim them.
- Flag mutation opcodes include `set`, `add`, `toggle`, and `unset`; `set` and `add` must supply values.
- Cross-node state is accessed exclusively through the `state:flags` service; the IR embeds no evaluator implementation.

### Text and Text Spans

Dialogue text supports three distinct shapes:

| Format | Description |
| :--- | :--- |
| Plain String | Rendered verbatim, parsing no inline markup |
| Text Span Array | Each span is `{ text, bold?, color? }`; `bold` is strictly boolean `true`, colors use semantic tokens |
| `{ key }` | References an i18n key in an Asset Pack's `lang` text table |

Semantic color tokens are restricted to `accent`, `success`, `warning`, `danger`, and `neutral`, avoiding raw hex color codes. Neither plain strings nor text spans parse Markdown, HTML, or custom tags; emphasis requires structured text spans rather than embedded markup.

Single dialogue lines (including cumulative span arrays) enforce byte limits. The `{ key }` form allows the scenario to retrieve localized strings according to active language settings without modifying the IR graph.

## Minimal Example

```json
{
  "ir": "1.0",
  "id": "demo:prologue",
  "entry": "start",
  "nodes": {
    "start": {
      "body": [
        { "op": "core:set", "args": { "ops": [
          { "flag": "demo:met", "op": "set", "value": true }
        ] } },
        { "op": "core:say", "args": {
          "speaker": "Narrator",
          "text": [
            { "text": "A breeze drifted from the end of the corridor.", "color": "neutral" },
            { "text": "She paused in her tracks.", "bold": true }
          ] } },
        { "op": "core:choice", "args": {
          "prompt": "Approach her?",
          "options": [
            { "text": "Approach", "edge": "go" },
            { "text": "Stay", "edge": "stay" }
          ] } }
      ]
    },
    "hall": { "body": [
      { "op": "core:say", "args": { "text": { "key": "demo:hall-line" } } },
      { "op": "core:end" }
    ] },
    "stay": { "body": [{ "op": "core:end" }] }
  },
  "edges": [
    { "id": "go", "from": "start", "to": "hall",
      "when": { "flag": "demo:met", "op": "eq", "value": true },
      "weight": 1, "once": true },
    { "id": "stay", "from": "start", "to": "stay",
      "unmet": "disable", "unmetText": "Requirements not met" }
  ]
}
```

This example demonstrates three nodes, two edges (one conditional and single-use, one with a disabled fallback state), flag mutation, styled dialogue with text spans, branching choice dispatch, and an i18n text key reference.

## Built-In Instruction Set & Extensibility

`script:command-set@1` is a namespaced implementation position whose built-in entry is `core`:

| Category | Opcodes |
| :--- | :--- |
| Flow Control | `core:say`, `core:choice`, `core:jump`, `core:jump-if`, `core:wait`, `core:end` |
| State | `core:set` |
| Presentation | `core:bg`, `core:cast`, `core:bgm`, `core:se`, `core:effect`, `core:transition`, `core:camera` |

Presentation opcodes are not rendered directly by the VM: they dispatch through `script:resolve-presentation` to `script:presentation@1`. Stage registers visual commands, and Audio registers sound commands; missing implementations log degradation warnings and advance execution without locking up the script.

Instruction Extensibility:

- Custom instructions parse via `script:resolve-command` (`trusted`), resolving namespaced entries via `script:command-set@1` by default.
- Condition evaluation routes via `script:resolve-condition` (`trusted`), where the default implementation reads `state:flags`.
- Edge selection routes via `script:resolve-flow` (`trusted`), where the default implementation executes weighted sampling.
- Any unit rewriting these entry points must be elevated and audited under `trusted` policy; these are not positions standard plugins can silently replace.

## Validation, Budgets, and Versioning

Validation comprises two distinct layers:

1. **Structural Validation**: Validates fields, types, required keys, and instruction argument shapes against the IR v1 schema.
2. **Cross-Field Validation**: Validates references, labels, and resource budgets that JSON schema cannot express.

Primary Resource Budgets:

| Budget Item | Limit |
| :--- | :--- |
| Node Count | 10,000 |
| Instructions per Node | 10,000 |
| Total Instructions per Graph | 1,000,000 |
| Edge Count | 50,000 |
| Single Text Payload | 16 KiB |
| Condition Nesting Depth | 16 |
| Options per Choice | 64 |
| Flag Mutations per Batch | 1,024 |

Budgets are checked prior to structural validation to prevent malformed payloads from consuming excessive parsing resources. Chapter entries share identical condition depth and text budgets. Budget exhaustion is treated as load failure without truncating or guessing contents.

Version negotiation is handled by the manifest `ir` field. The loader accepts only supported version ranges; missing or out-of-range declarations are rejected with explicit reason codes. For comprehensive schema specifications, see [Script IR v1 Schema](/en/reference/ir-schema); for failure codes, see [Error Reason Codes](/en/reference/error-codes).

## Architectural Boundaries

- **IR contains no code implementation**: Embeds no host functions, script snippets, or custom expression evaluators; condition and flag semantics are interpreted by framework services.
- **IR contains no external format artifacts**: Source-specific field names, opcodes, and encodings reside strictly in translation rules and codecs, never entering internal protocols.
- **IR guarantees no visual layout**: Text spans declare semantic styles only; actual font selection, word wrapping, and typesetting belong to Text and presentation layers.
- **Graph ID matches registered entry ID**: Discrepancies cause rejection to prevent mismatches between references and configurations.

## See Also

- [Translation Layer](/en/concepts/translation): How external scenarios translate into Script IR.
- [ScriptPlay](/en/plugins/scriptplay): VM execution, instruction dispatch, condition evaluation, and chapter progression.
- [Slots & Implementation Positions](/en/concepts/slots): Relationship between `script:command-set@1` and `script:resolve-command`.
- [Script IR v1 Schema](/en/reference/ir-schema): Field-by-field reference specifications.
- [Package Manifest](/en/reference/manifest): Manifest placement for `ir` version declarations.
