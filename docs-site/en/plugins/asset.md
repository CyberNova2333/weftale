---
title: Asset
description: "Asset large plugin asset@1: five-stage asset pipeline, six delivery forms, variant generation, source stack, and cache invalidation."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/asset) as the authoritative reference.
:::

# Asset

| Item | Details |
| :--- | :--- |
| Contract Version | `asset@1` |
| Current Status | In Testing |
| Source Directory | `src/core/asset/` |
| Page Positioning | Asset pipeline reference: resolution from VPath to handles, reading, budgeting, decoding, caching, and invalidation |

Upper layers interact exclusively with resource handles, seeing neither raw URLs nor transport protocols. Platform disparities, package format differences, and encoding variations are completely absorbed within the pipeline.

## Responsibilities

**Responsible for**:

- Unified asset acquisition entry point: End-to-end delivery from Virtual Paths (VPath, `assets/<ns>/<type>/<path>`) to resolved values.
- Five-stage pipeline: Resolving sources and redirects, reading raw bytes, verifying budgets, decoding or producing via generators, caching, and delivery.
- Source stack: Formed exclusively by asset packs, with later mounts taking precedence.
- Six delivery forms: `bytes`, `text`, `json`, `texture`, `stream`, `font`.
- Variants: String variants and font subsets; variant producer integration points.
- Budgets, cache eviction policies, fingerprints, and invalidation notifications.

**Not responsible for**:

- Does not recognize external input formats or perform translations; external formats are handled strictly inside the isolated translation layer.
- Does not render textures, play audio, or lay out typography; these belong to Stage, Audio, and Text respectively.
- Does not retain package manifests or manage signatures; package reads are delegated to `kernel:unit-files` with per-read hash verification.
- Does not resolve workspace or local filesystem paths outside of VPaths.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `asset:acquire(vpath, { as, variant?, priority?, cache? })` | `trusted` | Acquires a handle `{ vpath, as, value }` (frozen); automatically released when caller effect concludes |
| `asset:release(handle)` | `trusted` | Releases a handle; redundant releases are no-ops; duplicates of `texture` handles are immediately closed via `close()` |
| `asset:exists(vpath)` | `trusted` | Checks whether any active source provides the specified path |
| `asset:list(prefix)` | `trusted` | Lists accessible paths under a prefix, deduplicated and sorted lexicographically; prefix must start with `assets/` |
| `asset:fingerprint(vpath)` | `trusted` | Computes the SHA-256 of the active source file's content |
| `asset:invalidate(target)` | `trusted` | Invalidates cached contents for a specific path or prefix ending with `/` |

`priority` and `cache` are accepted by the API signature but are currently inert.

### Mechanism Slots

| Name | Policy | Stage | Description |
| :--- | :---: | :---: | :--- |
| `asset:resolve-path` | `trusted` | ① | Receives path queries (including read-only views of variants and the source stack) and outputs candidate sources |
| `asset:resolve-source-order` | `trusted` | ① | Receives candidate sources and outputs an ordered list of candidate sources |
| `asset:resolve-decoding` | `trusted` | ④ | Receives path, form, variant, and source, and outputs decoder entry name or `{ producer }`; audited at the same tier as decoders and producers |

### Notifications and Implementation Slots

| Name | Category | Policy | Description |
| :--- | :--- | :---: | :--- |
| `asset:on-invalidate` | Notification | — | Payload `{ vpaths }`: Asset pack unmounts, new pack shadowing existing paths (including introducing variant files), or explicit invalidation |
| `asset:resolver@1` | Implementation slot (single) | `public` | Default `exact`: Exact path matching; string variant files precede original files |
| `asset:fetcher@1` | Implementation slot (multi) | `public` | Dispatched by scheme; built-in `pack` reads via `kernel:unit-files` with per-read SHA-256 verification by Kernel |
| `asset:budget-policy@1` | Implementation slot (single) | `public` | Default `builtin`: Single file ≤ 256 MiB; decoded single asset ≤ 512 MiB |
| `asset:decoder@1` | Implementation slot (multi) | `trusted` | Dispatched by format; built-in `bytes` / `text` / `json` / `image` / `font` / `audio` |
| `asset:cache-policy@1` | Implementation slot (single) | `public` | Default `builtin`: Retained by LRU after refcount drops to zero; individual assets > 512 MiB not retained; total idle budget ≤ 512 MiB |
| `asset:variant-producer@1` | Implementation slot (multi) | `trusted` | Built-in `hca-pcm` and `font-subset` |

