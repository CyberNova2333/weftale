---
title: Phase 0 Kernel & Contracts
description: Delivery scope and exit criteria for Kernel, Loader, Guard, Signatures & Trust, Capability Injection, and Dual-Host Skeletons.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/phases/phase-0) as the authoritative reference.
:::

# Phase 0 Kernel & Contracts

Phase 0 establishes the minimal closed loop answering "what can be loaded, what capabilities can be obtained after loading, and how invalid units are rejected". It does not pursue playability, but rather **adjudicability**: determining deterministically at load time the tier, write edges, signatures, and capability boundaries of any extension unit.

**Status: Completed.**

## Goals & Non-Goals

**Goals**

- Lock down the set of large plugins using the build-generated Root Plugin Manifest (RPM), validating manifests and entry point hashes at startup.
- Provide a unified loading pipeline: directory trees, ZIP archives, and built-in packages traverse the exact same adjudication path.
- Enforce four-tier classification, write edge audits, signature verification, and admission adjudication via guard, outputting human-readable audit trails.
- Restrict extension units to acquiring capabilities strictly via `ctx`; missing capabilities must evaluate to "non-existent" rather than returning no-op mocks.
- Run the identical core framework codebase across plain browsers and Tauri desktop hosts, isolating differences strictly within the host abstraction layer.

**Non-Goals**

- Do not implement scripts, translation, rendering, audio, or any content capabilities.
- Do not implement Mod mutations of concrete mechanism slots; Phase 0 verifies the "classification and write edges" mechanism itself.
- Do not implement cloud saves, online capabilities, or authoring tools.
- Do not treat "same-realm execution" as a security boundary; guard represents procedural governance and audit observability, not an operating system sandbox.

## Covered Large Plugins

| Large Plugin | Contract | Phase Responsibility |
| :--- | :--- | :--- |
| Kernel | `kernel@1` | RPM generation and validation, loader, package inspection, guard, audit, capability injection |
| Platform | `platform@1` | Dual-host abstraction skeleton, application shell, static overlay for downloads |

## Deliverables Checklist

| Deliverable | Large Plugin | Key Interface or Artifact | Status |
| :--- | :--- | :--- | :---: |
| RPM Generator & Boot Validator | Kernel | `rpm.json`, `manifestHash`, entry point hash verification | Completed |
| Loader | Kernel | `kernel:loader`, `kernel:unit-files`, `kernel:pack-reader@1`, `KernelControl.loadManaged` | Completed |
| Extension Shop Host Integration | Kernel, boot / trust | `ManagedLoadLease`, `RegistryCoordinator`, `host.registry.*`, dual-host `adv-registry-v1` / file storage & official `Root v1` anchor (`keys/registry-root.json`) | Completed |
| Guard Admission & Audit | Kernel | `guard:report`, classification and write edge adjudication, reason codes | Completed |
| Signature Verification & Trust Store Host Binding | Kernel | Post-quantum signature verification (ML-DSA-65 / SLH-DSA-SHA2-192s, retaining historical Ed25519 verification), root rotation, sequence counter rollback prevention, official shop `Root v1` anchor & host-side trust store | Completed |
| Capability Injection & Degradation | Kernel, Platform | `caps:*`, `platform:host`, per-unit pruned `ctx` | Completed |
| Host Abstraction Dual-Skeleton | Platform | `host:backend@1`, Web and Tauri runtime implementations | Completed |
| Application Shell | Platform | Built-in shell, isolated-origin trust page, static download modal | Completed |
| Rejection Test Matrix | Kernel | Rejection path test suites executed across both platforms | Completed |

### Typical Paths Covered by Rejection Matrix

