---
title: Architecture Overview
description: Layering from boot to Kernel, Large Plugins and Small Plugins, cross-cutting concerns, source tree map, and recommended reading paths.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/index) as the authoritative reference.
:::

# Architecture Overview

Weftale's architecture can be summarized in a single sentence: **a compile-time pinned root skeleton, augmented by runtime-swappable extension units**. The root skeleton is immutable, determined by the Root Plugin Manifest (RPM); runtime loading is restricted exclusively to Small Plugins, Data Packs, Asset Packs, and Mods. Once this boundary is understood, all downstream mechanisms follow as natural corollaries.

Related pages: [Large & Small Plugins](/en/architecture/large-plugins), [Root Plugin Manifest (RPM)](/en/architecture/rpm), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Large Plugins Summary](/en/plugins/).

## Layering Overview

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Four-Tier Architecture Panorama (Interactive Diagram: Pan / Zoom / Inspect)
    </span>
    <a href="/diagrams/four-tiers-architecture.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/four-tiers-architecture.html" width="100%" height="520px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

Host differences do not lie across this main spine; rather, they are detected by the boot layer and injected:

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Host Environment Dual-Track Routing Architecture (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/host-architecture.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/host-architecture.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

There are 16 Large Plugins by design; currently **15 have concrete `contract.ts` implementations**: Kernel, Asset, ScriptPlay, Stage, Audio, Text, Save, Translate, Explore, Collection, and Extra are completed; Platform, Battle, Author, and Growth are in development. Among them, Author enters the RPM for the `editor` target only (15 root plugins), while the `runtime` target registers the other 14; only Online remains planned without entering the RPM. For individual contracts, see [Large Plugins Summary](/en/plugins/).

## Layer Responsibilities

| Layer | Code Location | Responsibility | Anti-patterns (What NOT to do) |
| :--- | :--- | :--- | :--- |
| Boot Layer | `src/boot/main.ts`, `src/boot/trust.ts` | Verify artifacts, import Kernel, select host, inject trust bindings and control plane | Must not host business logic; never becomes an extensible unit |
| Kernel | `src/core/kernel/` | Load/unload units, admission checks, contract & version solving, capability injection, read-only audit reports | Provides no domain business logic; never exposes "accept arbitrary code and mount" APIs |
| Large Plugins | `src/core/<id>/` | Provide functional subsystems; declare services, mechanism slots, implementation positions, and registries | Never `import` each other; never leak internal child plugins to third parties |
| Small Plugins | Package `code/` entrypoint | Register implementations in positions, subscribe to notifications, read-only queries | Never declare new implementation positions; never bypass loader to mount subtrees |
| Host Implementations | `src/host/web/`, `src/host/tauri/`, `src-tauri/` | Provide filesystem, networking, storage, native bindings, and trust store bindings | Never leak host-specific concepts into core layers |

::: warning Runtime Environment Constraints on Core Layers
`src/core/` and `src/shared/` rely exclusively on standard browser capabilities, **never importing Tauri or Node APIs, branching on environment detection, or using compile-time feature flags**. Environment detection is isolated entirely within `src/boot/`. Capabilities unsupported by a host truthfully report "unsupported" without emulation or spoofing.
:::

## Boot Sequence

1. The boot layer reads `rpm.json` via `no-store`, validating schema shape first; unrecoginzed fields trigger immediate rejection.
2. Verifies that `buildChannel` matches compile-time constants, and that `manifestHash` matches embedded constants and recomputed hashes.
3. Reads Kernel entrypoint bytes, calculates SHA-256, and compares it against `kernel.entryHash` in the RPM; mismatches abort startup.
4. Imports Kernel, which uses the identical guard pipeline to evaluate the remaining root plugins; contract version or entry hash mismatches abort startup.
5. Selects host. Under Tauri, executes a startup handshake reporting `buildId` and `manifestHash`; discrepancies shut down all native routes.
6. Once root plugins are ready, loads built-in packages according to the RPM, transferring the control plane to the built-in shell; the control plane is never registered into `ctx`.

For verification details, see [Root Plugin Manifest (RPM)](/en/architecture/rpm); for evaluation and rejection specifics, see [Loading Pipeline & Guard](/en/architecture/loader-guard).

## Cross-Cutting Concerns

| Concern | Primary Location | Purpose |
| :--- | :--- | :--- |
| Contract Versioning | `contract.ts`, `src/shared/contract.ts` | Declare compatibility guarantees; guard accepts `[current-1, current]` |
| Policy & Write Edges | `src/shared/slots.ts`, `src/core/kernel/loader.ts` | Govern who can write, where they attach, and how uninstalls revert |
| Admission Checks | `src/core/kernel/guard/judge.ts` | Pure function three-state verdict: allow, reject, pending user decision |
| Mechanical Audits | `src/core/kernel/inspect.ts`, `manifest.ts` | Manifest schema, file tables, archive hashes, signature facts |
| Trust & Signatures | `src/host/*/trust-store.ts`, `src/shared/trust-types.ts` | Four-state verification, TOFU, revocation, and consent persistence |
| Capabilities | `src/host/*/backend.ts`, `src/shared/host-types.ts` | Dispense capabilities based on unit manifests and host availability |
| Resource Budgets | `src/core/kernel/guard/judge.ts` | Caps on archive size, individual files, file counts, and cumulative volumes |
| Isolated Execution | `src/isolation/`, `src/shared/isolated-realm.ts` | Isolated runtime boundary for translators and binary codecs |
| Observability & Auditing | `src/core/kernel/loader.ts` | Rejection codes, pending holds, foreign subtrees, and dynamic code tracking |

## Practical Realities of Same-Realm Execution

It is essential to recognize: **Except for isolated translators and codecs, Kernel, Large Plugins, Small Plugins, and Mods run within the exact same JavaScript realm. The framework provides no technical memory isolation or hardware sandboxing.**

The RPM, guard, slot whitelist, and write edge pruning are **manifest and loading pipeline constraints**: they mechanically verify "what is declared and whether anchor points exist in the RPM," and check post-load "whether declared write edges actually executed." However, they cannot physically prevent running code in the same realm from accessing `ctx.root`, mutating prototypes, or invoking `eval`. Dynamic code generation is logged to audit trails, never claimed to be prevented. User modifications to local files on their own machines similarly fall outside guard protection.

Genuine hard security boundaries consist of only three mechanisms: **host-held capabilities**, **isolated realms for untrusted code**, and **remote trust chains**. Never mistake the guard for a sandbox, and never argue that code is "safe" merely because it "passed the guard."

## Source Tree Map

| Directory | Contents |
| :--- | :--- |
| `src/boot/` | Shell and trust page entrypoints; the sole place detecting host environments and instantiating Cordis |
| `src/core/<id>/` | Each implemented Large Plugin; contains `contract.ts`, `index.ts`, `README.md`, and internal logic |
| `src/core/kernel/` | Loader, guard, manifest parsing, package readers, codec proxies, and error code wiring |
| `src/shared/` | Cross-module pure functions, contract types, RPM schema, IR, JCS, hashing, and slot base classes |
| `src/host/web/` | Web browser host: Blob URLs, file pickers, IndexedDB trust store |
| `src/host/tauri/` | Tauri host: IPC, native file access, isolated SQLite trust store, and debug telemetry |
| `src/shell/` | Navigation-driven built-in shell: home, independent settings, playback stage, skin engine, translation board |
| `src/trust/` | Trust page interface, adjudication modals, and embedded fonts |
| `src/isolation/` | Bootstrap HTML and Worker loader for isolated execution |
| `src-tauri/` | Rust host: routing, external packages, file writers, trust store, and compile-time constants |
| `build/` | Vite plugins: RPM generation, built-in packages, isolation pages, release artifact auditing |
| `schema/` | JSON Schema definitions for Script IR |
| `test/` | Contract tests, host smoke tests, UI tests, and minimal fixtures |
| `builtin/` | Built-in original sample packages shipped with the framework |
| `acgcore/` | Content-agnostic Rust crates: ZIP parsing, HCA audio decoding, font subsetting |

## Recommended Reading Paths

| Your Objective | Recommended Sequence |
| :--- | :--- |
| First time exploring framework | This overview → [Large Plugins Summary](/en/plugins/) → [Four-Tier Extension Model](/en/concepts/four-tiers) |
| Authoring a Plugin or Mod | [Large & Small Plugins](/en/architecture/large-plugins) → [Slots & Implementation Positions](/en/concepts/slots) → [Policy & Write Edges](/en/concepts/policy-and-writes) → [Packages & Structure](/en/concepts/packaging) |
| Reading or modifying framework core | This overview → [Root Plugin Manifest (RPM)](/en/architecture/rpm) → [Loading Pipeline & Guard](/en/architecture/loader-guard) → [Interface Naming Conventions](/en/architecture/naming) |
| Security and trust architecture | [Trust & Signatures](/en/concepts/trust) → [Loading Pipeline & Guard](/en/architecture/loader-guard) → [Isolated Execution](/en/architecture/isolation) |
| Troubleshooting boot failures | [Root Plugin Manifest (RPM)](/en/architecture/rpm) → [Error Reason Codes](/en/reference/error-codes) → [Troubleshooting](/en/guide/troubleshooting) |

## Related Pages

- [Large & Small Plugins](/en/architecture/large-plugins)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Loading Pipeline & Guard](/en/architecture/loader-guard)
- [Asset Pipeline](/en/architecture/asset)
- [Orphan Marking & GC](/en/architecture/orphans)
- [Web & Tauri Platforms](/en/architecture/platform)
- [Isolated Execution](/en/architecture/isolation)
- [Glossary](/en/reference/glossary)
