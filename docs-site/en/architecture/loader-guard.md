---
title: Loading Pipeline & Guard
description: The single trigger point of the guard, seven-stage loading pipeline, evaluation checklist, rejection matrix, pending user adjudication, and same-realm constraints.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/loader-guard) as the authoritative reference.
:::

# Loading Pipeline & Guard

The guard is an integral phase of the loader rather than an independent plugin or a polling daemon service. All units—the root skeleton, standard plugins, mods, data packs, and asset packs—traverse the exact same guard during loading.

Related pages: [Architecture Overview](/en/architecture/), [Large & Small Plugins](/en/architecture/large-plugins), [Root Plugin Manifest (RPM)](/en/architecture/rpm), [Error Reason Codes](/en/reference/error-codes).

## Dual-Phase Enforcement (Phase A Load Evaluation + Phase B Runtime AOP Proxy)

> The pure-function policy engine evaluates **only when loading extension units (Phase A)**, compiling an immutable `UnitPolicyGrant`; **at runtime (Phase B)**, the `KernelGuard` Cordis AOP proxy performs `O(1)` synchronous in-memory grant lookups at `ctx` and proxied service method boundaries (only `ask-on-use` methods explicitly marked `async: true` suspend for hybrid consent on first use).

| Timing | Behavior |
| :--- | :--- |
| Startup (Phase A) | Loads root skeleton once; uses the identical pure-function rule pipeline `judge` |
| Runtime (Phase A) | Loads four mutable unit tiers N times; compiles immutable `UnitPolicyGrant` once per load |
| Runtime (Phase B / Proxy) | Performs `O(1)` synchronous in-memory lookup at `ctx.get` / `ctx.intercept` / `provide` / service method boundaries; **never re-runs rule pipelines, never polls, never touches TrustStore directly, and never blocks render loops** |
| Post-Uninstall | Revokes proxy scope and audits write-edge removal; lingering residue is handled by orphan GC |

This establishes core invariants: never polls or stalls render loops; policy engine holds zero mutable state copies; undeclared runtime `closed` / `trusted` writes fail closed at method entry.

## The Seven-Stage Pipeline

<DiagramFrame
  src="/diagrams/admission-workflow.html"
  title="Extension Unit Admission Workflow (Interactive Dynamic Diagram: Pan / Zoom / Stage Inspection)"
  aspect="998 / 776"
  new-tab-label="Open in Fullscreen ↗"
/>

The diagram selects classification and write-edge branches. Classification cross-checks `kind` and `entry` in `pack.json` against the `data/`, `assets/`, and `code/` layout; it does not scan JS/TS/WASM syntax. A code entry must be a single bundled ESM file. Signature, budget, capability, and other admission rules still apply.

The table below organizes phases by responsibility; `judge` is a pure function whose step sequence is codified in `src/core/kernel/guard/judge.ts`.

