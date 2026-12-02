---
title: Reference Overview
description: Gateway to the reference manual covering schema fields, error codes, manifests, glossary, and architectural decisions.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/reference/index) as the authoritative reference.
:::

# Reference Manual

The Reference section answers "what exactly is it": field names, value ranges, constraints, error codes, and ratified architectural decisions. It does not replace conceptual explanations or hands-on guides; when exploring the project for the first time, start with [Quick Start](/en/guide/), and return here when you need to verify specific tradeoffs and details.

## How to Use These Pages

| Page | Question Answered | Typical Scenario |
| :--- | :--- | :--- |
| [Script IR v1 Schema](/en/reference/ir-schema) | What fields exist in a script graph, how nodes, edges, conditions, and texts are structured, and what budgets apply | Authoring scripts, building editors, troubleshooting `GUARD_IR_UNSUPPORTED` |
| [Loading & Runtime Error Codes](/en/reference/error-codes) | What a specific code means, which stage it occurs in, and whether it can be retried | Encountering denials, adjudications, or runtime errors |
| [Package Manifest & Layout](/en/reference/manifest) | How to configure `pack.json`, how directories are structured, the three packaging forms, and signature files | Packaging, signing, troubleshooting `LOADER_MANIFEST_INVALID` |
| [Glossary](/en/reference/glossary) | The precise definition of a term within this project | Encountering unfamiliar terminology while reading docs |
| [Architecture Decisions](/en/reference/decisions) | Which conclusions have been settled, why, and which remain undecided | Designing extensions, reviewing implementations, deciding what can be changed |

## Recommended Reading Order

1. **Identify the target object first**: Determine whether it is script data, a package manifest, a loading result, or terminology and architectural decisions.
2. **Consult field specifications**: Required status, value ranges, and denial codes are documented together on the corresponding page.
3. **Review workflow processes**: Syntactically valid fields do not guarantee load admission; for admission, signature verification, and policy checks, refer to [Loading Pipeline & Guard](/en/architecture/loader-guard) and [Trust & Signatures](/en/concepts/trust).

For example, when a script graph is rejected:

```text
Check /en/reference/ir-schema for budgets and cross-field validation
  → Inspect /en/reference/error-codes to determine code category
  → If target location or policy issue, consult /en/architecture/loader-guard
  → If signature or publisher issue, consult /en/concepts/trust
```

## Source of Truth & Precedence

This documentation site is a public-facing synthesis, not the sole copy of the specification. In case of discrepancies, resolve them according to the following hierarchy:

| Precedence | Source | Description |
| :---: | :--- | :--- |
| 1 | Code & Contract Tests | Actual runtime behavior in `src/` and `test/contract/`; considered "Completed" only when contract tests pass on both Web and host runtimes |
| 2 | Shared Definitions | `src/shared/ir.ts`, `src/shared/codes.ts`, `src/core/kernel/manifest.ts`, etc. |
| 3 | Published Schemas | `schema/ir-1.schema.json` generated from shared definitions |
| 4 | Site Documentation | Explanations and indices referencing the above items |

Documentation never invents interfaces, fields, commands, ports, or filenames. For interface details not fully articulated in docs, refer to the corresponding large plugin's `contract.ts`; when documentation diverges from code, code and automated tests take precedence. Please report discrepancies via our [Feedback Channels](/en/project/feedback).

## Authoring & Reading Conventions

- Documentation is presented in English while code identifiers remain in their original form; field names, service names, and command names are preserved exactly as written.
- Relative repository paths (e.g., `src/core/kernel/manifest.ts`) are used when citing code locations, never local machine absolute paths.
- Implementation status strictly follows: "Completed / In Testing / In Progress / Unimplemented". "Completed" signifies that automated contract tests pass on both web and host runtimes.
- Internal links use site-absolute paths without the `.md` extension.
- Diagrams are rendered using tables, lists, or plaintext trees without requiring extra graphical rendering extensions.
- No cryptographic private keys, tokens, internal endpoints, or secret deployment configurations are recorded in documentation.

## Cross-Document Connections

| To Learn More About | Start Here |
| :--- | :--- |
| Four-tier extension model & write edges | [Four-Tier Extension Model](/en/concepts/four-tiers), [Policy & Write Edges](/en/concepts/policy-and-writes) |
| Slots, implementation positions & registry | [Slots & Implementation Positions](/en/concepts/slots), [Kernel](/en/plugins/kernel) |
| How packages are inspected and evaluated | [Packages & Structure](/en/concepts/packaging), [Loading Pipeline & Guard](/en/architecture/loader-guard) |
| Signatures, TOFU & security-critical UI | [Trust & Signatures](/en/concepts/trust), [Isolated Execution](/en/architecture/isolation) |
| Translation layer & isolated codecs | [Translation Layer](/en/concepts/translation), [Translate](/en/plugins/translate) |
| Asset pipeline & VPath | [Asset Pipeline](/en/architecture/asset), [Asset](/en/plugins/asset) |
| Script playback, save states & chapters | [ScriptPlay](/en/plugins/scriptplay), [Save](/en/plugins/save) |
| Differences between Web and Tauri hosts | [Web & Tauri Platforms](/en/architecture/platform), [Platform](/en/plugins/platform) |

## Reference Maintenance Boundaries

The Reference section documents **verifiable facts** and **ratified conclusions** exclusively. The following do not enter this section:

- Unratified interface fields, defaults, or protocol details; such items appear only under "Pending Decisions" in [Architecture Decisions](/en/reference/decisions).
- Internal ticket numbers, raw discussion logs, audit artifacts, or internal reference values.
- Any secret keys, tokens, server addresses, internal endpoints, or private deployment configurations.
- Operational instructions tailored to specific third-party proprietary formats; this site focuses strictly on generic mechanisms for framework, translation layer, data packs, asset packs, plugins, and mods.

Related pages: [Concept Map](/en/concepts/), [Architecture Overview](/en/architecture/), [Large Plugins Summary](/en/plugins/), [Phases Overview](/en/phases/), [Contributing](/en/project/contributing).
