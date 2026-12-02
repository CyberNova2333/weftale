---
title: Root Plugin Manifest (RPM)
description: How the RPM is generated from source, fields it contains, boot and Tauri handshake verification, hot-update boundaries, and N-1 compatibility windows.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/rpm) as the authoritative reference.
:::

# Root Plugin Manifest (RPM)

The Root Plugin Manifest (RPM) is an immutable manifest generated from source code by build scripts and embedded into build artifacts. It answers two foundational questions: **which Large Plugins exist within this build**, and **what is the cryptographic code identity of each Large Plugin**.

> Framework = Compile-time pinned root skeleton (RPM) + Runtime-swappable four unit tiers.

Related pages: [Architecture Overview](/en/architecture/), [Large & Small Plugins](/en/architecture/large-plugins), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Error Reason Codes](/en/reference/error-codes).

## Generation Pipeline

<DiagramFrame
  src="/diagrams/rpm-pipeline.html"
  title="Weftale Root Plugin Manifest (RPM) Build Pipeline (Interactive Dynamic Diagram)"
  aspect="720 / 652"
  new-tab-label="Open in Fullscreen ↗"
/>

1. The build plugin scans `src/core/` directories; every directory must contain `contract.ts` and `index.ts`, failing the build if either is missing.
2. `contract.ts` must be a pure literal `defineContract` declaration. The build plugin evaluates declarations to verify that `id` matches directory names, validating naming and policies for services, slots, and registries; Kernel is a mandatory root plugin.
3. Each root plugin entrypoint is bundled as an isolated build input, emitted deterministically as `core/<id>.js`. Entrypoint modules preserve exports including `apply`, `name`, `inject`, and `contract`.
4. `entryHash` computes the SHA-256 digest over the raw emitted JavaScript bytes of the entrypoint. It represents **cryptographic code identity**, not a semver version.
5. `manifestHash` computes the SHA-256 digest over the JCS-canonicalized representation of the RPM with `manifestHash` omitted.
6. During build, `boot` compiles initially with an equal-length placeholder string; upon RPM generation, the real hash is backfilled. Missing placeholders or accidental occurrences inside root plugin bundles abort the build to prevent circular hash dependencies.
7. Build artifacts emit both `rpm.json` and the Script IR JSON Schema; Tauri builds read `rpm.json` and the boot module to generate compiled Rust constants.
8. `buildId` follows `YYYY.MM.DD-<short-git-hash>`; uncommitted workspace changes append `-dirty`, which immediately fails release builds.
9. Release builds scan for debug flags, aborting on hits; missing root public keys abort builds as "release unready."

The development server is treated as a **debug channel build**: each request recalculates the RPM dynamically based on active entrypoint module texts served by Vite, exposed at `/rpm.json`. Source mutations in root plugins or built-in packages invalidate constants and trigger full-page reloads, ensuring browser hashes stay identical to served module bytes.

## Build Targets

| Target | Entrypoint | Root Plugin Set |
| :--- | :--- | :--- |
| runtime | `index.html` | Excludes Author |
| editor | `editor.html`, emitted to `dist-editor/` | Includes Author |

Both targets generate manifests from the identical core codebase, differing only in the registered root plugin set. Author enters the editor target only, never registered in the runtime manifest.

## Manifest Fields

| Field | Shape | Purpose |
| :--- | :--- | :--- |
| `buildId` | string | Unique framework build identifier; verified during Tauri handshake |
| `buildChannel` | `release` / `debug` | Injected at compile time, determining available capabilities; not a runtime environment variable |
| `rootPlugins[]` | `{ id, contract, entryHash }` | Root plugin set; contract is compatibility guarantee, entry hash is code identity |
| `services[]` | `{ owner, id, policy, writePolicies?, invokePolicy?, methods? }` | Outward services and fine-grained policies governing `intercept`, isolate-domain `provide`, method read/write/admin access, and async `ask-on-use` gating |
| `slots[]` | `{ owner, id, policy, kind, phasePolicies?, deprecated?, replacedBy?, deprecatedSince?, decodePath?, isolatedOnly?, exclusiveUnit?, selectPolicy? }` | Whitelist of implementation positions and mechanism slots; `kind` is `registry` or `mechanism`, optionally carrying phase, deprecation retention, decode-path, isolation, and exclusivity metadata |
| `registries[]` | `{ owner, id, policy, overridePolicy?, protectedNamespaces? }` | Registries accepting data pack writes; `policy` defines default for new entries, optionally declaring override policy and protected namespace prefixes |
| `builtinPacks[]` | `{ id, archiveHash }` | Built-in packages distributed with the build and their archive hashes |
| `manifestHash` | `sha256:...` | Holistic digest covering all fields except itself |

