---
title: Package Manifest & Layout
description: pack.json fields, directory layout, three packaging forms, code entry rules, archive hashes, and signature files.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/reference/manifest) as the authoritative reference.
:::

# Package Manifest & Directory Layout Reference

Every unit is manifested by `pack.json`. Manifest parsing performs strictly mechanical verification of schema shapes and value ranges; semantic adjudications such as contract compatibility, target slot positions, policy compliance, signatures, and four-tier classification are delegated to the guard subsystem. Implementation resides in `src/core/kernel/manifest.ts`, with inspection and verification in `src/core/kernel/inspect.ts`.

## Three Packaging Forms

| Form | Typical Use Case | Access Semantics & Constraints |
| :--- | :--- | :--- |
| Directory Tree | Development, local debugging, direct editor outputs | `list()` returns file paths, sizes, and inspectable provenance; `read(path)` reads bytes. Directory enumeration halts at file 100,001; unit packages cap at 100,000 files |
| ZIP Archive | Distribution, downloading, cloud transport | Store and deflate compression only; rejects split archives, ZIP64, encryption, path traversal, absolute paths, duplicated entries, and out-of-bounds content; entries check secure paths even if subsequently skipped; accessed via random-access reader interface |
| Builtin | Embedded data and assets shipped with build artifacts | Embedded file table in the artifact, lowest source priority; built-in packages can only be data packs or asset packs |

All three forms adhere to a unified reader contract; upper layers remain agnostic to packaging format. Under Tauri, directory forms inspect per-file ownership and modification timestamps; large file reads under Tauri are chunked host-side into pieces not exceeding 64 MiB, and size changes during reads are rejected; ZIP records metadata of the outer archive itself without spoofing metadata of internal entries; Web hosts provide accessible modification times without fabricating file ownership.

## Directory Layout

```text
my-pack/
├── pack.json
├── signature.json          # Signature for code units; optional for data/asset units
├── data/
│   └── script/
│       ├── graphs/
│       │   └── example/
│       │       └── arrival.json
│       └── chapters/
│           └── example/
│               └── arrival.json
├── assets/
│   └── example/
│       ├── bg/
│       │   └── street.png
│       └── lang/
│           └── en-US.json
└── code/
    └── main.js             # Sole entry point for code units, bundled single-file ESM
```

A package allows only `pack.json`, `signature.json`, and the three content roots: `data/`, `assets/`, and `code/`. `assets/sui/` is a reserved namespace for security-critical UI; any unit containing files under this prefix will be rejected.

### Data Pack data/ Mapping

A data pack's file path directly dictates its target registry and entry ID:

```text
data/<domain>/<registry_name>/<namespace>/<local_name>.json
  → entry "<namespace>:<local_name>" in registry "<domain>:<registry_name>"
```

For example, `data/script/graphs/example/arrival.json` is written to `script:graphs` with entry ID `example:arrival`; file contents must adhere to:

```json
{
  "value": { "ir": "1.0", "id": "example:arrival", "entry": "start", "nodes": { "start": { "body": [ { "op": "core:end" } ] } }, "edges": [] },
  "strategy": { "/nodes/start": "replace" }, "policy": "public"
}
```

| Field | Required | Description |
| :--- | :---: | :--- |
| `value` | Yes | Entry body payload; script graphs must pass [IR v1](/en/reference/ir-schema) schema validation |
| `strategy` | No | JSON Pointer → `replace` / `merge` / `append`, field-level override strategy |
| `policy` | No | New entries take `closed` or `public` |

Namespaces `core` and `sui` within paths are reserved by the framework; extension units cannot register entries under them. Entries within the same registry layer hierarchically according to load order and are removed en bloc upon unmounting.

### Asset Pack assets/ Mapping

An asset pack's file path constitutes its VPath: `assets/<namespace>/<type>/<path>`. Asset packs provide presentation assets and cannot declare gameplay logic or event bindings. Map visuals belong to asset packs, while map navigation logic belongs to data packs.