| Stage | Responsibility | Primary Code | Failure Code |
| :--- | :--- | :--- | :--- |
| ① Read / Parse / Mechanical Audit | Opens source, parses `pack.json`, verifies format version, stable ID, semver, kind, file table, single entrypoint, and archive hash; computes SHA-256 per file | `src/core/kernel/inspect.ts`, `manifest.ts`, `packs/reader.ts` | `LOADER_MANIFEST_INVALID`, `LOADER_VERSION_UNSATISFIED` |
| ② Signature & Trust | Verifies signature over `pack.json`; distinguishes valid, failed, and unsigned; loader reads trust snapshot via host binding before each run, evaluating four states & consents | `inspect.ts`, `guard/judge.ts`, `loader.ts` | `GUARD_SIGNATURE_INVALID`, `GUARD_UNSIGNED_IN_RELEASE`, `GUARD_PUBLISHER_REVOKED`; pending states below |
| ③ RPM / Contract / IR | Root structure matches entry hashes and contracts; standard units verify `buildChannel`, `targets`, data pack `ir: ^N`, and target contract versions for Mod hooks | `guard/judge.ts`, `src/shared/contract.ts` | `GUARD_ROOT_ENTRY_MISMATCH`, `GUARD_CONTRACT_INCOMPATIBLE`, `GUARD_IR_UNSUPPORTED` |
| ④ Capabilities / Budgets | Missing required capability rejects load; missing optional capability logs degradation; T3 and isolation-exclusive capabilities granted solely to isolated units; budgets enforce stricter of declared vs. default limits | `guard/judge.ts`, Host `capabilities()` | `GUARD_CAP_UNAVAILABLE`, `GUARD_BUDGET_EXCEEDED` |
| ⑤ Classification & Write Edges | Computes tier (Data Pack / Asset Pack / Plugin / Mod) from contents and manifest; audits registry, slot, policy, reserved namespaces, decode pipelines, security UI, and collisions | `guard/judge.ts`, `src/shared/slots.ts` | `GUARD_CLASSIFICATION_MISMATCH`, `GUARD_SLOT_UNDECLARED`, `GUARD_POLICY_CLOSED`, etc. |
| ⑥ Mount | Configures isolate scope based on approved capabilities; provides manifest-pruned `ctx`; data packs layer onto registries with atomic rollback; code units execute single ESM; codecs register proxy entries | `src/core/kernel/loader.ts` | Fails mapped to specific stage |
| ⑦ Post-load Verification | If `apply` throws, or declared write edges fail to materialize at runtime, the unit is unmounted and logged | `loader.ts` (`#postCheck`) | `LOADER_POST_CHECK_FAILED`, `LOADER_UNLOADED` |

### ① Read and Mechanical Audit

Package sources span three forms: `builtin` (in-memory file table), `directory` (filesystem reader), and `zip` (random access). ZIP accepts Store and Deflate algorithms only, rejecting multi-part, ZIP64, encryption, path traversal, duplicate names, and out-of-bounds contents.

Code units permit exactly one bundled ESM entrypoint: `code/` may contain only the single file indicated by `entry`. Extraneous files or unlisted entrypoints fail with `LOADER_MANIFEST_INVALID`; neither host resolves relative `import` across intra-package files.

Archive hashes digest the JCS canonical representation of the relative path → SHA-256 map across all files, excluding timestamps and repackaging artifacts. Post-verification readers defensively copy bytes and check them against private hash snapshots prior to delivery; post-verification tampering triggers `GUARD_SIGNATURE_INVALID` for signed units and `LOADER_MANIFEST_INVALID` for unsigned units.

### ② Signatures and Trust

Signatures verify whether the package was issued by its claimed publisher and whether contents were tampered with; they do not attest to code safety. The four distinct outcomes must be strictly separated:

| State | Handling |
| :--- | :--- |
| Valid signature & in official manifest | Loaded directly |
| Valid signature & NOT in official manifest | Alerts user; loaded upon consent (TOFU) |
| Signature verification failed | Load rejected |
| Unsigned | In release: code units rejected (`GUARD_UNSIGNED_IN_RELEASE`); data/asset packs enter unsigned approval pipeline. In debug: code and data permitted upon approval (`GUARD_UNSIGNED_UNAPPROVED`) |

Trust snapshots are queried by the loader **prior to each judgment run**, scoped strictly to records pertinent to the evaluated unit, and passed as arguments to the guard. The guard does not query storage directly, caches no snapshots, and reuses nothing across evaluations.

### ③ RPM, Contracts, and IR

Root skeleton evaluation checks two properties: contract version and entrypoint hash in the RPM for that ID. Standard units additionally check whether `targets` match active root plugin contracts; Data Packs and Asset Packs must declare `ir: ^N`. The contract compatibility window is `[current-1, current]`.

### ④ Capabilities and Budgets

Capabilities are adjudicated against unit manifests and host availability. Missing required capabilities causes load rejection, leaving corresponding capability objects uninstantiated; missing optional capabilities logs degradation warnings; T3 and isolation-exclusive capabilities are reserved for isolated units. Manifest-external units requesting T2 capabilities or `trusted` write targets require explicit itemized user consent; official publishers bypass this step.