**Contract versions are commitments; entry hashes are identities. Both are mandatory.** A version alone cannot detect entrypoint tampering; a hash alone cannot express compatibility windows.

## Boot Verification

At startup, `src/boot/main.ts` executes the following sequence sharing an overall 60-second timeout; any mismatch or timeout aborts startup, mounting zero root plugins:

1. Reads `rpm.json` via `no-store`, executing strict schema validation. The field set must match exhaustively; unrecognized fields cause rejection.
2. Verifies that `buildChannel` matches compile-time constants.
3. Verifies that `manifestHash` equals both embedded `MANIFEST_HASH` constants and the recomputed digest.
4. Locates `kernel` in `rootPlugins`, reads Kernel entrypoint bytes, calculates SHA-256, and compares it against `entryHash`.
5. Imports Kernel, handing it loaders and byte readers for remaining root plugins; Kernel uses the identical `judge` routine as standard units to evaluate root plugins, verifying contracts and entry hashes.
6. Once root plugins are ready, mounts built-in packages according to `builtinPacks`. Built-in packages must match RPM-declared IDs and archive hashes, restricted strictly to Data Packs and Asset Packs; mismatches abort startup.
7. Failure at any step dismantles established trust page channels, mounted root plugins, and Kernel fibers; timeouts fail with `GUARD_INDETERMINATE`, tearing down resources in reverse order and halting in a rejected state.

Kernel entrypoint discrepancies report `GUARD_ROOT_ENTRY_MISMATCH`; manifest or channel discrepancies report `GUARD_RPM_HASH_MISMATCH`; malformed structures or missing references report `GUARD_INDETERMINATE`. For full definitions, see [Error Reason Codes](/en/reference/error-codes).

## Tauri Handshake

The Tauri host never trusts self-attested identities from the web runtime. During compilation, `src-tauri/build.rs` reads `dist/rpm.json` and the boot module referenced by `dist/index.html`, generating the following Rust constants:

| Constant | Source |
| :--- | :--- |
| `BUILD_CHANNEL` | `rpm.json`; must match Cargo feature `debug-channel`, aborting compilation otherwise |
| `BUILD_ID` | `rpm.json` |
| `MANIFEST_HASH` | `rpm.json` |
| `RPM_SHA256` | SHA-256 digest of `rpm.json` file bytes |
| `BOOT_PATH`, `BOOT_SHA256` | Boot module referenced by `type="module"` in entry HTML and its byte hash |

At startup, boot reports `buildId` and `manifestHash` through the host startup handshake interface. The host checks internal startup self-test results alongside both values; any discrepancy marks the handshake as failed and **shuts down all native IPC routes**. Subsequent calls are treated as unknown commands without echoing internal diffs.

This constitutes a genuine host-side security boundary: the web runtime cannot acquire native routes by rewriting its own constants. Pure browser builds lack this native chain, with capabilities provided directly by the browser host.

## Hot-Update Boundaries

**Hot updates are strictly restricted to the four mutable unit tiers: Small Plugins, Data Packs, Asset Packs, and Mods. Large Plugins and the RPM can never be hot-updated.**

| Modification | Hot-Updatable? | Proper Distribution Pathway |
| :--- | :---: | :--- |
| Adding or swapping an implementation position entry | Yes | Release a Small Plugin |
| Adding scenarios, rules, or presentation assets | Yes | Release a Data Pack or Asset Pack |
| Rewriting mechanism slots or service behavior | Yes | Release a Mod |
| Modifying Large Plugin internal logic or contracts | No | Recompile, regenerate RPM, release new application build |
| Modifying `rpm.json`, root entrypoints, or manifest fields | No | Recompile, release new application build |

