---
title: Packages & Structure
description: Directory, ZIP, and built-in package forms, pack.json manifest fields, data/ and assets/ layouts, single-file ESM entrypoints, and signatures vs. archive hashes.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/packaging) as the authoritative reference.
:::

# Packages & Structure

A loadable package comprises three components: a root `pack.json`, tier-specific content directories, and an optional `signature.json`. Packages may exist as directories, ZIP archives, or embedded built-in assets bundled with the build artifact; all three forms adhere to the exact same reader contract, making the format transparent to the loader.

Package structure is not an incidental formatting detail; it carries tier determinations, dependencies, capability requests, write edges, and implementation position registrations. Whether a package successfully loads depends primarily on whether these declarations faithfully match physical contents.

## Three Package Forms

| Form | Underlying Shape | Description |
| :--- | :--- | :--- |
| `directory` | `list()` returns file tree, `read(path)` streams bytes | Records owner and modification timestamps per file; empty if undetermined, avoiding guessing writers |
| `zip` | `{ size, read(offset, length) }` random access | Accepts Store and Deflate algorithms only; rejects multi-part, ZIP64, encryption, path traversal, duplicate names, and out-of-bounds contents |
| `builtin` | `{ files: Record<relativePath, Uint8Array> }` | Distributed with build artifacts, verified under the identical reader contract |

All three forms return the unified reader interface: `form`, `files()`, `read(path)`, and optional `sourceInfo()`. Higher layers do not branch on "is this a directory or a ZIP."

## Distribution Bundles & Chapter Packs

A Distribution Bundle is a composite packaging unit containing zero or more sub-units. Its root `pack.json` contains only common metadata fields, `kind: "bundle"`, and a `units` array.

```text
chapter-01/
├─ pack.json                    # kind: bundle, units: ["story", "art"]
├─ story/
│  ├─ pack.json                 # kind: datapack
│  └─ data/script/chapters/ch01/opening.json
└─ art/
   ├─ pack.json                 # kind: resourcepack
   └─ assets/bg/classroom.png
```

Bundle rules:

| Rule | Specification |
| :--- | :--- |
| Allowed Root Contents | `pack.json` and child unit directories enumerated in `units` |
| Sub-unit Manifests | Mandatory; each child unit directory root contains its own `pack.json` |
| Nested Bundles | Prohibited; `kind: "bundle"` may not appear recursively inside a bundle |
| Evaluation Rules | Each unit is evaluated, loaded, and unloaded independently |
| Chapter Pack Definition | A distribution bundle containing strictly codeless units; bundling plugins or mods invalidates chapter pack status |

Packaging multiple units into a single distribution bundle does not merge their tiers or share their write edge declarations. Each unit is inspected strictly according to its own contents and manifest.

## Common Manifest Fields

| Field | Applicability | Meaning |
| :--- | :--- | :--- |
| `format` | All | Manifest schema version, currently `1` |
| `id` | All | Stable identifier, starting with lowercase alphanumeric, allows dots and hyphens |
| `version` | All | Semantic versioning string |
| `name` | All | Display name |
| `publisher` | All | Publisher name |
| `kind` | All | `datapack`, `resourcepack`, `plugin`, `mod`, or `bundle` |
| `targets` | Units | Pinned Large Plugin contract versions, e.g., `scriptplay@1` |
| `caps` | Code units | Capability requests; `optional: true` indicates graceful degradation upon absence; must be empty for data and asset packs |
| `files` | Units | Map of relative paths to `sha256:` digests |
| `ir` | Data/Asset packs | Script IR version range, e.g., `^1` |
| `entry` | Code units | Single ESM entrypoint path under `code/` |
| `persistence` | Code units | Cleanability guarantee: `none`, `closed`, or `public`; missing value causes rejection |
| `flagNamespaces` | Optional | Namespaces of flags owned and mutated by this package |
| `budget` | Code units | Budgets for archive size, file count, single file size, and decompression ratio |
| `registers` | Code units | Implementation position registrations `{ slot, name }`; must be empty for data and asset packs |
| `writes` | Code units | Write edges: `hooks`, `intercepts`, `isolateProvides` |

`files` covers content files only, **excluding** `pack.json` and `signature.json`. Undeclared files, missing entries, or hash mismatches invalidate the manifest.

