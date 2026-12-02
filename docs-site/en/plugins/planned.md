---
title: Planned Large Plugins
description: Registration interfaces, milestone phases, and active status for the planned Online large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/planned) as the authoritative reference.
:::

# Planned Large Plugins & Subsequent Batch Archive

With all four batches of Phase 5 landed (open REST/JSON v1 foundation, account auth, hotfix distribution & remote signing-list sync, live-ops/mail/social, and Batch 4 gacha & payments) and Phase 6 `Author` also closed as Completed, all 16 large plugins in the repository have a `contract.ts` and participate in the Root Plugin Manifest (RPM). See [Online Large Plugin](/en/plugins/online) for the complete `online@1` reference and all 36 endpoints, and [Author Large Plugin](/en/plugins/author) for the authoring/localization/operations studio; this page remains as an Online batch rollout archive with zero unimplemented large plugins remaining.

## Summary Table

| Large Plugin | Milestone Phase | Contract Version | Current Status | Source Directory |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | `online@1` | Completed (All Batches 1–4 verified; no remaining Online batches) | `src/core/online/` (see [Online](/en/plugins/online)) |

Batches 1–4 register `account:auth`, `update:hotfix`, `liveops:schedule`, `liveops:mail`, `social:friends`, `social:profile`, `gacha:pools`, `gacha:draw`, `payment:catalog`, `payment:orders`, `online:resolve-endpoint`, `gacha:resolve-pool`, `account:on-login`, `update:on-progress`, `liveops:on-event`, `social:on-update`, `gacha:on-result`, `payment:on-order`, `net:transport@1`, `gacha:rng@1`, and `payment:provider@1` in `src/core/online/contract.ts`. The table below summarizes the delivered rollout.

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
| `liveops:schedule` | Service | Method-level (`read: public`, `admin: closed`) | Events and operational schedules (**Batch 3 landed**; see [Online](/en/plugins/online)) |
| `liveops:mail` | Service | Method-level (`read: public`, `admin: closed`) | System mailbox and idempotent claim receipts without modifying local Save (**Batch 3 landed**) |
| `liveops:on-event` | Notification | — | Live-ops, mail, and announcement events (**Batch 3 landed**) |
| `social:friends` | Service | Method-level (`read: public`, `admin: closed`) | Friends, search, requests, and blocklist (**Batch 3 landed**; see [Online](/en/plugins/online)) |
| `social:profile` | Service | Method-level (`read: public`, `admin: closed`) | Own and peer public profiles and support squads (**Batch 3 landed**) |
| `social:on-update` | Notification | — | Friends and profile change events (**Batch 3 landed**) |
| `gacha:pools`, `gacha:draw` | Service | Method-level (`read: public`, `admin: closed`) | Gacha pool catalog, rate disclosure, server draw, spark exchange, and offline simulation (**Batch 4 landed**, never mutates local Save) |
| `payment:catalog`, `payment:orders` | Service | Method-level (`read: public`, `admin: closed`) | Storefront catalog, isolated currency balances, orders & Rust loopback / trust-origin HMAC-SHA256 callback verification (**Batch 4 landed**) |
| `gacha:resolve-pool` | Mechanism slot | `trusted` | Pool display metadata override (**Batch 4 landed**, re-sanitized via `sanitizeGachaPool`) |
| `gacha:on-result`, `payment:on-order` | Notification | — | Draw/spark result and sanitized order status broadcasts (**Batch 4 landed**) |
| `gacha:rng@1` | Implementation slot | `trusted` (`selectPolicy: 'never'`) | Local simulation RNG slot (**Batch 4 landed**) |
| `payment:provider@1` | Implementation slot | `trusted` (`selectPolicy: 'never'`) | Payment provider slot (**Batch 4 landed**, never silently falls back to built-in vault) |

### Key Semantics and Boundaries

- Credentials and sensitive capabilities must reside on the host side, with the web realm receiving sanitized results only; protocol examples use the reserved domain `https://api.example.invalid` and record zero proprietary endpoints or server configurations.
- `update:hotfix` may not update large plugins, nor may it update the Root Plugin Manifest; hotfixes may patch only the four mutable unit tiers and bundles (enforced via dual manifest and archive hard guards and verified by automated tests in Batch 2).
- Permission boundaries, callback rollback rules, and zero-local-Save-mutation invariants for accounts, gacha, and payments are registered in `contract.ts` and verified by automated shared contracts.
- Payment provider credentials and one-time callback secrets stay strictly inside the Rust host or isolated trust origin channel and never enter the browser shell realm, manifests, or documentation.

### Current Implementation Scope

- **Completed (Batches 1–4)**: `online@1` foundation, open REST/JSON v1 protocol (36 endpoints), 32 centralized error codes, host-owned credential vault, restricted auth proxy & 17 `Callers::TrustFrame`-restricted `host.online.*` Rust routes (incl. `host.online.payment.*` loopback HMAC-SHA256 verification and Web `trust-origin-redirect` WebCrypto verification), `account:auth`, `account:on-login`, `online:resolve-endpoint`, `net:transport@1`, `update:hotfix`, `update:on-progress`, remote signing-list sync, download overlay & monotonic aggregate progress bar, `liveops:*`, `social:*`, `gacha:*`, `payment:*`, `gacha:resolve-pool`, `gacha:on-result`, `payment:on-order`, `gacha:rng@1`, `payment:provider@1`, topbar Online Hub / Gacha / Store modals & route capsule, and standalone Settings "Download Routes" and "Account" panels.
- **Unimplemented**: None (all four batches of Phase 5 and Phase 6 `Author` are Completed; see [Author Large Plugin](/en/plugins/author) for studio tooling).

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Registration rules for implementation slots, multi, and single.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Write edge constraints mandatory for landing planned plugins.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Why third parties cannot add large plugins to the RPM.
- [Phase 3 Gameplay and Content](/en/phases/phase-3): Milestone boundaries for Explore, Growth, Collection, and Extra.
- [Phases 4–6 Platform, Online, and Authoring](/en/phases/phase-4-6): Milestone phase for Online.
- [Master Plugin Index](/en/plugins/): Complete listing of landed and planned large plugins.