Default budget ceilings are 1 GiB archive size, 256 MiB single file, and 100,000 files. Units may declare lower budgets but cannot exceed defaults; physical contents exceeding budgets trigger rejection.

### ⑤ Classification and Write Edges

Classification evaluates two sets of facts: package contents and manifest declarations.

| Content Evidence | Manifest Evidence | Computed Classification |
| :--- | :--- | :--- |
| Codeless, content layer | Writes to registry | Data Pack |
| Codeless, presentation layer | Provides assets | Asset Pack |
| Code present | No write edges | Plugin |
| Code present | Write edges declared | Mod |

Data packs can write only to RPM-declared registries; reserved namespaces and existing `closed` entries reject writes. Neither data packs nor asset packs may influence decoding pipelines or contain reserved security UI namespaces. Code units whose declared `kind` mismatches computed classifications are rejected. Code units must also declare `persistence`, failing closed if omitted.

Implementation positions must be declared in `slots` with policies other than `closed`; mechanism slots follow identical rules. Colliding registration names, occupied `replace` slots, or unisolated translators are rejected prior to mounting. Publisher names undergo normalization, character set checks, and homoglyph detection.

### ⑥ Mount

Code units receive a unified Cordis proxy context managed by `KernelGuard` (`src/core/kernel/guard/proxy.ts`), backed by the immutable `UnitPolicyGrant` compiled in Phase A:

- **Granular Write-Edge & Slot Enforcement**: `ctx.get`, `ctx[prop]`, `ctx.intercept`, isolate-domain `provide`, implementation positions, and mechanism slot hooks are verified synchronously via O(1) lookups at call time; `phasePolicies` (`before`/`after`/`replace`) and `writePolicies` (`intercept`/`isolate-provide`) evaluate independently per action node.
- **Method-Level Proxy & Hybrid Escalation**: Services declaring `methods[]` or `invokePolicy` are wrapped via Proxy (covering both object services and `callableService` functions). Undeclared `closed`/`trusted` methods fail immediately; **only `ask-on-use` methods explicitly marked `async: true`** suspend their returned Promise on first runtime invocation, coalesce duplicate requests, and confirm through the independent trust page (aborting safely if `unload()` runs mid-flight).

Permissions for methods with an existing policy belong to one loaded instance. Explicit unload, failed-load cleanup, or the start of parent Kernel scope cleanup stops retained method references from accepting new calls: synchronous methods and constructors throw `SlotError`, while declared asynchronous methods return a rejected `Promise`. Reloading the same ID authorizes only the new instance; an old call awaiting consent cannot transfer to it. Calls are temporarily rejected while dependencies suspend the unit; reactivation preserves the same instance’s existing approvals. Revocation releases temporary approvals, pending-request entries, and proxy caches without deleting persistent trust records. Previously obtained disposal functions can still release resources, and operations already started retain their existing completion or cancellation behavior. A cleanup callback that starts another controlled call is still rejected. Legacy services without method policies retain their existing behavior.

Approved capabilities exist solely within the unit's own isolate domain, remaining inaccessible outside it. Data pack registry layers mount atomically per unit, rolling back previous layers if any layer fails. Isolated codec entrypoint bytes serve strictly as Worker source without executing in the main realm; the loader registers proxy entries under the unit's identity.

### ⑦ Post-load Verification

Post-load verification checks declared write edges against runtime invocations. Declaring edges that fail to materialize is judged non-compliant and triggers unmounting; throwing during `apply` or fiber entry into failure states similarly causes unmounting. Units with unresolved optional dependencies are re-verified upon activation.

If an unload request arrives for a unit while loading is underway, the operation terminates at the next checkpoint with `LOADER_UNLOADED`, suppressing completion notifications.

## Guard Evaluation Checklist

At startup, RPM integrity is verified by the boot layer checking embedded constants and root skeleton entrypoint hashes; runtime unit evaluation does not re-verify the full root manifest. The unified checklist spans startup through runtime:

