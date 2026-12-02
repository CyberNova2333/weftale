---
title: Translation Layer
description: Separation of translation rules, translators, and translation artifacts, translation boundaries, protocol neutrality, offline vs. online modes, isolated execution, and artifact generation.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/translation) as the authoritative reference.
:::

# Translation Layer

The translation layer serves as the **sole input side** of the framework: transforming scenarios, logic, and assets from specific external input sources into the framework's internal universal protocols. The framework itself recognizes no proprietary external formats; all format-specific knowledge is strictly isolated within translation rules, translators, and translation artifacts.

Related pages: [Script IR](/en/concepts/ir), [Packages & Structure](/en/concepts/packaging), [Isolated Execution](/en/architecture/isolation), [Translate Large Plugin](/en/plugins/translate).

## Mandatory Separation of Three Components

| Component | Unit Tier | Contents | Swappability |
| :--- | :--- | :--- | :--- |
| **Translation Rules** | Data Pack | Declarative mappings: format identification signatures, entry paths, character sets, field mappings, command translation tables | Modify rules without touching code |
| **Translator** | Plugin | Codec executing conversion; additive only, no write edges | Multiple implementations may exist for a single format |
| **Translation Artifacts** | Data Pack + Asset Pack | Converted scenario scripts, numerical data, and presentation assets | Loaded, cached, and distributed independently |

This separation is not a stylistic directory preference, but three rigorous architectural boundaries:

1. **Rules are data.** Format identifiers, signature paths, field mappings, and command translations originate from rule entries, never hardcoded in framework logic. Rules accept JSON only.
2. **Translators are code.** They execute conversions, but are strictly prohibited from mutating internal framework workflows. If write edges are genuinely required, the unit must elevate to a Mod and undergo Mod review.
3. **Artifacts are standard packages.** Converted outputs drop as standard Data Packs and Asset Packs, ingested via normal loading pipelines. The framework reserves no privileged ingestion paths for artifacts, and the Asset pipeline recognizes no special backdoors.

## Translation Boundaries

| Content | Translated? | Destination Output |
| :--- | :---: | :--- |
| Narrative: scripts, dialogues, branching choices, scene staging | Yes | Internal Script IR |
| Presentation Assets: character art, backgrounds, CGs, audio, UI skins | Yes | Asset Pack |
| UI Text: i18n tables | Yes | Asset Pack `lang` text tables |
| Gameplay Numerics: combat stats, skill attributes, progression costs | Yes | Data Pack entries |
| Gameplay Rules: combat loops, combo chains, damage calculation formulas | **No** | Implemented natively by gameplay Large Plugins |

**Gameplay rules are never translated.** Importing external game mechanics into data packs forces the framework to be dictated by external rules, breaking the ability to swap gameplay mechanisms. Built-in default gameplay systems must exist as **default entries in implementation positions**, never hardcoded into core mechanics.

**Binary parsing is never offloaded to JavaScript.** Binary container extraction and encoding decoders are implemented exclusively in Rust, compiled identically to WebAssembly (WASM) across web and Worker environments. JavaScript inside isolated Workers performs only text parsing and JSON mappings. Verbatim file copying does not count as decoding. In the absence of an appropriate decoder, the system explicitly reports "unsupported," rather than substituting an inaccurate approximation.

## Protocol Neutrality

Translation interfaces follow generic shapes; **signatures must not contain domain concepts tied to any specific external source**. Proprietary mechanism names or asset categories may only appear inside data pack entries, never in interface names, schema fields, or error definitions.

| Mandatory | Prohibited |
| :--- | :--- |
| Describe tasks using universal concepts: format IDs, rules, candidate implementations, resource budgets | Hardcoding external source proprietary nomenclature into service or codec interfaces |
| Reserve selection and dispatch slots for multiple input sources | Requiring framework core changes to add new input sources |
| Decouple rules from implementations, declaring capabilities per format | Assuming only one single format exists within the translator |
| Built-in version negotiation and namespacing | Mirroring raw external API shapes as internal framework protocols |

The initial phase integrates one input source, but interface signatures must reserve extension positions for subsequent sources. This is the concrete definition of "protocol neutrality," not an empty marketing phrase.

## Two Operating Modes

| Mode | Behavior | Applicable Scenario |
| :--- | :--- | :--- |
| **Offline Translation** | One-time conversion into internal packages, persisted to repository | **Default Mode**; pre-stageable, distributable, auditable |
| **Online Translation** | Real-time on-the-fly conversion, artifacts not persisted | Unconverted ad-hoc sources; mandatory isolated execution |

