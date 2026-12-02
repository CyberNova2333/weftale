---
title: Translate & Adapters
description: Format detection, isolated codecs, archive unpacking, and output emission of the translate@1 large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/translate) as the authoritative reference.
:::

# Translate (Translation & Adaptation)

Translate converts external input sources into framework-internal data packs and asset packs. The core framework itself does not recognize any proprietary external formats; format identifiers, detection heuristics, and mapping rules originate entirely from rule registries and codec units, with only self-contained fixtures in the repository.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `translate@1` |
| Current Status | Completed |
| Source Directory | `src/core/translate` |
| Page Positioning | Guides translator and rule authors regarding format detection, jobs, archive extraction, isolated execution, and output emission |

## Responsibilities

**Responsible for**:

- Identifying input source formats and entry points based on declarative rules;
- Unpacking ZIP archives into streamable directory sources;
- Executing codecs within isolated sandboxes to translate scripts and assets;
- Writing output artifacts pack-by-pack into data packs and asset packs;
- Broadcasting job progress and failure details.

**Not responsible for**:

- Parsing or mapping specific external formats (provided exclusively by external codec units);
- Automated loading or granting trust to output artifacts; emission does not equal admission;
- Runtime reading, caching, or decoding of assets (see [Asset](/en/plugins/asset));
- Dialogue typography and runtime locale switching (see [Text](/en/plugins/text)).

## Public Interfaces