Third parties cannot introduce new Large Plugins independently. Adding substantial subsystems requires forking the repository, introducing modules, regenerating the RPM, and releasing a new application build; the cost is that the fork's `slots` deviate from upstream, diminishing ecosystem Mod compatibility.

The RPM protects **compliant extensions**: they cannot register anchor points outside permitted extension points, making structural overreach mechanically verifiable. It does not prevent users from modifying local binaries on their own machines, nor does it block non-compliant code from injecting arbitrary code; this is a process constraint, not a sandbox.

## Version Compatibility Window

The framework guarantees **N-1 compatibility**.

| Identifier | Rule |
| --- | --- |
| V1 | Units declaring `^N` contracts run on framework versions N and N+1; framework N+2 ceases accepting `^N` |
| V2 | The contract compatibility window accepted by the guard is `[current-1, current]` |
| V3 | Implementation positions may be added but cannot be removed directly. Deprecation requires a full release cycle: positions remain registerable while marked `deprecated`, and removal is allowed only in a later major version after the retention period |
| V4 | Data Packs and Asset Packs must declare `ir: ^N` |
| V5 | Legacy editors cannot open Data Packs written for newer IR versions; they must display explicit errors rather than silently degrading |

Once an implementation position identifier is published or referenced by any released unit, it cannot be directly renamed or deleted; the deprecation retention window must be honored. Contracts may mark an implementation position with `deprecated: true` alongside optional `replacedBy` (verified at build time against all root contracts to exist and point to a distinct non-deprecated position) and `deprecatedSince`; these metadata flow into the RPM and `manifestHash`. During the deprecation retention window, registrations and user selections proceed without rejection while recording a non-blocking `AUDIT_DEPRECATED_SLOT` audit entry in `guard:report` and emitting a migration warning. The sole exception allowing direct renaming is an **unreleased implementation position never referenced by any published unit** on mainline branches. The initial version must design implementation positions comprehensively, because deleting is far more expensive than adding.

Contract strings follow `<plugin>@<major>`, e.g., `scriptplay@1`. Every item declared in a unit's `targets` must match a root plugin contract in the RPM, rejecting loading otherwise.

## The RPM as Three Authoritative Baselines

| Purpose | Source Baseline in RPM |
| :--- | :--- |
| Admission Gatekeeper | `slots`, `services`, `rootPlugins` |
| Audit Reference | `slots` and `services`, utilized for boundary violation audits |
| Mod Compatibility Engine | `rootPlugins[].contract` |

All three purposes derive from the exact same build artifact. Handcrafted manifests inevitably drift, and a drifting manifest is more dangerous than none at all; hence, **authoring manifests by hand is strictly forbidden**.

## Frequently Asked Questions

| Question | Answer |
| :--- | :--- |
| Can I manually edit `rpm.json` to add a Large Plugin? | No. Boot verification rejects tampered manifests; Tauri additionally compiles hashes into native constants |
| Why require contract versions alongside entry hashes? | Hashes prove "it is this exact code"; contract versions express "which units it remains compatible with" |
| Why do Web and Tauri share the identical manifest? | Both runtimes compile from the same core codebase; host adaptations do not alter the root plugin set |
| Does swapping an implementation require regenerating the RPM? | No. Implementation position entries are runtime-mutable units; Large Plugin structures remain unchanged |
| Does the RPM prevent malicious code? | No. It enforces load-time and declarative constraints; it is not a technical sandbox, nor does it evaluate malicious intent |

## Related Pages

- [Architecture Overview](/en/architecture/)
- [Large & Small Plugins](/en/architecture/large-plugins)
- [Loading Pipeline & Guard](/en/architecture/loader-guard)
- [Web & Tauri Platforms](/en/architecture/platform)
- [Error Reason Codes](/en/reference/error-codes)
- [Package Manifest](/en/reference/manifest)
- [Large Plugins Summary](/en/plugins/)