| Scenario | Expected Outcome |
| :--- | :--- |
| RPM hash mismatch or root plugin entry hash mismatch | Refuse boot |
| Registering to undeclared implementation position | Refuse registration and emit error reason code |
| Mod declaring `targets` incompatible with root plugins | Refuse load |
| Writing to `closed` target | Refuse write and preserve original value |
| Requesting sensitive capabilities without permission | Refuse, and capability object remains undefined |
| Translator running outside isolated realm | Refuse load |
| Loading debug-class unit in release profile | Refuse load |
| Signature verification failure | Refuse load |
| Unsigned code unit in release profile | Refuse load |
| Conflicting keys under identical publisher name | Notify conflict and suspend newcomer pending user adjudication |
| Asset pack attempting to override security-critical UI | Refuse load and emit error reason code |
| Development mount symbols detected in release build | Build-time failure |

## Exit Criteria

- [x] Rejection test matrix passes 100% across both Web and host runtimes.
- [x] Successfully load an empty data pack, an empty asset pack, a plugin, and a mod.
- [x] Accurately reject a write attempt targeted at a `closed` position.
- [x] Verify classification criteria: registering to implementation slots classified as Plugin; replacing active providers classified as Mod.
- [x] Unmounting an extension unit leaves zero residual registrations or subscriptions.
- [x] Identical core framework codebase executes successfully across Web and Tauri hosts.
- [x] Release build artifacts contain zero development mount symbols.
- [x] "One Mod" is demonstrated using a sample root plugin fixture with mechanism slots within a test fixture RPM; Phase 0 Kernel itself contains no mechanism slots.

## Current Status & Evidence

| Evidence Type | Location or Content | Conclusion |
| :--- | :--- | :--- |
| Contract Tests | `test/contract/kernel.test.ts`, `guard.test.ts`, `manifest.test.ts`, `names.test.ts`, `managed-load.test.ts`, `registry-host-context.test.ts`, `registry-p3.test.ts` | Passed |
| Signatures & Trust | `test/contract/signing-list.test.ts`, `signing-update.test.ts`, `signing-probe.test.ts`, `test/ui/registry-dialog.test.ts` | Passed |
| Host Switching | `test/contract/host-switch.test.ts`, `inspection-consistency.test.ts` | Passed |
| Rust Native Core | `cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel`, `cargo test --manifest-path src-tauri/Cargo.toml --lib` (release) | Passed |
| Host Smoke & Shop E2E | `test/host/tauri-smoke.js`, `trust-smoke.js`, `test/host/linux-registry-e2e.mjs` | Passed |
| Test Records | See [Current Status & Tests](/en/phases/status) | Contract tests pass on both Web and host |

"Completed" status is strictly substantiated by contract test suites passing on both Web and desktop hosts, never by isolated single-platform passes.

## Pending Items & Risks

| Topic | Description |
| :--- | :--- |
| `platform:resolve-asset-url` | Outside the Phase 0 deliverables; implemented in Phase 1 alongside the Asset pipeline for intra-package logical path redirection. |
| Same-Realm Technical Isolation | Plugins and host run within the same JavaScript realm; operations like `eval` or prototype manipulation cannot be totally intercepted technically. Architecture enforces observability and audit trails without claiming complete technical isolation. |
| Production Trust Page Domain | Web release builds inject two separate `https:` origins via `ADV_WEB_SHELL_ORIGIN` / `ADV_WEB_TRUST_ORIGIN` (or CLI flags), rejecting loopback/dev hosts without hardcoding production domains in source; the public preview deploys an isolated trust origin at `https://trust.weftale.cbnv.me`. |
| Debug Ingress Channels | Debug interfaces exist strictly in debug builds; release builds must not register or listen on debug hooks, backed by build artifact scanning. |

## Related Pages

- [Phases Overview](/en/phases/)
- [Phase 1: Translation & Script Play](/en/phases/phase-1)
- [Kernel Large Plugin](/en/plugins/kernel)
- [Platform Large Plugin](/en/plugins/platform)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Loading Pipeline & Guard](/en/architecture/loader-guard)
- [Trust & Signatures](/en/concepts/trust)
- [Loading Reason Codes](/en/reference/error-codes)
- [Current Status & Tests](/en/phases/status)