For complete field specifications, validation constraints, and schema rules, see [Package Manifest](/en/reference/manifest).

## Directory Layouts

Unit roots permit only three categories of content directories:

| Directory | Permitted In | Purpose |
| :--- | :--- | :--- |
| `data/` | Data Packs | Writes entries into registries |
| `assets/` | Asset Packs | Overrides existing virtual asset paths |
| `code/` | Plugins, Mods | Contains single-file bundled ESM |

This is an uncompromised structural boundary: a Data Pack containing `assets/`, an Asset Pack containing `data/`, or a codeless unit containing `code/` will be rejected with `GUARD_CLASSIFICATION_MISMATCH`. A package cannot simultaneously be a Data Pack and an Asset Pack; if both are required, bundle them as two distinct units under a single distribution bundle.

### Data Packs: data/ Layout

The path of a data entry dictates which registry and entry key it populates:

```text
data/<domain>/<registryName>/<namespace>/<localName>.json
  -> registry  "<domain>:<registryName>"
  -> entry     "<namespace>:<localName>"
```

For example:

```text
data/script/chapters/prologue/opening.json
  -> registry  "script:chapters"
  -> entry     "prologue:opening"
```

Data entry files declare three fields:

```json
{
  "value": { "nodes": [] },
  "strategy": { "/nodes": "append" },
  "policy": "public"
}
```

| Field | Required | Description |
| :--- | :---: | :--- |
| `value` | Yes | Entry payload, validated by the owning registry's schema |
| `strategy` | No | JSON Pointer mapping to override mode: `replace`, `merge`, `append` |
| `policy` | No | Entry's own openness, strictly `closed` or `public`; inherits registry policy if omitted |

Key override principles:

- Omitted `strategy` defaults to root-level `replace`.
- `merge` merges objects only, forbidding `null` to delete fields.
- `append` is applicable strictly to arrays.
- Existing `closed` entries reject overrides; overriding cannot alter the target entry's policy.
- `core` and `sui` are reserved namespaces; extensions cannot create entries within them.

Data packs layer incrementally in load order; uninstallation drops the entire layer and recomputes the effective values of subsequent entries.

### Asset Packs: assets/ Layout

Asset packs override existing presentation assets via virtual paths:

```text
assets/<namespace>/bg/classroom.png
assets/<namespace>/audio/bgm/theme.ogg
assets/<namespace>/lang/zh-CN.json
```

Asset overrides operate via **path-level complete replacement**, never performing field-level merging. Standard asset overrides introduce no executable code or interactive behavior. Registered UI skins may adjust whitelisted control coordinates, dimensions, z-indices, and visual styling via `assets/<ns>/skin/controls.json`, validated, clamped to boundaries, and hit-tested by the framework; they cannot alter event bindings, keyboard focus navigation, or security-critical UI surfaces. Attribute inheritance across controls is handled by the skin engine without altering the path-level replacement rule. See [Platform Skin Reference](/en/plugins/platform).

`assets/sui/` is a reserved namespace (case-insensitive) for security-critical UI. Any unit containing files under this path is rejected outright, including asset packs.

## Code Units: code/ Requires Exactly One Entrypoint

```text
plugin-example/
├─ pack.json
├─ signature.json
└─ code/
   └─ index.js
```

`code/` must contain exactly one file whose path matches the manifest `entry`. This file must be a **pre-bundled, single-file ESM module**:

- Relative `import` between files within the package is unsupported; units must bundle dependencies prior to packaging;
- The host stages only the single entrypoint file, never mounting the entire `code/` directory as a module tree;
- Extraneous files, entrypoints missing from `files`, or entrypoints outside `code/` are rejected with `LOADER_MANIFEST_INVALID`.

Code units must also declare `persistence` and `budget`. The former specifies whether it writes persistent data and whether it can be cleaned; the latter caps archive size and decompressed memory usage.

## Signatures vs. Archive Hashes

| Item | Scope | Purpose |
| :--- | :--- | :--- |
| `signature.json` | Normalized canonical form of `pack.json` | Proves manifest (including `files` digest table) was signed by the private key holder |
| `files` Table | All content files excluding `pack.json` and `signature.json` | Cryptographically binds every content file to the manifest |
| Archive Hash | Paths and SHA-256 digest table of all files (including `pack.json` and `signature.json`) | Uniquely identifies the whole package; file timestamps and compression settings excluded |

