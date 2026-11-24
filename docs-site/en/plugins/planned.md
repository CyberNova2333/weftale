---
title: Planned Large Plugins
description: Registration interfaces, milestone phases, and active status for the planned Online large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/planned) as the authoritative reference.
:::

# Planned Large Plugins & Subsequent Batch Interfaces

With Phase 5 Batches 1–2 landed (Online foundation, open REST/JSON v1 protocol, host-owned credential vault, `account:auth` authentication, `update:hotfix` hotfix distribution, and remote signing-list sync), all 16 large plugins in the repository now have a `contract.ts` and participate in the Root Plugin Manifest (RPM). For the landed `online@1` contract and Batches 1–2 endpoint reference (12 endpoints), see [Online Large Plugin](/en/plugins/online); this page summarizes the remaining Phase 5 Batches 3–4 interfaces that have not yet entered `src/core/online/contract.ts`.

## Summary Table

| Large Plugin | Milestone Phase | Contract Version | Current Status | Source Directory |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | `online@1` | In Progress (Batches 1–2 verified; Batches 3–4 unimplemented) | `src/core/online/` (see [Online](/en/plugins/online)) |

Batches 1–2 register only the concretely implemented `account:auth`, `update:hotfix`, `online:resolve-endpoint`, `account:on-login`, `update:on-progress`, and `net:transport@1` in `src/core/online/contract.ts`. The table below distinguishes the landed Batches 1–2 surface from planned Batches 3–4 interfaces.

## Common Boundaries

- Planned interfaces for subsequent batches do not enter the RPM until implemented and declared in `src/core/online/contract.ts`; the framework never allocates empty placeholder services.
- Third parties cannot introduce new large plugins. New gameplay mechanics must reside under Extra's `gameplay:module@1` implementation slot, provided as small plugins or mods.
- Planned interfaces do not equal available interfaces; until registered in `contract.ts`, unimplemented names should not be referenced in code or package manifests.

## Online (Live Services & Operations) Batch Breakdown

### Responsibilities

Responsible for user accounts and authentication, distribution and hotfixes, social features, live events and schedules, gacha systems, payment processing, in-game mail, and announcements; not responsible for local saves or offline player progress.

### Public Interfaces

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `account:auth` | Service | Method-level (`read: public`, `admin: closed`) | Accounts, login, transfer, and real-name verification (**Batch 1 landed**; see [Online](/en/plugins/online)) |
| `update:hotfix` | Service | Method-level (`read: public`, `admin: closed`) | Hotfix distribution and remote signing-list sync (**Batch 2 landed**; see [Online](/en/plugins/online)) |
| `online:resolve-endpoint` | Mechanism slot | `trusted` | Logical endpoint resolution (**Batch 1 landed**) |
| `account:on-login` | Notification | — | Session state change notification (**Batch 1 landed**) |
| `update:on-progress` | Notification | — | Live hotfix transfer and installation progress (**Batch 2 landed**) |
| `net:transport@1` | Implementation slot | `trusted` (`selectPolicy: 'never'`) | Network transport adapter (**Batch 1 landed**) |
| `liveops:schedule` | Service | Pending specification | Events and operational schedules (Batch 3 planned, unimplemented) |
| `liveops:on-event` | Notification | — | Live-ops, mail, and announcement events (Batch 3 planned, unimplemented) |
| `social:*` | Service family | Pending specification | Social features (Batch 3 planned, unimplemented) |
| `gacha:*` | Service family | Pending specification | Gacha lottery mechanisms (Batch 4 planned, unimplemented) |
| `payment:*` | Service family | Pending specification | Payment transactions (Batch 4 planned, unimplemented) |
| `gacha:resolve-pool` | Mechanism slot | `trusted` | Gacha pool resolution (Batch 4 planned, unimplemented) |
| `gacha:rng@1` | Implementation slot | Pending specification | Gacha randomness generator (Batch 4 planned, unimplemented) |
| `payment:provider@1` | Implementation slot | Pending specification | Payment gateway provider (Batch 4 planned, unimplemented) |

### Key Semantics and Boundaries

- Credentials and sensitive capabilities must reside on the host side, with the web realm receiving sanitized results only; protocol examples use the reserved domain `https://api.example.invalid` and record zero proprietary endpoints or server configurations.
- `update:hotfix` may not update large plugins, nor may it update the Root Plugin Manifest; hotfixes may patch only the four mutable unit tiers and bundles (enforced via dual manifest and archive hard guards and verified by automated tests in Batch 2).
- Accounts, gacha, and payments involve user trust and transparency rights; explicit permissions, auditing, and failure rollback policies must be registered before implementation.
- Payment provider credentials must never enter the browser realm, plugin manifests, or documentation.

### Current Implementation Scope

- **Completed (Batches 1–2)**: `online@1` foundation, open REST/JSON v1 protocol (12 endpoints), 23 centralized error codes, host-owned credential vault (Tauri Rust `online-vault.json` + `ureq` + streaming staging downloads and web isolated trust origin IndexedDB), `account:auth`, `account:on-login`, `online:resolve-endpoint`, `net:transport@1`, `update:hotfix`, `update:on-progress`, remote signing-list sync, download overlay and monotonic aggregate progress bar, topbar route capsule, and standalone Settings "Download Routes" and "Account" panels.
- **Unimplemented (Batches 3–4)**: Live events and announcements (`liveops:schedule`, `liveops:on-event`), social features (`social:*`), and gacha/payments (`gacha:*`, `payment:*`).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Registration rules for implementation slots, multi, and single.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Write edge constraints mandatory for landing planned plugins.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Why third parties cannot add large plugins to the RPM.
- [Phase 3 Gameplay and Content](/en/phases/phase-3): Milestone boundaries for Explore, Growth, Collection, and Extra.
- [Phases 4–6 Platform, Online, and Authoring](/en/phases/phase-4-6): Milestone phase for Online.
- [Master Plugin Index](/en/plugins/): Complete listing of landed and planned large plugins.