| Inspection Item | Source of Truth | Rejection Condition |
| :--- | :--- | :--- |
| RPM Integrity | `manifestHash` & embedded constants | Inconsistent |
| Root Plugin Identity | `rootPlugins[].entryHash` | Inconsistent |
| Contract Compatibility | `rootPlugins[].contract` | `targets` falls outside compatibility window |
| IR Version | Data/Asset pack `ir` | Missing or incompatible |
| Implementation Position | `slots[]` | Registered to undeclared implementation position |
| Mechanism Slot Target | `slots[]`, `services[]` | Written to undeclared or `closed` target |
| Policy Admission | Target declared policy | Writing to `closed` target |
| Capability Gate | Unit `caps` | Required capability unavailable |
| Budget Declaration | Manifest budgets & physical content | Exceeds default or declared limits |
| Isolation Requirement | Unit kind & anchor point | Translator/codec unisolated |
| Release Channel | Compile-time `buildChannel` | Debug units present in release build |
| Signature Four-State | Signature facts, official manifest, snapshot | Verification failed; unsigned code in release |
| Publisher Name Uniqueness | Trust store (external to `ctx`) | Same name, different key → pending adjudication |
| Name Normalization | Framework built-in implementation | Control chars, zero-width, visual homoglyphs |

The release channel check requires clarification: equivalent rejection in release builds is enforced on the host side—**omitting handlers and refusing to listen on ports**—rather than performing runtime branching in JS.

## Guard Internal Constraints

| Identifier | Constraint |
| :--- | :--- |
| G1 | Guard resides in Kernel as part of the compile-time root set, with its hash pinned in RPM |
| G2 | Exposes no mechanism slots; core service policies are universally `closed`—while admission stages decompose into a composable `GuardRule` pipeline supporting static `KernelConfig.guardRules` |
| G3 | Phase A judgment is pure (`guard/rules.ts` + `guard/policy-tree.ts`): takes RPM, candidate unit, runtime state, and trust snapshot; outputs verdict plus immutable `UnitPolicyGrant` without mutable copies |
| G4 | Fail-closed: ambiguity, missing baselines, or unreadable hashes cause immediate rejection |
| G5 | Exposes read-only `guard:report` solely to loader and built-in UI; never `provide`-d or `inject`-ed across mutable tiers |
| G6 | Rejections must output error reason codes without leaking comparative baseline internals to candidate units |
| G7 | Verdicts are strictly three-state: `allow`, `reject`, or `pending user adjudication` |
| G8 | Pending adjudication states are held and driven by the loader; hold states belong to the loader, not the pure policy engine |

**The pure policy engine returns verdicts only; audit entries are written by Loader / KernelGuard.** `guard:report` provides a read-only view containing unit ID, reason code, timestamp, plus `target` and optional canonical `action` nodes for `AUDIT_TRUSTED_WRITE_ON` / `AUDIT_TRUSTED_WRITE_OFF`, omitting trust baseline values.

## What the Guard Does NOT Do

| Excluded Function | Justification |
| :--- | :--- |
| Runtime interface rejection (IPC, network ports, debug routes) | Belongs to host boundaries, not extension control plane |
| Polling existing state or dependency graphs | Would stall the event loop and miss synchronous mutations; runtime checks execute synchronously inside Cordis entry proxies |
| Suspending synchronous APIs or replaying via `queueMicrotask` | Violates synchronous call contracts; lazy escalation applies exclusively to declared `async: true` `ask-on-use` service methods |
| Centralized dependency graph ledger | Centralized dependency managers are prohibited |
| Post-uninstall cleanup | Managed exclusively by orphan GC |
| Self-attestation | Covered by host artifact verification and RPM hashing |
| Debug port security | Host decides debug availability; guard evaluates debug units during load only |

## Pending User Adjudication Is Not a Final Verdict

Pending adjudication signifies that "current evidence is insufficient for automatic admission," representing neither rejection nor approval. The loader holds the newcomer and drives the trust UI; once the user responds, the loader **re-queries the trust snapshot and re-runs evaluation**.

