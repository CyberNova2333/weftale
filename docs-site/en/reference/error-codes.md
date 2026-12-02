---
title: Error Reason Codes
description: Reference table of rejection codes, pending codes, runtime codes, generic messages, and guard:report logging boundaries.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/reference/error-codes) as the authoritative reference.
:::

# Loading & Runtime Error Codes

Error reason codes are centrally defined in `src/shared/codes.ts`. Load evaluations have only three outcomes: allow, reject, or pending user adjudication; runtime has an additional set of codes that do not participate in loading evaluation.

A rejected unit receives only the **code** and its **generic message**; it never receives reference values such as hashes, target names, internal paths, or publisher key fingerprints. `guard:report` uses "Unit ID + Code + Timestamp" as its base fields, with UTC milliseconds for the timestamp; audit entries may additionally carry `target`, `action`, `replacedBy`, and `deprecatedSince` metadata. These control-plane records are not returned to rejected units. For evaluation workflows and logging boundaries, refer to [Loading Pipeline & Guard](/en/architecture/loader-guard).

## How to Read This Table

- **Rejection** is a terminal outcome; the unit will not proceed to mounting.
- **Pending Adjudication** is not a terminal outcome: the loader remains suspended waiting for user response, re-reads relevant trust snapshots upon receiving the reply, and re-evaluates.
- **Runtime Codes & Audit Codes** do not count as load rejections: runtime codes are excluded from `guard:report`, while audit codes (`AUDIT_CODES`) are logged to `guard:report` for traceability without rejecting admission or incrementing rejection counts.
- The "Generic Message" in the table is the exact and complete text exposed to units and UI; the wording for a given code never varies based on specific triggers.

## Rejection Codes (REJECT_CODES)

| Code | Trigger Stage | Generic Message |
| :--- | :--- | :--- |
| `LOADER_MANIFEST_INVALID` | Manifest parsing, content verification | Unit manifest cannot be parsed or contents do not match manifest |
| `LOADER_VERSION_UNSATISFIED` | Version resolution | Unit manifest format version is not supported |
| `GUARD_RPM_HASH_MISMATCH` | Boot | Root Plugin Manifest validation failed, refusing boot |
| `GUARD_ROOT_ENTRY_MISMATCH` | Boot | Root plugin identity verification failed, refusing boot |
| `GUARD_CONTRACT_INCOMPATIBLE` | Admission evaluation | Unit contract version is incompatible with current framework |
| `GUARD_IR_UNSUPPORTED` | Admission evaluation | Unit script IR version is not supported |
| `GUARD_SLOT_UNDECLARED` | Admission evaluation | Unit slot position is not declared within Root Plugin Manifest |
| `GUARD_POLICY_CLOSED` | Admission evaluation | Unit attempted to write to a closed target |
| `GUARD_CLASSIFICATION_MISMATCH` | Admission evaluation | Unit classification does not match contents or declared write edges |
| `GUARD_CAP_UNAVAILABLE` | Admission evaluation | Required capability for unit is unavailable in current environment |
| `GUARD_BUDGET_EXCEEDED` | Admission evaluation, asset validation | Unit exceeded resource budget |
| `GUARD_ISOLATION_REQUIRED` | Admission evaluation | This unit type must execute within an isolated environment |
| `GUARD_SIGNATURE_INVALID` | Signature verification | Signature verification failed: unit has very likely been modified by a third party |
| `GUARD_UNSIGNED_IN_RELEASE` | Signature verification | Release builds do not accept unsigned code units |
| `GUARD_PUBLISHER_REVOKED` | Signature verification | Publisher key has been revoked |
| `GUARD_NAME_FORBIDDEN_CHAR` | Admission evaluation | Publisher name contains forbidden characters |
| `GUARD_NAME_CONFUSABLE` | Admission evaluation | Publisher name is visually indistinguishable from existing publisher, or mixes scripts |
| `GUARD_NAME_CHARSET` | Admission evaluation | Publisher name does not satisfy character set requirements |
| `GUARD_DECODE_PATH_FORBIDDEN` | Admission evaluation | Data packs and asset packs must not affect decoding paths |
| `GUARD_SECURE_UI_OVERRIDE` | Admission evaluation | Security-critical UI is not affected by asset packs |
| `GUARD_SLOT_REPLACE_TAKEN` | Admission evaluation | Mechanism slot replacement position is already occupied |
| `GUARD_SLOT_NAME_TAKEN` | Admission evaluation | Implementation position already contains an implementation with the same name |
| `GUARD_INDETERMINATE` | Admission evaluation | Evaluation conditions incomplete, rejected per specification |
| `LOADER_USER_DECLINED` | Post-adjudication | User declined this unit |
| `LOADER_POST_CHECK_FAILED` | Post-load verification | Post-load verification detected actual behavior mismatching declaration; unloaded |
| `LOADER_REGISTRY_CYCLE` | Mount, writing to registry | Entries written by unit form a cyclic reference with existing entries |
| `GUARD_PERSISTENCE_UNDECLARED` | Admission evaluation | Code unit did not declare cleanability (persistence) |
| `LOADER_UNLOADED` | Loading in progress | Unloaded before load completion; current load operation aborted |

Key boundaries often confused:

