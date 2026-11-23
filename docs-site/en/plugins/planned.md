---
title: Planned Large Plugins
description: Registration interfaces, milestone phases, and active status for the planned Online large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/planned) as the authoritative reference.
:::

# Planned Large Plugins & Subsequent Batch Interfaces

With Phase 5 Batch 1 landed (Online foundation, open REST/JSON v1 protocol, host-owned credential vault, and `account:auth` account authentication), all 16 large plugins in the repository now have a `contract.ts` and participate in the Root Plugin Manifest (RPM). For the landed `online@1` contract and Batch 1 endpoint reference, see [Online Large Plugin](/en/plugins/online); this page summarizes the remaining Phase 5 Batches 2–4 interfaces that have not yet entered `src/core/online/contract.ts`.

## Summary Table

| Large Plugin | Milestone Phase | Contract Version | Current Status | Source Directory |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | `online@1` | In Progress (Batch 1 verified; Batches 2–4 unimplemented) | `src/core/online/` (see [Online](/en/plugins/online)) |

Batch 1 registers only the concretely implemented `account:auth`, `online:resolve-endpoint`, `account:on-login`, and `net:transport@1` in `src/core/online/contract.ts`. The table below distinguishes the landed Batch 1 surface from planned Batches 2–4 interfaces.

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
| `account:auth` | Service | Method-level (`read: public`, `write: ask-on-use`, `admin: trusted`) | Accounts, login, transfer, and real-name verification (**Batch 1 landed**; see [Online](/en/plugins/online)) |
| `online:resolve-endpoint` | Mechanism slot | `trusted` | Logical endpoint resolution (**Batch 1 landed**) |
| `account:on-login` | Notification | — | Session state change notification (**Batch 1 landed**) |
| `net:transport@1` | Implementation slot | `public` (`selectPolicy: 'never'`) | Network transport adapter (**Batch 1 landed**) |
| `update:hotfix` | Service | Pending specification | Dynamic hotfixes (Batch 2 planned, unimplemented) |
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
- `update:hotfix` may not update large plugins, nor may it update the Root Plugin Manifest; hotfixes may patch only content and assets explicitly designated as updateable.
- Accounts, gacha, and payments involve user trust and transparency rights; explicit permissions, auditing, and failure rollback policies must be registered before implementation.
- Payment provider credentials must never enter the browser realm, plugin manifests, or documentation.

### Current Implementation Scope

- **Completed (Batch 1)**: `online@1` foundation, open REST/JSON v1 protocol, centralized error codes, host-owned credential vault (Tauri Rust `online-vault.json` + `ureq` and web isolated trust origin IndexedDB), `account:auth`, `account:on-login`, `online:resolve-endpoint`, `net:transport@1`, topbar route capsule, and standalone Settings "Download Routes" and "Account" panels.
- **Unimplemented (Batches 2–4)**: Hotfix distribution (`update:hotfix`), live events and announcements (`liveops:schedule`, `liveops:on-event`), social features (`social:*`), and gacha/payments (`gacha:*`, `payment:*`).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Registration rules for implementation slots, multi, and single.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Write edge constraints mandatory for landing planned plugins.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Why third parties cannot add large plugins to the RPM.
- [Phase 3 Gameplay and Content](/en/phases/phase-3): Milestone boundaries for Explore, Growth, Collection, and Extra.
- [Phases 4–6 Platform, Online, and Authoring](/en/phases/phase-4-6): Milestone phase for Online.
- [Master Plugin Index](/en/plugins/): Complete listing of landed and planned large plugins.
