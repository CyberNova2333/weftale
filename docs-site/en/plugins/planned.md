---
title: Planned Large Plugins
description: Registration interfaces, milestone phases, and active status for the planned Online large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/planned) as the authoritative reference.
:::

# Planned Large Plugins

This page summarizes Online, the sole large plugin that has not yet entered the codebase. It exists strictly as an interface registration in design documents; no corresponding `contract.ts` exists in the repository, and it is excluded from the Root Plugin Manifest (RPM). For already landed Gallery, Quests, and Shop features, see [Collection](/en/plugins/collection).

## Summary Table

| Large Plugin | Milestone Phase | Contract Version | Current Status | Source Directory |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | — | Unimplemented | Not established |

Online does not yet possess a `contract.ts` and is excluded from the RPM, meaning it has no active contract version. The table below reproduces the services, notifications, mechanism slots, and implementation slots registered in design specifications; specific fields, invocation sequences, error behaviors, and write edge rules are not yet specified and are not speculated upon here.

## Common Boundaries

- Online is excluded from the Root Plugin Manifest; boot manifest and entry hash validations do not inspect it.
- Third parties cannot introduce new large plugins. New gameplay mechanics must reside under Extra's `gameplay:module@1` implementation slot, provided as small plugins or mods.
- Planned interfaces do not equal available interfaces; until a corresponding `contract.ts` is established, these names should not be referenced in code or package manifests.
- Status is standardized as "Unimplemented" across the board, without splitting individual interfaces into "In Testing" or "In Progress".

## Online (Live Services & Operations)

### Responsibilities

Responsible for user accounts and authentication, distribution and hotfixes, social features, live events and schedules, gacha systems, payment processing, in-game mail, and announcements; not responsible for local saves or offline player progress, with reconciliation rules between online state and local progress not yet documented.

### Public Interfaces

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `account:auth` | Service | Unspecified in design doc | User accounts and authentication |
| `update:hotfix` | Service | Unspecified in design doc | Dynamic hotfixes |
| `social:*` | Service family | Unspecified in design doc | Social and friends features |
| `liveops:schedule` | Service | Unspecified in design doc | Events and operational schedules |
| `gacha:*` | Service family | Unspecified in design doc | Gacha lottery mechanisms |
| `payment:*` | Service family | Unspecified in design doc | Payment transactions |
| `online:resolve-endpoint` | Mechanism slot | `trusted` | Endpoint resolution |
| `gacha:resolve-pool` | Mechanism slot | `trusted` | Gacha pool item resolution |
| `liveops:on-event` | Notification | — | Live operations event notification |
| `account:on-login` | Notification | — | User authentication event notification |
| `net:transport@1` | Implementation slot | Unspecified in design doc | Network transport adapter |
| `gacha:rng@1` | Implementation slot | Unspecified in design doc | Gacha randomness generator |
| `payment:provider@1` | Implementation slot | Unspecified in design doc | Payment gateway provider |

### Key Semantics and Boundaries

- Credentials and sensitive capabilities must reside on the host side, with the web realm receiving results only; this page records zero endpoints, protocols, or server configurations.
- `update:hotfix` may not update large plugins, nor may it update the Root Plugin Manifest; hotfixes may patch only content and assets explicitly designated as updateable.
- Accounts, gacha, and payments involve user trust and transparency rights; explicit permissions, auditing, and failure rollback policies must be registered before implementation.
- Payment provider credentials must never enter the browser realm, plugin manifests, or documentation.

### Current Implementation Scope

- **Unimplemented**: All services, mechanism slots, notifications, and implementation slots.
- **Unimplemented**: Account protocols, hotfix boundaries, social features, events, gacha, payments, and in-game mail announcements.
- Belongs to Phase 5; development begins after Phase 4 platform adaptations conclude.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Registration rules for implementation slots, multi, and single.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Write edge constraints mandatory for landing planned plugins.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Why third parties cannot add large plugins to the RPM.
- [Phase 3 Gameplay and Content](/en/phases/phase-3): Milestone boundaries for Explore, Growth, Collection, and Extra.
- [Phases 4–6 Platform, Online, and Authoring](/en/phases/phase-4-6): Milestone phase for Online.
- [Master Plugin Index](/en/plugins/): Complete listing of landed and planned large plugins.
