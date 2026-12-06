---
title: Asset Pipeline
description: Virtual paths, source stack, five-stage pipeline, six delivery representations, variants, cache invalidation, and asset pack constraints.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/asset) as the authoritative reference.
:::

# Asset Pipeline

The asset pipeline transforms a "virtual path" into a "consumable value." Consumers invariably receive handles rather than URLs, protocol strings, or filesystem paths. The contract version is `asset@1`, declared in `src/core/asset/contract.ts`, with its entrypoint in `src/core/asset/index.ts`.

Current Progress: Phase 2 "Staging & Audio" is **Completed**; primitive pathways like `bytes`, `text`, and `json` passed dual-runtime acceptance in Phase 1, with decoded representations (images, audio, fonts) backed by real host re-run records.

## Boundaries: What Traverses the Asset Pipeline

| Content Type | Routing Pathway | Justification |
| --- | --- | --- |
| Images, audio, fonts, UI skins, `lang` text tables, map presentation | **Asset Pack → Asset Pipeline** | Consumed directly without needing semantic interpretation |
| Scripts, map logic, items, and combat stats | **Data Pack → Registry** | Must be semantically interpreted by the script VM |
| Fonts and styles for security-critical UI | **Build-embedded assets** | Bypasses asset pipeline entirely, detailed below |

Two strict prohibitions:

- The asset pipeline **must not** carry registry entries;
- The registry **must not** be used to resolve assets.

For the comprehensive boundary between the asset pipeline and data packs, see [Packages & Structure](/en/concepts/packaging); for plugin-level interface specifications, see [Asset Plugin Reference](/en/plugins/asset).

## VPath: The Sole Addressing Scheme

A VPath strictly adheres to the shape `assets/<namespace>/<type>/<path>`:

```text
assets/
  <namespace>/
    <type>/
      <path>
```

| Rule | Specification |
| --- | --- |
| Segment Count | At least four segments, with `assets` as the first segment |
| Path Security | Must not begin with `/`, must not contain backslashes or null bytes; no segment may be empty, `.`, or `..` |
| Platform Independence | Maps no protocols, drive letters, or URLs; physical reading is decided by the source stack |
| Globally Unique | The identical VPath refers to the same logical resource in the eyes of all consumers |

Examples:

```text
assets/main/bg/classroom.png
assets/main/cast/character-a/smile@2x.png
assets/core/font/ui.ttf
assets/main/skin/tokens.json
```

Namespaces and types organize assets at the package author's discretion; regardless of naming, they must conform strictly to the structural and security rules above. Consumer code should never assemble filesystem paths manually.

## Source Stack: Layered Candidates for a Single Path

The SourceSet represents an ordered candidate list for a given VPath, following **LIFO priority** (top-down):

| Priority | Source Layer | Description |
| :---: | :--- | :--- |
| **High** | Later-loaded Asset Packs | Runtime-added extensions or Mod asset packs; highest priority |
| **Medium** | Earlier-loaded Asset Packs | Previously mounted asset packs |
| **Low** | Built-in Asset Pack (`builtin`) | Root plugin embedded base assets; serves as fallback |

Three iron rules:

| Rule | Specification |
| --- | --- |
| A1 | **Translation outputs use standard packs**. Data belongs in data packs and media in asset packs. Offline mode writes to a host directory; current-session mode supplies an in-memory directory source. Memory outputs pass ordinary admission and belong to a session under the actual codec scope. Asset continues reading mounted asset packs through its existing pipeline. |
| A2 | **Built-in assets count as an Asset Pack**, residing at the absolute bottom of the source stack. |
| A3 | **The source stack is constructed strictly in Stage ①**. Downstream stages (②–⑤) must not inspect the source stack; swapping packs requires re-running Stage ①. |

Additional constraints:

- Only `resourcepack` units enter the source stack, pushed and popped via `kernel:on-unit-loaded` / `kernel:on-unit-unloaded`; the built-in pack loads first after root plugins, naturally occupying the bottom layer.
- Candidate sources carry `{ scheme, unit, version, path }`; `unit` represents the stable ID of the asset pack.
- `asset:exists`, `asset:list`, and `asset:fingerprint` retain raw-path query semantics and do not select automatic variants. `exists` and `fingerprint` retain original-path resolution and redirection; `list` enumerates physical in-package paths without synthesizing aliases.

