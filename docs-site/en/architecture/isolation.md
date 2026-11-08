---
title: Isolated Execution
description: Dedicated Worker launched via opaque-origin iframe, main thread proxy reads, capability gates, three-dimensional budgets, codec registration, artifact verification, and known limitations.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/architecture/isolation) as the authoritative reference.
:::

# Isolated Execution

Translators process untrusted third-party inputs and must not run within the framework's primary JavaScript realm. Isolated execution encapsulates translators inside an **opaque-origin sandboxed iframe** that spawns a dedicated Worker; the main window communicates strictly via message channels.

First, clarify the boundary: this is an **execution boundary designed specifically for processing untrusted inputs**, not a generic security sandbox, nor process-level or OS-level isolation. It does not replace signatures, admission checks, capability consent, or user adjudication; its sole responsibility is isolating translators from the shell's DOM, storage, networking, and native bindings.

Related pages: [Translation Layer](/en/concepts/translation), [Translate Large Plugin](/en/plugins/translate), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Trust & Signatures](/en/concepts/trust).

## Architecture

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Isolated Execution Sandbox Architecture (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/isolation-architecture.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/isolation-architecture.html" width="100%" height="520px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

| Component | Permitted | Prohibited |
| :--- | :--- | :--- |
| iframe | Execute scripts, spawn Worker, communicate via MessageChannel | Same-origin access, reading parent DOM, accessing parent storage; networking forbidden via bootstrap CSP |
| Worker | Execute translator code, perform text & JSON mapping, invoke WASM | Acquiring capability handles, holding filesystem closures, accessing host filesystem directly |
| Main Page | Proxy reading, timing, budget enforcement, artifact verification | Executing translator entrypoint in main realm, delivering late results to callers |

The iframe configures `sandbox="allow-scripts"` without `allow-same-origin`. This forces its origin to become opaque: it cannot access the shell's DOM, Cookies, LocalStorage, or IndexedDB, nor can the parent page directly invoke its internal objects. Both sides communicate solely via `postMessage` and transferred ports; the bootstrap page additionally blocks networking via Content Security Policy (CSP).

## Bootstrapping and Handshake

1. The main page creates a hidden iframe configured with `sandbox="allow-scripts"`, `referrerpolicy="no-referrer"`, and instantiates a `MessageChannel`.
2. Once the bootstrap page inside the iframe finishes loading, it dispatches a ready message to the parent; the parent verifies the message origin window and opaque origin, accepting only the agreed ready payload.
3. The parent transfers the message port and current task payload to the iframe, dispatching a start command.
4. The iframe spawns a dedicated Worker, delegating the task; the Worker loads the translator module and prepares the reading bridge.
5. The translator executes, issuing read requests over the message channel as needed; the main thread checks path, length, and cumulative budget before streaming bytes back.
6. Upon completion, the Worker returns artifacts or errors; the main thread verifies artifacts and tears down the isolated environment.

Bootstrapping enforces strict timeouts: if the iframe fails to respond, or the Worker fails to report ready within timeout bounds, the operation terminates as "host unavailable" and the environment is dismantled. Timeouts prevent half-initialized sessions from permanently consuming resources, and are distinct from translation runtime budgets.

Production web builds ensure the isolation page resolves `codec-sandbox` relative to the deployment base URL rather than assuming root hosting. Builds simultaneously emit CSP files for the shell and trust pages, served as response headers by the host. Tauri release builds lacking explicit web origin configs cannot directly serve as web deployment artifacts.

## Main Thread Proxy Reads, No Capabilities Leaked

The translator **never receives capability objects**. It cannot invoke host APIs, open files independently, issue network requests, or touch shell storage. When it requires input, it must dispatch a read request; the main page executes reads on its behalf against an approved directory snapshot.

| Capability | Purpose | Current Status |
| :--- | :--- | :--- |
| `caps:fs-read` | Authorizes framework to read user-selected inputs on behalf of isolated codecs | Available |
| `caps:raw-bytes` | Isolation-exclusive; delivers input bytes to proxy entries | Available |
| `caps:net-fetch` | Network fetching required for online translation | Currently unavailable |

Rules:

- **Mandatory** proxy reading by the main page; **prohibited** from passing read closures, capability handles, or host references into the Worker.
- **Mandatory** path verification against the directory snapshot approved at call time; translators cannot expand their read scope.
- **Mandatory** billing of actual read bytes against the input budget.
- A translator may issue at most 64 concurrent read requests. Each read bills at least 4 KiB against input budgets; zero-byte files cannot be read infinitely.
- Standard plugins cannot acquire `caps:raw-bytes` or isolation-exclusive `caps:fs-read`.

## Budgets

An isolation session is constrained concurrently by three budget dimensions:

| Dimension | Default | Configurable Upper Limit | Behavior on Violation |
| :--- | :--- | :--- | :--- |
| Wall-Clock Time | 30 minutes | 240 minutes | Aborts and dismantles isolation environment |
| Input Data | 1 GiB | 8 GiB | Aborts and dismantles isolation environment |
| Output Data | 1 GiB | 8 GiB | Aborts and dismantles isolation environment |

Supplementary rules:

- Budget thresholds must be positive safe integers; invalid values trigger immediate rejection rather than falling back to defaults.
- Timeouts are re-evaluated upon every incoming message and prior to delivering read chunks, not merely at startup.
- Input and output budgets accumulate based on physical byte volume; translator self-reported sizes are ignored.
- Archive decompression imposes additional caps: central directory up to 64 MiB, single entry compressed/decompressed size up to 256 MiB each, decompression ratio capped at 100:1; input budget bills the maximum of read or extracted bytes. Reading progresses sequentially with at most one entry in flight, queue capped at 64 items.

**Budgets are not hard memory limits.** Modern browsers do not offer per-Worker memory caps; the framework limits only the bytes and time passing through its mediation, not memory already allocated inside the Worker heap.

## How Codecs Register

Translators register at implementation position `translate:codec@1`, and may only be registered by the loader as **proxy entries**:

| Step | Requirement |
| :--- | :--- |
| Unit Declaration | Manifest registration slot must target `translate:codec@1`, declaring supported `formats` |
| Evaluation | Loader classifies unit for isolated execution; entrypoint bytes serve strictly as Worker source |
| Proxy Registration | Registers proxy entry under unit identity; granted capabilities associate with entry, never passed to code |
| Worker Loading | Worker loads ESM module, validating exported `formats` |
| Schema Audit | Discrepancies between exported `formats` and manifest declarations fail with `invalid` |
| Execution | Instantiates local `read(path)` bridge and invokes `decode(bytes, options)` |

The main realm never executes the translator entrypoint. A code unit contains exactly one bundled ESM entrypoint specified in the manifest; relative imports across intra-package modules are unsupported, preventing undeclared files from slipping into the execution path.

## Artifact Verification

The Worker delivers an unverified file table rather than "trusted artifacts." The main thread organizes files into standard directory structures and verifies each item:

| Audit Item | Specification |
| :--- | :--- |
| File Origin | `copyFrom` operations must acquire raw bytes through the approved read channel, charged to input budget |
| File Hashes | Framework generates SHA-256 hashes from actual bytes, overriding translator-reported file tables |
| Manifest | Framework compiles standard `pack.json`, discarding translator-generated manifests |
| Classification | Rejects Data Packs and Asset Packs contaminated with code entrypoints, capability requests, or write edges |
| Output Budget | Final manifest bytes are charged against cumulative output budget |
| Per-Pack Limits | Single file ≤ 256 MiB, file count ≤ 100,000, total size ≤ 1 GiB |
| Pre-flight Audit | Individual file, file count, total volume, and cumulative output budgets are validated prior to delivering results to main page |

Outputs exceeding limits are withheld from the main page. Worker failure messages map to standardized categories without presenting custom translator strings, preventing deceptive messages or spoofed states.

Passing artifact verification signifies only that "structure and budgets are compliant." The output remains unsigned data, requiring standard admission upon loading; units requiring approval must still receive explicit user consent without synthesized signatures or guard bypasses.

## Cancellation and Late Results

- Cancellation transmits a termination signal to the isolated environment, awaiting graceful shutdown; on timeout, the iframe is forcibly removed and ports are closed.
- Once a session terminates, subsequent incoming messages are discarded and never parsed as new results.
- Cancellation halts processing subsequent copy sources, withholding partial outputs.
- Late results are dropped: even if the Worker computes results after cancellation, the main page will not deliver them to callers.
- Cancellation does not forcibly terminate already dispatched external adapter reads; those reads may complete, but their outputs are discarded.

## Known Limitations

| Limitation | Explanation |
| :--- | :--- |
| Not Process-Level Isolation | No OS-level memory, CPU, or file descriptor isolation; purely an in-browser execution boundary |
| Uncapped Worker Memory | Framework cannot cap memory allocated inside the Worker; it constrains input, output, and duration only |
| Budgets Are Not Memory Limits | The three budgets constrain framework-mediated bytes and time, not browser process memory |
| Cancellation Does Not Recall Reads | Cancellation stops subsequent processing and delivery, but cannot recall already dispatched requests |
| Network Capability Unavailable | `caps:net-fetch` is currently disabled; online translation network fetching paths remain constrained |
| Host Capability Dependency | Missing required DOM or MessageChannel features truthfully report "host unsupported" without spoofing |
| Does Not Replace Trust | Isolation constrains translator blast radius; it does not evaluate publisher identity or approve artifacts |

These limitations must be communicated transparently. Describing isolation as a "security sandbox" misleads users into expecting OS-grade protection; describing budgets as "memory limits" masks the reality of unmanaged Worker allocations.

## What Isolation Is NOT

- **Not `ctx.isolate` service namespace isolation.** The latter isolates service resolution namespaces, not execution security.
- **Not digital signatures.** Signatures verify publisher identity and content tampering; isolation bounds runtime blast radiuses. Neither replaces the other.
- **Not an endorsement of artifacts.** Packages generated inside isolation remain standard unsigned packages subject to regular admission upon loading.
- **Not a universal sandbox for all extensions.** Plugins and Mods run in the same realm as the framework as reviewed code. Isolation is applied strictly to translation codecs and untrusted input pipelines.

## See Also

- [Translation Layer](/en/concepts/translation): Translator responsibilities, component separation, and artifact generation.
- [Translate Large Plugin](/en/plugins/translate): Services, codecs, and emitter interfaces.
- [Loading Pipeline & Guard](/en/architecture/loader-guard): Admission and capability evaluation when loading artifacts.
- [Trust & Signatures](/en/concepts/trust): Why successful artifact emission does not imply loadability.
- [Error Reason Codes](/en/reference/error-codes): Error manifestations for isolation failures and budget exhaustion.