- `GUARD_SIGNATURE_INVALID` vs. `GUARD_UNSIGNED_IN_RELEASE`: The former indicates a signature is present but failed verification; the latter indicates no signature exists whatsoever. A verification failure must never be mischaracterized as "third-party original".
- `LOADER_MANIFEST_INVALID` is also used when content changes post-verification, or file listings mismatch the manifest; it does not indicate "unsupported format version", which is `LOADER_VERSION_UNSATISFIED`.
- `LOADER_POST_CHECK_FAILED` is not an admission rejection: the unit entered mounting, but was subsequently unloaded after discrepancies were discovered.
- `LOADER_UNLOADED` aborts the current load and does not emit a "unit loaded" notification.
- `GUARD_INDETERMINATE` enforces fail-closed: any anomaly or missing reference resolves here, never guessing or allowing through.

## Pending Codes (PENDING_CODES)

| Code | Generic Message | When It Occurs |
| :--- | :--- | :--- |
| `GUARD_PUBLISHER_UNLISTED` | Publisher is not in the official manifest, user confirmation required | Signature is valid, but publisher is unlisted; recorded via TOFU upon user consent |
| `GUARD_PUBLISHER_KEY_CONFLICT` | Same publisher name appeared with a different key, user adjudication required | Same publisher name already has another recorded key; recorded key functions normally, newcomer is suspended |
| `GUARD_UNSIGNED_UNAPPROVED` | Unsigned unit requires user approval | Unsigned unit lacks an approval record, or archive hash differs from previous approval |
| `GUARD_CONSENT_REQUIRED` | Permissions requested by unit require user consent | Missing per-unit consent: requires user-consented capability or `trusted` write target, or archive hash changed / requested scope expanded |

Multiple pending codes can occur concurrently—for example, a unit whose publisher is unlisted and simultaneously requests sensitive capabilities. The UI must list each pending reason individually; a single "agree" action must not cover unpresented items. Adjudication outcomes affect only the current load; user rejection results in `LOADER_USER_DECLINED`.

## Audit Codes (AUDIT_CODES)

Audit codes record non-rejecting governance events in `guard:report` with metadata such as `target`, `action`, and optional migration hints (`replacedBy`, `deprecatedSince`); they **are never rejection causes** and do not block unit mounting or selection.

| Code | Generic Message | When It Occurs |
| :--- | :--- | :--- |
| `AUDIT_TRUSTED_WRITE_ON` | Unit override on higher-trust target is now active | A write edge or elevated action targeting a `trusted` slot/method activates |
| `AUDIT_TRUSTED_WRITE_OFF` | Unit override on higher-trust target has been removed | The unit unloads or its tracked `trusted` override is detached |
| `AUDIT_DEPRECATED_SLOT` | Unit registered an implementation position in deprecation retention | An extension registers an implementation slot marked `deprecated: true` during its N-1 compatibility window (admitted with a migration warning) |

## Runtime Codes (RUNTIME_CODES)

| Code | Description | Handling |
| :--- | :--- | :--- |
| `SCRIPT_UNKNOWN_COMMAND` | Script referenced a command provided by no unit, execution stopped | Current playback terminates; inspect command namespace or supply a provider; `optional` commands do not trigger this code |
| `TRANSLATE_BUDGET_EXCEEDED` | Translation job exceeded its budget, aborted and staged files cleaned; may retry with higher budget | Isolated environment destroyed, staged files cleaned; user can increase wall-clock, input, or output budget in UI and retry |

Runtime codes are not logged to `guard:report` and do not alter unit load states. `SCRIPT_UNKNOWN_COMMAND` applies strictly to "no provider registered"; staging commands lacking an executor fall back to graceful degradation without reporting this code.

## Boundaries of GENERIC_MESSAGES

`GENERIC_MESSAGES` covers all rejection and pending codes, while `RUNTIME_MESSAGES` covers runtime codes. They jointly adhere to:

1. Describing only the problem category, never including hashes, filenames, target names, publisher key fingerprints, internal paths, or timestamps.
2. Maintaining invariant message text regardless of different triggers for the same code, preventing internal reference values from leaking to rejected units.
3. Allowing the UI to present additional user-friendly context, but strictly prohibiting echoing reference values from `guard:report` back to extension units.
4. Treating codes as stable contracts; adding or altering semantics requires synchronizing `src/shared/codes.ts` with this documentation.

## Code Entry Points & Queries

| Location | Content |
| :--- | :--- |
| `src/shared/codes.ts` | `REJECT_CODES`, `PENDING_CODES`, `AUDIT_CODES`, `RUNTIME_CODES`, `GENERIC_MESSAGES`, `AUDIT_MESSAGES`, `RUNTIME_MESSAGES` |
| `KernelControl.report()` | Shell control plane: obtained at boot via `KernelConfig.onControl`, not registered as extension service; returns records based on `{ unitId, code, at }`, with UTC milliseconds for `at`; audit records may include the action and deprecation metadata described above |
| `guard:report.entries()` | Read-only service: visible strictly within Kernel's own isolate scope, contents identical to `report()` |
| `kernel:loader` | Exposes only `units()`, `pending()`, `authorize()`; does not provide `report()` |
| `kernel:on-unit-rejected` | Payload `{ id, code }`; uses fixed placeholder value when ID cannot be recognized |
| `LoadOutcome` | Success yields `{ status: "loaded", id, kind, notices }`, rejection yields `{ status: "rejected", id?, code }` |

Related pages: [Loading Pipeline & Guard](/en/architecture/loader-guard), [Package Manifest & Layout](/en/reference/manifest), [Script IR v1 Schema](/en/reference/ir-schema), [Trust & Signatures](/en/concepts/trust), [Kernel](/en/plugins/kernel).