Names and policies strictly follow `src/core/translate/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `translate:detect` | Service | `trusted` | Identifies rules potentially matching the input source |
| `translate:archive` | Service | `trusted` | Unpacks ZIP archives into directory sources |
| `translate:run` | Service | `trusted` | Executes translation jobs and emits output packs |
| `translate:rules` | Service + Registry | Service `trusted`, entries default to `public` | Rule querying and registration |
| `translate:resolve-rule` | Mechanism slot | `trusted` | Adjusts rule JSON payloads delivered to codecs |
| `translate:resolve-pipeline` | Mechanism slot | `trusted` | Selects codec implementations utilized by jobs |
| `translate:on-progress` | Notification | — | Job stage progress updates |
| `translate:on-failed` | Notification | — | Job failure details |
| `translate:codec@1` | Implementation slot (multi) | `public` (`isolatedOnly` + `exclusiveUnit` + `selectPolicy: 'never'`) | Contract-enforced isolated and exclusive execution; registered via loader proxy only |
| `translate:emitter@1` | Implementation slot (single) | `trusted` | Default `directory` writes standard directory trees; the built-in control plane binds `memory` per online session without changing global selection |

### Service Methods

- `detect(input)`: `input = { source, label? }`, returns `[{ rule, format, confidence }]`.
- `run(job)`: `job = { input, rule, codec?, budget?, signal? }`, returns `{ job, packs: [{ id, kind, source }] }`.
- `archive(input, options?)`: Returns `{ source, close(), ended }`, used for reading archive contents entry-by-entry.

### Rule Entries

The rule schema is `rule-1`:

```json
{
  "format": "format_name",
  "entry": "entry_path_within_input_source",
  "detect": { "paths": ["path_patterns_used_for_detection"] },
  "rule": {}
}
```

`rule` accepts JSON objects only, strictly rejecting executable code. Registry entries default to `public`; the service sharing the name is `trusted`, evaluating service protection and entry data shadowing separately.

## Key Semantics

### Detection

1. Verifies that referenced rules exist.
2. Verifies that entry points declared by rules exist within the input source.
3. Calculates confidence based on `detect.paths`: matching patterns ÷ total patterns; zero-match candidates are omitted.

Confidence values represent heuristic rankings rather than security validations. Low-confidence matches should be explicitly confirmed by callers before commencing translation jobs.

### Job Execution Sequence

1. Detection verification: Rule exists and declared entry point is present in input.
2. Codec selection: Picked strictly from candidates whose manifests declare format support; codecs must be approved to read raw bytes and current input directories.
3. Isolated execution: The primary realm reads input on behalf of the unit; codec executes inside a dedicated Worker sandbox.
4. Pack-by-pack emission: Emitted individually without cross-pack distributed transactions.

Default budgets are 30 minutes wall-clock time, 1 GiB input, and 1 GiB output; adjustable up to 240 minutes and 8 GiB. Exceeding budgets aborts execution and disposes of the isolated sandbox; failure notifications report `code` as `TRANSLATE_BUDGET_EXCEEDED`.

Progress notifications report `stage` as `detect`, `decode`, `copy`, or `emit`, with payload `{ job, stage, done, total }`. Failure payloads report `{ job, reason, code?, message, usage, budget }`.

### Archive Extraction

- Supports Store and Deflate compressions only; ZIP64, multi-part split archives, and encrypted entries are explicitly rejected.
- Central directory structures are capped at 64 MiB, rejecting upfront if exceeded.
- Each entry read bills the larger of "local header + compressed bytes" vs "uncompressed output bytes" against the input budget prior to reading; individual entry compressed or uncompressed bytes must not exceed 256 MiB; oversized entries appear in listings but are rejected upon reading.
- Maximum uncompressed decompression ratio for any single entry is capped at 100×.
- Reads proceed sequentially with at most one entry's bytes in flight at any given moment; pending queue caps at 64 requests, rejecting subsequent requests without invalidating the active session.
- Decompression is compiled to WASM from an input-agnostic Rust crate within the repository, instantiated exclusively inside dedicated sandboxed Workers; the main page disallows dynamic WASM JIT compilation.
- Opening failures throw errors only after the isolated sandbox has been completely torn down.

Directory inputs enforce bounds during enumeration on file counts, directory counts, single-file sizes, total bundle size, and path depth. Browser directory pickers retain the maximum allowed plus one item to provide clear limit-exceeded errors, and drag-and-drop ingestion enforces batch read caps rather than expanding the entire browser `FileList` simultaneously. Web and Tauri emitters accumulate file and byte counts during opening; Tauri creates artifact files along verified staging handles, rejecting symbolic links or Windows reparse point traversals.

### Output Emission

- Default emitter is `directory`, calling `createPack()` on `host:backend@1` to generate standard directory trees.
- Web pack writing requires the OPFS directory method `getDirectory`, the file handle method `createWritable`, and the Web Locks method `request`. When the file write method is missing, translation should report that this host cannot write packs. Existing packs can still be listed, read, and loaded.
- OPFS completion markers verify sizes under 4 KiB; completed artifacts cap at 10,000 listings. Emission acquires exclusive per-artifact locks before creating directories; initialization failures clean directories before releasing locks. Directories lacking completion markers are reclaimed only after confirming creation timestamps exceed 24 hours with zero active writers; indeterminate directories are retained.
- Tauri writes to staging directories first before atomically renaming them to final pack paths; staging allows up to 16 concurrent folders totaling 4 GiB, reclaimed after 1 hour idle; space is reserved upfront, and commit/cancel cleanup keeps disk I/O outside global locks.
- Emission does not grant trust or auto-load packs; users must manually select and load generated packs through standard admission checks.
- Unsigned output packs require explicit user approval during loading.

### In-Memory Outputs for the Current Session

The dashboard's current-session mode uses the built-in `memory` emitter. Each complete pack is sealed in memory and passed as a standard `DirectorySource` to the existing directory reader. `list()` returns file metadata, and `read()` returns independent byte copies. This mode writes neither disk nor OPFS and does not register packs for automatic restoration on the next launch.

The built-in control plane owns these sessions; public `translate:run` and the default `directory` emitter remain unchanged. “Online” here means runtime conversion, not additional network access. Data packs still populate registries and asset packs use the ordinary Asset source stack. Users choose each output for loading through normal integrity, budget, Guard, and trust checks. Codec trust is not inherited by its output, and an existing unit with the same ID is not silently replaced.

A job may retain multiple packs. Their cumulative raw bytes, including manifests, remain charged against the session's output budget. Job completion or unloading a pack does not reset that charge; the session retains the source until it ends. This ownership is separate from the single retained result used for failed offline emission retries and from Asset's decoded-cache budget.

A session belongs to the actual selected codec unit's scope. Closing the dashboard hides the current-session view; reopening it allows inspection or explicitly ending the session. Ending it, changing input, retrying the entire online job, unloading its codec, or disposing its parent scope stops publication and pending work, unloads its own admitted packs, and only then releases the original bytes. Closing is idempotent; late results cannot remount packs, and a later unit loaded through another entry point with the same ID is not accidentally unloaded.

### Shell Integration

The built-in translation dashboard defaults to offline directory output and also offers a current-session mode:

1. Selecting or dropping directories / ZIP archives.
2. Detection, with confirmation prompts for confidence below 100%.
3. Visual tracking across four sequential job slots.
4. Manual pack-by-pack admission loading.

Budget overages display comparisons alongside adjustment forms. Emission failures allow retrying emission alone; rejections return `stage`, `retryEmit()`, and `discard()`. Canceling mid-emission halts immediately, skipping subsequent packs; emission and retries are mutually exclusive, rejecting concurrent triggers.

Tauri windows disable native drag-and-drop interception, reading dragged files as standard browser `File` objects without exposing host filesystem paths.

## Current Implementation Scope

- **Completed**: Four services, rule registry and queries, loader proxy registration, isolated execution, ZIP archive unpacking, directory emitter, progress/failure notifications, and the built-in offline translation dashboard.
- **Completed**: Staging and atomic commit policies for translation artifacts; web and Tauri hosts utilizing their respective host backends.
- **Implemented**: In-memory emission, actual codec ownership, ordinary directory admission, cumulative budgets, and unload-before-release session cleanup, while preserving offline defaults and public job signatures.
- By design, generated packs are not automatically loaded; loading remains initiated by users and audited by guard.
- **Format extension boundary**: The repository intentionally contains no built-in codecs for specific external formats; format support depends entirely on loaded codec units.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Why `translate:codec@1` is multi and `translate:emitter@1` is single.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Security differences between `trusted` services and `public` codec entries.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Why emitted artifacts must undergo guard admission.
- [Isolated Execution](/en/architecture/isolation): Sandboxing, resource budgets, and disposal for codecs and archive extraction.
- [Translation Layer](/en/concepts/translation): Architectural role of the translation layer.