Widget skinning provides an audited, constrained entrance: variables, 9-slice definitions, and `controls.json` under `assets/<namespace>/skin/` can adjust appearance, position, size, and local z-index of registered controls; this is not arbitrary CSS injection. Hit-test minimum bounds, focus rings, and tab order are reserved and enforced by the shell. For fields, CSS pixel rules, and rejection criteria, see [Platform Skinning Reference](/en/plugins/platform#skins).

### Screen Defaults & Skin Registration

Both declarations are registered through data pack `data/` mappings, not extra top-level fields in `pack.json`:

| File Example | Target Registry & Body |
| :--- | :--- |
| `data/ui/screen-defaults/example/home.json` | `ui:screen-defaults`; `value` is `{ "screen": "core:home", "impl": "example:home" }` |
| `data/ui/skins/example/theme.json` | `ui:skins`; `value` is `{ "name": "Example Skin", "tokens": "assets/example/skin/tokens.json", "slices": "assets/example/skin/slices.json", "controls": "assets/example/skin/controls.json" }` |

Screen declarations referencing an implementation require that implementation to be registered separately by a code unit. Explicit user selection takes precedence over data pack defaults; declarations resolve to the last loaded entry, falling back to built-in implementations if the specified implementation is unregistered. Skin declarations must provide at least one of `tokens`, `slices`, or `controls`, placing JSON definitions and texture atlases in separate asset packs; data and asset files must never be merged into the same unit.

Built-in default skins are registered via a `ui:skins` entry with local name `default`, applied on first boot when no user preference exists. Reference implementations can be compared against built-in data pack `data/ui/skins/framework/default.json` and `builtin/framework.skins/`, but internal example names must not be treated as mandatory fields for third-party packs.

## Common Fields

| Field | Type | Required | Constraints |
| :--- | :--- | :---: | :--- |
| `format` | number | Yes | Currently must be `1`; any other value emits `LOADER_VERSION_UNSATISFIED` |
| `id` | string | Yes | Stable ID, persistent across versions; matches `[a-z0-9][a-z0-9.-]{2,127}` |
| `version` | string | Yes | Valid semver, e.g., `1.2.0`, `1.2.0-beta.1` |
| `name` | string | Yes | Display name, non-empty |
| `publisher` | string | Yes | Publisher name, non-empty; normalization and confusable detection enforced by guard |
| `kind` | string | Yes | `datapack` / `resourcepack` / `plugin` / `mod` / `bundle` |

`name` and `publisher` are purely presentational fields; security evaluations never rely on human-readable names, anchoring identity strictly to public key fingerprints.

## Unit Fields

| Field | Type | Applicable To | Description |
| :--- | :--- | :--- | :--- |
| `files` | object | All units | Map of Relative Path → `sha256:<64-char lowercase hex>`; covers all files except `pack.json` and `signature.json`; paths must reside under `data/`, `assets/`, or `code/` |
| `ir` | string | Data & Asset packs | Mandatory; declares semver compatibility range, e.g., `^1`. Contrasts with in-graph `ir` which denotes exact document version |
| `entry` | string | Code units | Mandatory; relative path pointing inside `code/` |
| `targets` | string[] | All units | Declared compatible contract ranges; every entry must match root plugin contracts in RPM |
| `caps` | array | All units | `{ name, optional? }`; capability names follow `caps:...`; missing required cap rejects, missing optional cap emits degradation notice |
| `budget` | object | Mandatory for Code | Can declare `archiveBytes`, `fileCount`, `fileBytes`, `ratio`, must be positive numbers; cannot exceed default framework limits |
| `registers` | array | Code units | `{ slot, name, formats? }`; `formats` is allowed only for `translate:codec@1` entries, requiring a non-empty deduplicated array; when slot is `script:presentation@1`, implementation name corresponds to instruction name |
| `writes` | object | Code units | `{ hooks, intercepts, isolateProvides, invokes? }`, write edges defaulting to empty arrays; optional `invokes` declares controlled service/method calls |
| `persistence` | string | Mandatory for Code | `none` / `closed` / `public`; missing declaration is rejected by guard with `GUARD_PERSISTENCE_UNDECLARED` |
| `flagNamespaces` | string[] | Optional | Flag namespaces owned by unit, must not duplicate; `core` and `sui` reserved; only one loaded unit per namespace |

Fields under `writes`:

| Field | Shape | Meaning |
| :--- | :--- | :--- |
| `hooks` | `[{ slot, phase }]` | Mounts hook on mechanism slot; `phase` takes `before` / `after` / `replace` (independently scoped if `phasePolicies` declared) |
| `intercepts` | string[] | Mutates resolved config of target service |
| `isolateProvides` | string[] | Supplies replacement service implementation inside isolate scope |
| `invokes` | string[] (optional) | Pre-declares controlled service or method calls (`<service>` or `<service>#<method>`); does not change `Plugin` classification |

If at least one write edge exists among `hooks`, `intercepts`, or `isolateProvides`, the code unit is classified as a Mod; declarations with only `invokes` remain Plugins. Declared `kind` in the manifest must match the computed classification, or load fails with `GUARD_CLASSIFICATION_MISMATCH`.

`targets` imposes additional requirements on Mods: every large plugin owning a target affected by `hooks`, `intercepts`, or `isolateProvides` must have an explicit contract range listed under `targets`.

## Code Entry Rules

The entry point of a code unit is a **bundled single-file ESM**:

- `code/` must contain strictly the single file referenced by manifest `entry`; extra files or entry paths absent from `files` emit `LOADER_MANIFEST_INVALID`.
- Relative module `import` statements across files within the package are not provided; both Web and host runtimes stage only the entry point, requiring authors to bundle dependencies ahead of time.
- Entry module must export an `apply` function, invoked by the loader with a pruned `ctx`.
- Units cannot register new services in the public namespace; all capabilities must be exposed via implementation positions or registries.

Slot targets in `registers` must be implementation positions declared by the RPM (`kind=registry` in RPM, e.g., `script:presentation@1`). Implementation names must be unique within the same slot; duplicate registration emits `GUARD_SLOT_NAME_TAKEN`. Plugins registering `translate:codec@1` are adjudicated as isolated execution: the entry executes strictly inside a dedicated Web Worker, with zero code executed in the main realm; such registrations must declare non-empty `formats`.

## Distribution Bundles

A distribution bundle root `pack.json` specifies `kind: "bundle"` and lists its child `units`:

```json
{
  "format": 1,
  "id": "example.bundle",
  "version": "1.0.0",
  "name": "Example Distribution Bundle",
  "publisher": "Example",
  "kind": "bundle",
  "units": ["story", "assets"]
}
```

| Rule | Description |
| :--- | :--- |
| Root Directory Content | Allows only `pack.json` and subdirectories listed in `units` |
| Sub-Units | Each subdirectory contains its own `pack.json`, evaluated and resolved independently |
| Nesting | Distribution bundles cannot nest other distribution bundles |
| Duplication | `units` must be non-empty, unique, and reference safe relative directory paths |
| Mixing | Mixing data and asset roots within the same unit is strictly rejected; must be split into distinct sub-units |

A bundle is merely a convenient loading unit; it does not aggregate sub-units into a single verdict. Rejection of one sub-unit does not prevent evaluation of others.

## Archive Hash

Archive hashes are utilized for unsigned unit approvals and built-in package registrations, computed across **all files of the unit**:

1. Calculate SHA-256 for each file to produce a map of `Relative Path → sha256:<hex>`; includes `pack.json` and `signature.json`.
2. Apply JSON Canonicalization Scheme (JCS) normalization to the map.
3. Compute SHA-256 over the normalized UTF-8 byte stream.

File modification timestamps, ownership attributes, and repacking utilities do not influence this hash; directory trees, ZIP archives, and embedded packages yield identical hashes for identical file contents. Re-packaging without content modifications will not invalidate previous user approvals for unsigned units.

## Signature File

`signature.json` is a distinct standalone file, not a field within `pack.json`:

```json
{
  "alg": "ml-dsa-65",
  "publicKey": "<Base64 of 1952 raw public key bytes>",
  "signature": "<Base64 of 3309 signature bytes>"
}
```

This format targets clients with post-quantum verification. Clients that only support Ed25519 need a trusted upgrade before loading newly signed packages. Historical Ed25519 packages can still be verified.

| Use | `alg` | Raw public key bytes | Raw signature bytes |
| :--- | :--- | ---: | ---: |
| Daily publication | `ml-dsa-65` | 1952 | 3309 |
| Offline fallback | `slh-dsa-sha2-192s` | 48 | 16224 |

Run these commands from the source repository root with a Node.js build that supports the selected algorithm (verified with Node.js 26.14). Generate the publisher key once at a new path outside the repository and keep it for subsequent releases. To encrypt the key, supply the same `ADV_ROOT_KEY_PASSPHRASE` environment variable for generation and signing. To create an offline fallback key, add `--alg slh-dsa-sha2-192s` to the generation command and choose a separate key path.

```sh
node tools/root-keys.mjs publisher-keygen --private ../publisher.key
node tools/root-keys.mjs sign-pack --private ../publisher.key --manifest unit/pack.json --out unit/signature.json
```

Replace `unit/` with your unit directory. The signing command selects the algorithm from the private key and requires a new output file.

| Rule | Description |
| :--- | :--- |
| Fields | Allows strictly these three fields; extra or missing fields treat signature as invalid |
| Signing Target | Sign the UTF-8 bytes of the entire parsed `pack.json` after RFC 8785 JCS canonicalization. Its `files` table binds each content file by SHA-256 |
| State | Present signature failing verification emits `GUARD_SIGNATURE_INVALID`, never conflated with "unsigned" |
| Scope | Release builds mandate signatures on code units; data and asset packs do not require signatures |
| Unsigned Units | Initial load requires explicit user approval; archive hash changes require re-approval displaying per-file diffs |

Verification failure, unsigned status, and valid signatures from unlisted publishers represent three distinct states. For evaluation and user adjudication workflows, see [Trust & Signatures](/en/concepts/trust).

## Validation & Loading Boundaries

| Check | Failure Code |
| :--- | :--- |
| JSON syntax error, missing fields, invalid paths, malformed hashes, multiple code entry files | `LOADER_MANIFEST_INVALID` |
| `format` not a supported version | `LOADER_VERSION_UNSATISFIED` |
| Signature exists but fails verification, or content altered post-verification | `GUARD_SIGNATURE_INVALID` (`LOADER_MANIFEST_INVALID` for unsigned units) |
| Exceeding package budgets or script IR budgets | `GUARD_BUDGET_EXCEEDED` |
| Declared as data unit but contains code, write edges, or capability requests | `GUARD_CLASSIFICATION_MISMATCH` |
| Writing to undeclared registries or implementation slots | `GUARD_SLOT_UNDECLARED` |

Default budget ceilings: single archive 1 GiB, 100,000 files, 100,000 directories, path segment depth max 256, single file 256 MiB, decompression ratio 100:1. Units can declare stricter limits, but cannot exceed framework ceilings. Translation archive ingestion enforces an additional 256 MiB ceiling on individual compressed entries, billing input budgets against the larger of compressed vs. decompressed bytes.

**Outputs are never automatically loaded.** Directories emitted by translators or authoring tools remain purely external files. Users must select them individually for loading, after which they traverse the complete admission pipeline: manifest parsing, signature verification, admission evaluation, and post-load verification. Writing outputs confers zero trust and mutates no existing units.

Related pages: [Packages & Structure](/en/concepts/packaging), [Script IR v1 Schema](/en/reference/ir-schema), [Error Reason Codes](/en/reference/error-codes), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Translation Layer](/en/plugins/translate).