`signature.json` resides at the unit root with the structure `{ alg, publicKey, signature }`, using `ml-dsa-65` for daily publication or `slh-dsa-sha2-192s` for offline fallback. The verification pipeline enforces their cryptographic relationship:

1. Verifies the signature over the JCS-canonicalized UTF-8 bytes of the entire `pack.json` using the public key;
2. Verifies that `files` comprehensively covers all content files, and each digest matches actual file bytes;
3. A unit is evaluated as "signature valid" if and only if the signature verifies and the file table matches exhaustively.

Signatures do not stamp individual files; they sign the composite tuple of "manifest + file table," where the file table binds each content asset. The archive hash represents an independent identity layer: digesting the normalized table of all files, signatures, and manifests to identify the entire package deterministically across repackaging and timestamp changes.

Common verification failures:

| Scenario | Result |
| :--- | :--- |
| `signature.json` exists but cannot parse or fails verification | `GUARD_SIGNATURE_INVALID` |
| Signature is valid, but file contents mismatch `files` table | `GUARD_SIGNATURE_INVALID` |
| Unsigned, and contents mismatch `files` table | `LOADER_MANIFEST_INVALID` |
| Code unit is unsigned in release build | `GUARD_UNSIGNED_IN_RELEASE` |
| Publisher key has been revoked | `GUARD_PUBLISHER_REVOKED` |

Verified readers do not cache raw bytes indefinitely: bytes are defensively copied and verified against private hash snapshots prior to delivery. If files mutate after verification, signed units report `GUARD_SIGNATURE_INVALID` while unsigned units report `LOADER_MANIFEST_INVALID`.

## Reading, Budgets, and Artifacts

Readers enforce resource budgets during directory enumeration: file counts, directory counts, individual file sizes, total volume, and path depth exceeding limits fail with `GUARD_BUDGET_EXCEEDED`. Directory sources fail during enumeration rather than reading full contents into memory; ZIP entries must pass in-package path security checks even if subsequently skipped. Archive decoding also checks compressed vs. decompressed entry limits, billing the higher of read or extracted bytes against the input budget.

Tauri directory reads chunk payloads on the host side via `offset` / `length` up to 64 MiB per chunk; frontend reassembly verifies that file sizes remained invariant during streaming, rejecting anomalies immediately. This chunking controls host transmission peaks without altering the high-level `PackReader.read(path)` contract.

Artifacts produced by translation or external build pipelines **do not automatically appear in the active loaded list**. They are simply compliant files on disk:

1. Artifacts are staged into a standard directory layout with their own generated `pack.json`;
2. They must pass standard loader entrypoints and verification anew, inheriting no synthetic trust from generation;
3. Unsigned artifacts remain treated as unsigned units requiring explicit user approval; signatures are never synthesized, and guards are never bypassed. Distributing artifacts as ZIP archives follows the exact same verification pipeline.

## Common Misconceptions

::: warning Common Misconceptions
- **"Directory packages can omit `pack.json`."** All three forms require `pack.json` at the root; reader contracts do not relax based on format.
- **"Code units can bundle a nested `node_modules` directory."** `code/` permits exactly one bundled ESM file; relative imports are not resolved by the host.
- **"Signatures only cover the entrypoint file."** Signatures sign `pack.json`, which binds the cryptographic digest of every content file.
- **"Archive hashes change when file modification timestamps change."** Archive hashes digest normalized relative paths and content hashes only, ignoring timestamps or compression levels.
- **"Translation artifacts load automatically upon generation."** Artifacts must undergo the complete loading and verification pipeline.
- **"A package can contain both `data/` and `assets/`."** This causes a classification mismatch rejection; split them into two distinct units within a distribution bundle.
:::

## Related Pages

- Why data and asset packs cannot contain code: [Four-Tier Extension Model](/en/concepts/four-tiers).
- How write edge declarations are verified: [Policy & Write Edges](/en/concepts/policy-and-writes).
- Complete field and validation rules: [Package Manifest](/en/reference/manifest).
- Asset overriding pipeline: [Asset Pipeline](/en/architecture/asset).
- Error reason codes: [Error Reason Codes](/en/reference/error-codes).
- Translation artifact generation and isolation: [Translate](/en/plugins/translate), [Isolated Execution](/en/architecture/isolation).