Entry shapes:

| Implementation Slot | Shape |
| :--- | :--- |
| `asset:resolver@1` | `{ resolve({ vpath, as, variant, layers }) → CandidateSource[], list(prefix, layers) → string[] }` |
| `asset:fetcher@1` | `{ fetch(source) → Promise<Uint8Array> }` |
| `asset:decoder@1` | `{ version, decode(bytes, { vpath, as }) → Value | Promise<Value> }` |
| `asset:budget-policy@1` | `{ check({ vpath, stage: 'file' | 'decoded', size }) → ReasonOverLimit | undefined }` |
| `asset:cache-policy@1` | `{ retain({ key, vpath, size }) → boolean, evict(idleList) → KeysToEvict[] }`, idleList sorted oldest to newest |
| `asset:variant-producer@1` | `{ version, produce({ vpath, as, variant, bytes }, { meta, decode, signal }) → Promise<Value> }` |

## Key Semantics

### Five-Stage Pipeline

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> VPath Five-Stage Asset Pipeline Flow (Interactive Diagram)
    </span>
    <a href="/diagrams/asset-pipeline.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open Fullscreen in New Window ↗
    </a>
  </div>
  <iframe src="/diagrams/asset-pipeline.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

Pipeline execution details:
- **① Resolution**: `asset:resolve-path` → `asset:resolve-source-order`, with each `pack` candidate redirected via `platform:host.resolveAssetUrl`;
- **② Fetching**: `asset:fetcher@1` fetches bytes by scheme (`pack` scheme reads through `kernel:unit-files`);
- **③ Budgeting**: `asset:budget-policy@1` checks limits twice: once during raw file retrieval and once after decoding;
- **④ Decoding**: `asset:resolve-decoding` → `asset:decoder@1` or `asset:variant-producer@1`;
- **⑤ Caching and Delivery**: `asset:cache-policy@1` determines retention/eviction, returning a frozen handle.

The source stack is consulted solely in Stage ①; from Stage ② onward, only the ordered sequence of candidate sources produced by Stage ① is processed, without re-querying the source stack.

### Six Delivery Forms

| `as` | Default Decoder | Handle Value | Copy Semantics |
| :--- | :--- | :--- | :--- |
| `bytes` | `bytes` | `ArrayBuffer` | Distinct copy per handle |
| `text` | `text` | `string` | Immutable scalar |
| `json` | `json` | Deep-frozen object | Shared (frozen) |
| `texture` | `image` (browser decoding) | `ImageBitmap` | Each handle receives `createImageBitmap(primaryCopy)`, closed via `close()` on release; primary copy closes when cache entry is evicted |
| `stream` | `audio` (`decodeAudioData`); `.hca` → `hca-pcm` | `{ sampleRate, channels: Float32Array[], loop? }`, where `loop` is sample position `{ start, end }` (`end` exclusive) | Distinct copy per handle |
| `font` | `font`; with `{ subset }` → `font-subset` | Loaded (`load()`) `FontFace` unmounted from document; `family` formatted as `asset-<first 12 chars of font byte SHA-256>` | Re-decoded per handle |

Supplementary notes:

- `decodeAudioData` resamples to context sample rate; the built-in `audio` decoder targets 48 kHz, converted again by Web Audio to device sample rate during playback.
- Decoded memory footprints are calculated as follows for budgeting and caching: textures as width × height × 4 bytes; PCM as the sum of bytes across all audio channels; bytes by length; other formats by raw file size.
- Font producers must deliver results via `ctx.decode('font', bytes)`, from which the pipeline re-decodes distinct instances for each handle.

### Variants

- **String Variants**: `v` resolves files in the same directory with `@v` inserted before the file extension (`a.png` → `a@2x.png`); falls back to original file if absent from the active source stack.
- **Font Subsets**: `{ subset: "<characters>" }` applies only to `font`; characters are deduplicated, sorted by codepoint, and hashed into cache keys.
- Variant identifiers cannot be empty or contain `/`, and must remain valid VPaths after interpolation.
- When newly loaded packs introduce variant files, affected paths are invalidated immediately and broadcast via notifications.