Offline mode produces inspectable, cacheable, reusable packages. Online mode seals complete packs in memory for the current session and retains normal directory reading, user-initiated loading, and trust checks. Online means runtime conversion rather than network downloading. The session belongs to the actual codec scope and unloads admitted outputs before releasing their bytes. Closing its dashboard hides the active session, which can be reopened and explicitly ended. See [in-memory outputs](/en/plugins/translate#in-memory-outputs-for-the-current-session).

## Complete Offline Translation Lifecycle

1. **Select Input**: User selects a directory or archive. Archives unpack into virtual directory sources; ZIP supports Store and Deflate algorithms only; ZIP64, multi-part, and encrypted archives are rejected as unsupported.
2. **Identify Format**: Calculates hit rate against signature paths declared in rules; confidence = hits ÷ total; zero-hit rules are omitted. Confidence below 100% requires explicit user confirmation.
3. **Select Translator**: Selects from candidates declaring support for the format in their manifest; translator must have been granted requisite capabilities.
4. **Isolated Execution**: Main thread reads inputs on behalf of the translator; translator code executes exclusively inside an isolated Worker. Wall-clock, input, and output budgets apply concurrently.
5. **Per-Pack Emission**: Each pack is committed individually without cross-pack transactions. Emitted files are organized into standard directory hierarchies with manifests generated automatically.
6. **Individual User Ingestion**: Successful generation **does not auto-load**. When a user selects an artifact, it undergoes normal admission checks, signature verification, and unsigned approval workflows.

Step 6 represents an uncompromised rule: **Generation grants no trust**. Successful translation only demonstrates format conversion completion, not trustworthiness.

## How Translators Are Executed

Translators register as codecs targeting the implementation position `translate:codec@1`:

- Registered exclusively via loader proxy entries, never swapped out dynamically by other units at runtime.
- Manifests must declare supported `formats`; runtime-exported `formats` must match manifest declarations, failing with `invalid` otherwise.
- Code unit entrypoint bytes serve strictly as Worker source code, never executed in the main realm.
- Workers load standard ECMAScript Modules (ESM), instantiate a constrained `read(path)` bridge, and call `decode(bytes, options)`.
- Main thread checks requested paths, payload sizes, and cumulative input budget against an approved directory snapshot; translators cannot expand their read scope.
- Granted capabilities attach only to the proxy registry entry, **never passing raw capability handles into Workers**.

A translator may issue at most 64 concurrent read requests. Each read counts at least 4 KiB against the input budget; zero-byte files cannot be read infinitely. Archive source queue depth is similarly capped at 64 items.

## Isolation and Budgets

| Budget Dimension | Default Value | Configurable Upper Limit |
| :--- | :--- | :--- |
| Wall-Clock Time | 30 minutes | 240 minutes |
| Input Data | 1 GiB | 8 GiB |
| Output Data | 1 GiB | 8 GiB |

- The isolated environment is spawned by a sandbox iframe disallowing same-origin access, which initializes a dedicated Worker; the main window communicates solely via MessageChannel passing messages and transferable buffers.
- Budget exhaustion aborts immediately, tearing down the isolated context and logging an alert without handing partial artifacts to the main thread.
- Archives enforce individual constraints: central directory up to 64 MiB, individual entry compressed/decompressed size up to 256 MiB each, decompression ratio capped at 100:1; input budget charges the maximum of actual bytes read or decompressed. Reading progresses sequentially with at most one entry in flight, queue capped at 64 items.
- Cancellation halts subsequent source reads, discarding late results.
- Input/output budgets are not hard memory limits on the browser process; memory allocated within the Worker remains governed by browser memory management—a known limitation.

For complete isolation mechanics, capability gates, and artifact verification, see [Isolated Execution](/en/architecture/isolation).

## Artifact Emission and Verification

Artifacts are verified systematically rather than trusting translator self-reporting:

| Verification Item | Procedure |
| :--- | :--- |
| File Origin | `copyFrom` operations must acquire raw bytes through the approved read channel, charged to input budget |
| File Hashes | Framework generates SHA-256 hashes from actual bytes, overriding translator-reported file tables |
| Manifest | Framework compiles standard `pack.json`, discarding translator-generated manifests |
| Classification | Rejects Data Packs and Asset Packs contaminated with code entrypoints, capability requests, or write edges |
| Output Budget | Final manifest bytes are charged against cumulative output budget |
| Per-Pack Limits | Individual file sizes, total file counts, and cumulative volumes are checked before delivering results |

When limits are exceeded, outputs are withheld from the main thread. Failure reasons map to standardized categories without displaying custom translator strings.

## Failures, Retries, and Cancellation

- Progress is reported across four distinct phases: identify, decode, copy, and emit, with UI displaying completed vs. total counts.
- Failure events provide phase, cause, error code, consumption metrics, and budget thresholds. Budget exhaustion uses fixed error codes alongside comparative budget stats.
- Users may adjust budget limits and retry upon budget exhaustion; emission failures can retry emission directly without re-running entire decoding pipelines.
- Cancellation during emission halts immediately, omitting subsequent packages; only one active emission or retry job may run concurrently.
- Cancellation does not forcibly terminate already dispatched external adapter reads, but suppresses delivery of late results.

## Current Implementation

Translation services, rule registration, loader proxies, isolated execution, emission, and archive decompression have contract coverage; isolation and decompression execute in browsers. The shell supports offline directories and in-memory outputs for the current session, sharing directory/ZIP selection, detection confirmation, progress, individual pack admission, and budget rules. The `caps:net-fetch` capability remains unavailable; memory sessions use inputs already approved for the current operation.

For phase scope and evidence, see [Current Status & Tests](/en/phases/status); for interface specifications, consult [Translate Large Plugin](/en/plugins/translate).

## See Also

- [Isolated Execution](/en/architecture/isolation): Iframe and Worker initialization, capability gates, and resource budgets.
- [Script IR](/en/concepts/ir): Internal representation model for translated scenarios.
- [Asset Pipeline](/en/architecture/asset): Why translated assets must manifest as standard Asset Packs.
- [Package Manifest](/en/reference/manifest): Manifest fields and validation requirements.
- [Trust & Signatures](/en/concepts/trust): Mandatory admission and approval workflows applied when loading artifacts.