## The Five-Stage Pipeline

<DiagramFrame
  src="/diagrams/asset-pipeline.html"
  title="Weftale VPath Five-Stage Asset Pipeline (Interactive Dynamic Diagram)"
  aspect="720 / 900"
  new-tab-label="Open in Fullscreen ↗"
/>

Budget checks run twice: once for fetched file bytes and again for the decoded or generated resource. Built-in limits are 256 MiB and 512 MiB respectively. Translation outputs pass ordinary datapack/resource-pack admission; only admitted resource packs enter the source stack.

| Stage | Responsibility | Implementation Position | Mechanism Slot |
| --- | --- | --- | --- |
| ① Resolve | VPath → candidate sources; variant resolution, aliases, in-package redirects | `asset:resolver@1` | `asset:resolve-path`, `asset:resolve-source-order` |
| ② Fetch | Dispatches raw byte reading by scheme | `asset:fetcher@1` | — |
| ③ Budget | Evaluates raw file size threshold; re-checks decoded size after ④ | `asset:budget-policy@1` | — |
| ④ Decode | Bytes → consumable resource; or delegates to generator | `asset:decoder@1`, `asset:variant-producer@1` | `asset:resolve-decoding` |
| ⑤ Cache & Deliver | Cache keys, reference counting, invalidation dispatch | `asset:cache-policy@1` | — |

- **Pipeline stages are immutable**. Plugins may swap implementation positions, and Mods may alter mechanism slots; neither may add, reorder, or remove stages.
- `pack:` sources are fetched by `asset:fetcher@1` calling `kernel:unit-files`, where Kernel verifies SHA-256 digests on each read without spawning duplicate package readers.
- Stage ④ first resolves the decoder name or `{ producer }` via `asset:resolve-decoding` before execution; generators reuse decoders via `decode`. Size budgets are strictly enforced at each stage, aborting with explicit errors on violation.

## Six Delivery Representations

| `as` | Default Decoder | Value in Handle | Copy Strategy |
| --- | --- | --- | --- |
| `bytes` | `bytes` | `ArrayBuffer` | Dedicated copy per handle |
| `text` | `text` | `string` | — |
| `json` | `json` | Deep-frozen object | Shared reference |
| `texture` | `image` (browser decoded) | `ImageBitmap` | Dedicated copy per handle; closed on release; master retained with cache entry |
| `stream` | `audio`; `.hca` routes to `hca-pcm` | `{ sampleRate, channels, loop? }` | Dedicated PCM copy per handle |
| `font` | `font`; routes to `font-subset` when `{ subset }` is supplied | Loaded `FontFace` unattached to document | Re-decoded copy per handle |

Supplementary rules:

- For `stream`, `channels` is an array of `Float32Array` per audio channel; `loop` defines sample bounds `{ start, end }` (exclusive end). Standard decoders resample to context sample rate (built-in defaults to 48 kHz), leaving device output conversion to Web Audio.
- For `font`, `family` is synthesized from the first 12 hex characters of the font's SHA-256 digest (`asset-<12hex>`); consumers must read `value.family` rather than hardcoding names.
- Decoded volume meters budgets and caches: textures are width × height × 4, PCM is cumulative channel bytes, `bytes` is buffer length, and others use file bytes.
- Consumers must release handles within their owning effect; when refcount drops to zero, the cache policy decides whether to evict or retain. Consumers must discard handles upon receiving invalidation notices.

## Variants

| Variant Format | Applicable Representations | Lookup Rule | Fallback |
| --- | --- | --- | --- |
| Omitted `variant` | All | Optional `<VPath>.variants.json` supplies ordered candidates by representation, exact language, and performance tier | Uses the original only when candidates are absent; read and validation failures are reported |
| String `v` | All | Appends `@v` before the extension, such as `a.png` → `a@2x.png`, bypassing automatic rules | Falls back to the original if the variant is absent from the source stack |
| `{ subset: "<chars>" }` | `font` only | Deduplicates and sorts characters by codepoint to produce subset | Delivers full font if subsetting is unavailable |