### Source Stack and Cache Keys

- Only asset packs enter the source stack; pushed and popped on `kernel:on-unit-loaded` / `kernel:on-unit-unloaded`, with later mounts taking precedence.
- Built-in asset packs load immediately after root plugins, resting at the very bottom of the stack.
- Cache Key = Source Pack Stable ID + Version + Resolved File Path + VPath + Variant + Form + Decoder (or Producer) Entry Name and Version.
- If decoders or producers that yielded an entry are swapped, or if decoders utilized by a producer via `decode` are replaced, cached entries are marked stale.

### Invalidation

The following scenarios invalidate affected caches and trigger `asset:on-invalidate`:

- Asset pack mount or unmount;
- A newly mounted pack shadowing an existing path, or introducing a variant file;
- Explicit calls to `asset:invalidate`;
- Changes to Platform address redirection hooks, or active host backend switches (Asset conservatively flushes all caches);
- Changes to implementation slots or mechanism slots.

If invalidation occurs during a read operation, the in-flight result is rejected with `invalidated`, prompting callers to re-acquire; already delivered handles follow notification conventions. Explicit `asset:invalidate` advances the invalidation generation counter even when no cache entry exists, causing pending font subsets and fingerprint digests to recalculate against current sources. Upon receiving `platform:on-asset-url-change`, Asset purges its cache and emits invalidation events for cached paths.

### In-Package Logical Path Redirection

- Stage ① determines candidate sources and invokes `platform:host.resolveAssetUrl` for each `pack` candidate. Since Platform loads after Asset, this service is retrieved lazily via Cordis at invocation.
- Targets may point to any file within any loaded asset pack present in the current resolution snapshot; if the target pack is not in the snapshot, versions mismatch, paths are invalid, or files do not exist, an error `redirect-invalid` is raised.
- Acquisition, existence checks, and fingerprinting utilize identical redirection logic; directory enumeration continues to report physical paths within packages.
- Cache keys use physical targets; unmounting either the source pack or the target pack invalidates associated logical paths.

## Current Implementation Scope

**Completed**:

- Six delivery forms, string variants, `{ subset }`, built-in budget and cache policies, variant producer integration points.
- `meta()` reads `<source_path>.meta.json` from the same package; missing metadata required by `hca-pcm` produces explicit errors rather than heuristic defaults.
- Contract test suites passing in Node and Chromium/Edge; browser decoding tests for `texture` / `font` / `stream` execute strictly within browser targets.
- `hca-pcm`: Decodes full-length HCA v1.3–v3.0 (`ciph` 0 / 1 / 56) with acgcore inside an isolated resident session (sandboxed iframe + Worker), trimming encoder pre-silence and post-padding, and converting loop points to sample positions; parses headers first to evaluate channel counts and sample lengths against budgets, rejecting with `budget` before full decoding if exceeded.
- `font-subset`: Generates font subsets within the same resident session and passes them to the `font` decoder as `FontFace`; accepts only sfnt-packaged single TrueType (`glyf`) and OpenType (`CFF `) fonts, rejecting WOFF / WOFF2 / TTC / `CFF2` as unsupported.

The media Worker session accepts up to 16 concurrent in-flight requests, with an additional queue limit of 64 on the host page; exceeding queue limits rejects only that specific request. Cancellation notifies the Worker, evicting unstarted tasks and discarding late results; external reads dispatched by source adapters cannot be rolled back.

**Incomplete / Limitations**:

- `priority` and `cache` options are accepted by signatures but are not yet functional.
- Subsetting CJK CID fonts preserves subroutines and ancillary tables verbatim, resulting in relatively large subset sizes.
- `hca-pcm` reports `unavailable` when the isolated environment is inaccessible.
- "All assets can be completely substituted by asset packs" across full phase milestones has not yet undergone comprehensive verification.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Asset Pipeline Architecture](/en/architecture/asset)
- [Kernel](/en/plugins/kernel)
- [Platform](/en/plugins/platform)
- [Stage](/en/plugins/stage)
- [Audio](/en/plugins/audio)
