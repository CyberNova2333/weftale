---
title: Phase 1 Translation & Script Play
description: Delivery scope and exit criteria for Script IR v1, isolated translation, minimal Asset pipeline, script VM, branching, and save states.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-1) as the authoritative reference.
:::

# Phase 1 Translation Layer & Script Playback

Phase 1 transforms external input sources into generic content natively understood by the framework, bringing that content to life: from archive detection and isolated translation, to Script IR, script VM execution, dialogue box rendering, story branches, and slot-based save states. Upon its completion, the framework gains the capability to **play through an entire narrative chapter** for the first time.

**Status: Completed.**

## Goals & Non-Goals

**Goals**

- Define a stable Script IR v1 specification, anchoring its schema via JSON Schema.
- Restrict translators to execute strictly within isolated environments, constrained by wall-clock, input, and output budgets.
- Persist translation outputs as standard data packs and asset packs, routed through the standard loading pipeline rather than bypassing the guard.
- Establish the minimal closed loop for script VM, condition evaluation, flags, chapter progression, and slot save states.
- Enable dialogue boxes, choice menus, and text rendering to be swapped via implementation positions, validating the "plugins swap implementations" extension model.

**Non-Goals**

- Do not implement character sprites, backgrounds, transitions, cameras, audio, or full typesetting; these belong to Phase 2.
- Do not implement battles, maps, character progression, compendiums, or third-party gameplay modules.
- Do not implement cloud saves, full orphan GC, or multi-platform cloud synchronization.
- Do not build a full visual scenario editor UI; this phase supplies strictly the document model.

## Covered Large Plugins

| Large Plugin | Phase Responsibility |
| :--- | :--- |
| Translate | Format detection, archive parsing, isolated codecs, translation rules, artifact generation |
| ScriptPlay | Script VM, instruction set, branching and flags, dialogue and choice rendering, chapter progression |
| Asset | Minimal asset acquisition: `bytes`, `text`, `json`, built-in packages, and `pack:` fetcher |
| Save | Slot saves, flag persistence, and flag ownership registration |
| Text | Minimal text rendering and styling |
| Author | Story editor document model `editor:doc` |

## Deliverables Checklist

| Deliverable | Large Plugin | Key Interface or Artifact | Status |
| :--- | :--- | :--- | :---: |
| Script IR v1 Contract | — | Contract specification and `schema/ir-1.schema.json` | Completed |
| Format Detection & Archive Parsing | Translate | `translate:detect`, `translate:archive` | Completed |
| Isolated Codecs | Translate | `translate:codec@1`, sandboxed iframe, and dedicated Worker | Completed |
| Translation Rules & Execution | Translate | `translate:resolve-rule`, `translate:run` | Completed |
| Translation Output Generation | Translate | `translate:emitter@1`, default offline directories and optional current-session memory directories, with individual admission of standard data/asset packs | Completed |
| Minimal Asset Pipeline | Asset | `asset:acquire`, `bytes` / `text` / `json`, builtin packages | Completed |
| Script VM & Instruction Set | ScriptPlay | `script:vm`, `script:command-set@1` | Completed |
| Branching, Conditions & Flags | ScriptPlay, Save | `script:resolve-condition`, `state:flags` | Completed |
| Dialogue & Choice UI | ScriptPlay | `dialog:renderer@1`, `choice:renderer@1` | Completed |
| Minimal Text Rendering | Text | `text:view` | Completed |
| Slot Saves & Ownership Registration | Save | `save:slots`, `save:backend@1`, `save:orphans` | Completed |
| Story Editor Document Model | Author | `editor:doc` | Completed |

## Exit Criteria

- [x] Successfully play through a sample script containing at least one decision branch.
- [x] Create a save state at a branch point and reload it to return accurately to that branch point.
- [x] Offline translation persists standard data and asset packs; current-session mode uses the same directory contract and ordinary admission, unloading outputs before releasing their memory sources.
- [x] Translators execute within an isolated environment; jobs abort cleanly when exceeding wall-clock, input, or output budgets.
- [x] Replacing `dialog:renderer@1` alters visual appearance, and the replacement is classified as a Plugin rather than a Mod.
- [x] Loading translation outputs traverses the guard pipeline normally; unadjudicated outputs are never automatically loaded.
- [x] Flag namespaces are declared in manifests, with Save tracking ownership; unmounting units does not delete player progress.

## Current Status & Evidence

| Evidence Type | Location or Content | Conclusion |
| :--- | :--- | :--- |
| IR & Schema | `test/contract/ir.test.ts`, `schema/ir-1.schema.json` | Passed |
| Isolated Translation | `test/contract/isolated-codec.test.ts`, `codec-output.test.ts`, `isolation.test.ts`, `translate.test.ts` | Passed |
| Minimal Asset Pipeline | `test/contract/asset.test.ts`, `asset-redirect.test.ts` | Passed |
| Script Playback | `test/contract/scriptplay.test.ts`, `scriptplay-stop.test.ts`, `playback-renderers.test.ts` | Passed |
| Saves & Flags | `test/contract/save.test.ts`, `save-indexeddb.test.ts`, `flag-namespaces.test.ts`, `slot-integrity.test.ts` | Passed |
| Editor Document Model | `test/contract/author.test.ts` | Passed |
| Test Records | See [Current Status & Tests](/en/phases/status) | Contract tests pass on both Web and host |

Following completion of this phase, `platform:resolve-asset-url` landed alongside the Asset pipeline, handling intra-package logical address redirection and cache invalidation.

## Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| Full Authoring Studio | Phase 1 delivered the `editor:doc` document model; the full editor and workspaces are now completed in [Phase 6](/en/phases/phase-4-6), shipping only in `editor` builds. |
| Presentation Layer | Sprites, backgrounds, visual effects, audio, and complex typography do not belong to this phase; instructions achieve complete staging in Phase 2. |
| Translator Coverage | The isolation framework and budget guards are established; supporting additional input sources requires new codecs and translation rules adhering to the same contract. |
| Budget Tuning | Default wall-clock, input, and output budgets exist, with configurable ranges; excessively large budgets delay feedback on failures. |
| Artifact Signatures | Data packs and asset packs do not require signatures; code units continue to be verified under release/debug profile rules. |

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 0: Kernel & Contracts](/en/phases/phase-0)
- [Phase 2: Staging & Audio](/en/phases/phase-2)
- [Translation Layer](/en/concepts/translation)
- [Script IR](/en/concepts/ir)
- [Script IR v1 Schema](/en/reference/ir-schema)
- [Packages & Structure](/en/concepts/packaging)
- [Translate Large Plugin](/en/plugins/translate)
- [ScriptPlay Large Plugin](/en/plugins/scriptplay)
- [Save Large Plugin](/en/plugins/save)
- [Current Status & Tests](/en/phases/status)