- Variant names cannot be empty or contain `/`, and must form a valid VPath after insertion. When newly loaded asset packs introduce a variant file, cached results previously evaluated for that variant (which might have fallen back) invalidate immediately.
- Font subsetting retains referenced glyphs only; compound glyph components are retained, and `cmap` maps preserved characters only. CFF fonts, including CID fonts, conservatively reduce global and local subroutine data using reachability from retained glyphs, preserving affected pools when dynamic arithmetic prevents safe analysis. Original glyph IDs and most other font tables remain; `cmap` is rebuilt and invalidated `DSIG` signatures are removed, so subsets can still be comparatively large.

See the [Asset reference](/en/plugins/asset) for the complete automatic-rule format, its 64 KiB / 64-rule / 16-names-per-rule bounds, source replacement, and explicit-variant precedence. Automatic preparation remains in Stage ①, and the public resolver keeps its synchronous input shape.

## In-Package Logical Address Redirection

Redirection allows authorized Mods to adjust in-package asset routing without acquiring additional disk or network privileges, and without leaking physical URLs to consumers.

| Pipeline Phase | Behavior |
| --- | --- |
| Execution Location | Contained entirely within Stage ①: candidates are generated via `asset:resolve-path` and `asset:resolve-source-order`, then each `pack` candidate passes through Platform redirection |
| Invocation Method | Asset calls `platform:host.resolveAssetUrl({ vpath, as, source })` via Cordis; Platform invokes `platform:resolve-asset-url`, returning unmodified by default |
| Target Scope | Restricted strictly to files within asset packs already loaded in the active resolution snapshot, returning `{ scheme: 'pack', unit, version, path }` |
| Failure Handling | Targets missing from snapshot, version mismatches, malformed paths, or absent files report `redirect-invalid` without silently falling back to other files |
| Query Consistency | `asset:acquire`, `asset:exists`, and `asset:fingerprint` share identical redirection; `asset:list` retains physical paths |
| Invalidation | Cache keys incorporate post-redirection targets; unmounting source or target packs invalidates associated logical paths |

`platform:on-asset-url-change` fires when redirection hooks register, unregister, or active host backends switch. Asset conservatively flushes all caches upon receipt, broadcasting `asset:on-invalidate` for affected paths. In-flight reads crossing an invalidation event are rejected with `invalidated`, prompting callers to re-acquire.

## Caching and Invalidation

Cache keys incorporate:

```text
SourceUnitStableId + Version + PhysicalPath + VPath + Variant + Representation + DecoderOrProducerNameAndVersion
```

Automatic variants also hash a snapshot of the rule source and digest, environment, candidate order, and selected result using JCS + SHA-256. Dependencies include missing sidecars and candidates, so adding a higher-priority file invalidates an earlier fallback. Concurrent preparation within one epoch shares the in-flight rule read and removes that index after completion.

Invalidation triggers:

| Trigger | Impact Scope |
| --- | --- |
| New asset pack mounts, shadowing existing paths | Shadowed paths and their cached entries |
| New asset pack adds a variant or automatic-rule sidecar | Dependent base-path caches, including earlier fallbacks for missing files |
| Language changes or a later acquisition observes a new performance tier | Affected automatic selections; no performance polling or replacement of delivered handles |
| Asset pack unmounts | Paths provided by it, plus entries sourcing or redirecting to it |
| `platform:on-asset-url-change` | Conservatively purges entire cache |
| Decoder, generator, or implementation position mutations | All cached assets |
| `asset:invalidate(target)` | Specific path, or prefix matching when trailing with `/` |

- Post-invalidation broadcasts `asset:on-invalidate` carrying `{ vpaths }`; consumers must call `acquire` anew and cease using expired handles.
- In-flight fetches spanning an invalidation abort delivery with `invalidated`.

## Budgets and Four Hard Security Constraints

Media decoding runs in isolated sessions: media Worker sessions permit at most 16 concurrent in-flight requests, with main thread queues capped at 64. Overflow rejects only the offending request; cancellation signals Workers to discard unstarted jobs, dropping late results while uncancelled external reads ignore returned data.

Default Budgets:

| Dimension | Upper Limit |
| --- | --- |
| Single File | 256 MiB |
| Single Decoded Resource | 512 MiB |
| Cache Idle Pool | 512 MiB |
| Single Cache Entry | Evicted immediately if exceeding 512 MiB |

Security Constraints:

| Identifier | Constraint |
| --- | --- |
| **S1** | Stage ④ binary decoding executes strictly in Rust (`acgcore`); acgcore **must be compiled identically to `wasm32`**, allowing web runtimes to execute identical decoding logic via WASM. Standard image formats may leverage native browser decoders. acgcore and dependencies must not assume tokio, `std::fs`, or multi-threading. |
| **S2** | `asset:decoder@1` and `asset:variant-producer@1` are registered exclusively by audited plugins; asset packs and data packs cannot alter decoding pipelines. Modifying decode pipelines via `asset:resolve-decoding` requires audit standards **no less rigorous** than implementation position registrations, preventing audit loopholes. |
| **S3** | Stage ③ resource budgets are enforced strictly by the pipeline; violations abort execution with explicit alerts. |
| **S4** | The pipeline never leaks raw physical URLs to consumers; URLs remain strictly internal to `host/` fetchers. |

## Asset Pack Constraints

Asset packs represent presentation layer extensions, not content or logic extensions.

| Permitted | Prohibited |
| --- | --- |
| Overriding presentation assets via VPath; adjusting registered controls' appearance, position, size, and local z-index through the `controls.json` allowlist | Injecting arbitrary CSS, event bindings, or unregistered control rules; bypassing shell constraints on minimum hit areas, focus rings, or keyboard order |
| Providing images, audio, fonts, UI skins, `lang` text tables, and map presentation | Influencing decoding pipelines or implementation position selection |
| Shadowing lower-priority packs in source stack by load order | Carrying registry entries or any data semantically evaluated by the VM |

- **Sole Exception**: Security-critical UI is immune to asset packs even at the presentation layer. `assets/sui/` is a reserved namespace; packages containing files under this prefix are rejected with `GUARD_SECURE_UI_OVERRIDE`. Security UI relies exclusively on build-embedded fonts and styles, never querying the asset pipeline.
- Maps must be split into two layers: map presentation belongs to Asset Packs; map logic belongs to Data Packs; map data carries no execution semantics.
- For widget skin fields, CSS pixel units, and rejection rules, see [Platform Skinning Reference](/en/plugins/platform#skins).
- Built-in asset replacement acceptance is complete: every path is checked for replacement bytes, fingerprints, enumeration, and unload fallback. This does not substitute for individual media decoder verification.

## Current Status

| Capability | Implementation and verification scope |
| --- | --- |
| Exact path resolution, source stack, `bytes` / `text` / `json` | Dual-runtime acceptance completed in Phase 1 |
| File and decoded size budgets, cache and invalidation events | Built-in implementations are available; Node and system Edge contracts cover budget rejection, caching, and invalidation |
| `texture` / `stream` / `font` | All six delivery forms are available; browser decoder tests and Phase 2 real-host chapter runs are recorded separately. Byte replacement tests do not establish decoded output correctness |
| String variants and `{ subset }` | Exact-path fallback and font subsetting are available; Rust and browser checks cover CFF CID subroutine pruning, conservative fallback for dynamic arithmetic, and font loading |
| `hca-pcm` and `font-subset` | Call acgcore through resident isolated sessions; hosts without isolation report unsupported. Supported audio and font formats are bounded as described above |
| In-package logical address redirection | Contract and cache invalidation paths are implemented; redirection remains scoped to the current candidate source pack |
| Automatic variant sidecars | Rule preparation, language/performance matching, missing-candidate dependencies, and invalidation are implemented; new contracts passed in a real browser and Linux Tauri WebKitGTK |
| `priority` / `cache` acquisition options | Unimplemented: accepted but currently no-op |
| Built-in asset replacement | Completed: Node, system Edge, Windows WebView2, and an Android emulator verified bytes, fingerprints, enumeration, and unload fallback for every path |

These statements describe committed implementations and existing acceptance records. See the [platform matrix](/en/architecture/platform) for current host and physical-device limits and [Presentation and Audio](/en/phases/phase-2) for the full Phase 2 exit criteria.

Related Reading: [Asset Plugin Reference](/en/plugins/asset), [Web & Tauri Platforms](/en/architecture/platform), [Isolated Execution](/en/architecture/isolation), [Translation Layer](/en/concepts/translation), [Loading Pipeline & Guard](/en/architecture/loader-guard).