| Adjudication Code | Meaning |
| :--- | :--- |
| `GUARD_PUBLISHER_UNLISTED` | Signature is valid, but publisher is not listed in official manifest |
| `GUARD_PUBLISHER_KEY_CONFLICT` | Same publisher name claims a differing public key |
| `GUARD_UNSIGNED_UNAPPROVED` | Unsigned package lacks approval, or its archive hash changed |
| `GUARD_CONSENT_REQUIRED` | Unit requested permissions or `trusted` write targets lack explicit user consent |

If evaluation remains pending after user response, evidence is incomplete, rejecting fail-closed with `GUARD_INDETERMINATE`; explicit user rejection yields `LOADER_USER_DECLINED`. Conflict modals must present full public key fingerprints, timestamps, and official manifest presence, clearly highlighting official entries.

## Rejection Matrix

Reason codes span: manifest and versioning (`LOADER_*`), signatures and trust (`GUARD_SIGNATURE_*`, `GUARD_UNSIGNED_*`, `GUARD_PUBLISHER_*`), slots and policy (`GUARD_SLOT_*`, `GUARD_POLICY_CLOSED`), contracts and IR, capabilities and budgets, classification and isolation, and loader lifecycles (`LOADER_USER_DECLINED`, `LOADER_POST_CHECK_FAILED`, `LOADER_UNLOADED`). For complete definitions, see [Error Reason Codes](/en/reference/error-codes).

| Test Case | Expected Behavior |
| :--- | :--- |
| Tampered `manifestHash` | Rejects startup |
| Root plugin entrypoint hash mismatch | Rejects startup |
| Registration to implementation position undeclared in `slots` | Rejects registration with reason code |
| Mod `targets` mismatch against root plugin contract | Rejects load |
| Writing to `closed` target | Rejects write, retains original value |
| Required capability absent | Rejects load; capability object omitted |
| Translator unisolated | Rejects load |
| Loading debug unit in release build | Rejects load; physical rejection on host |
| Asset pack alters decoding pipeline | Rejects load |
| Asset pack contains security UI namespace | Rejects load |
| Signature verification failed | Rejects load |
| Unsigned code unit in release build | Rejects load |
| Unsigned code unit in debug build | Permitted upon explicit approval |
| Same name, differing public key | Displays modal; holds newcomer |
| Publisher name contains zero-width or homoglyphs | Rejects load |
| Loaded unit attempts to mount subtree outside RPM | Logged as observation; not claimed as blocked |
| Loaded unit invokes `eval` or `new Function` | Cannot prevent; logged to audit trail |
| User declines pending unit | `LOADER_USER_DECLINED` |
| Post-load verification mismatch | Unmounts unit; logs `LOADER_POST_CHECK_FAILED` |

## Same-Realm Constraints

It is essential to reiterate: **guard, Kernel, Large Plugins, Small Plugins, and Mods execute in the same JavaScript realm. The guard is an evaluation stage during loading, not a sandbox or technical isolation mechanism.**

What it accomplishes: mechanically evaluating slots, policies, contracts, capabilities, and budgets against RPM declarations at load time, and auditing declared write edges post-load. What it cannot do: prevent code running in the same realm from accessing `ctx.root`, mutating prototypes, hijacking module loaders, or reading/writing same-origin storage; nor can it prevent users from editing local files on their machines.

Hence, listing "eval cannot be prevented" and "mounting subtrees outside RPM is observable only" reflects deliberate boundary definitions rather than architectural oversights. Hard boundaries reside elsewhere: host-held capabilities, isolated realms for untrusted code, and remote trust chains. Dedicated isolation for translators and codecs represents a specific boundary, and cannot be generalized to mean "all plugins are sandboxed."

## Related Pages

- [Architecture Overview](/en/architecture/)
- [Large & Small Plugins](/en/architecture/large-plugins)
- [Root Plugin Manifest (RPM)](/en/architecture/rpm)
- [Trust & Signatures](/en/concepts/trust)
- [Policy & Write Edges](/en/concepts/policy-and-writes)
- [Isolated Execution](/en/architecture/isolation)
- [Orphan Marking & GC](/en/architecture/orphans)
- [Error Reason Codes](/en/reference/error-codes)
