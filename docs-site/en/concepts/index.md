---
title: "Core Concepts & Five-Domain Ecosystem"
description: "Plain-language overview of how Weftale separates the player runtime, editor studio, extension shop, server, and contract specs."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/) as the authoritative reference.
:::

# Core Concepts & Five-Domain Ecosystem

You do not need to memorize kernel state machines before playing or authoring stories in Weftale. This section gives plain answers to the three questions most players and creators ask:

1. **Why is Weftale split across several focused projects?**
2. **What is the difference between a story pack, media/skin pack, plugin, and mod?**
3. **Why does loading external packages open a confirmation dialog?**

## Five-Domain Overview

To keep standalone game builds lean while giving creators full tooling, the ecosystem divides cleanly into five responsibilities:

| Domain | Plain-Language Role | What It Means for You |
| :--- | :--- | :--- |
| **`weftale` (Client + Distribution)** | **Game player & packager** | The runtime you launch and distribute; trims away unwanted online/shop/dev modules per game profile |
| **`weftale-studio` (Editor IDE)** | **Dedicated creation studio** | Visual story blocks, media, translations, and skin workspace; like a programming IDE, it stays out of final game releases |
| **`weftale-extension-shop`** | **Extension catalog & storefront** | Optional catalog and review hub; publishers may enable official/custom shops or disable them completely |
| **`weftale-server` (Optional Backend)** | **Accounts, cloud saves & telemetry** | Required only for online games; purely offline single-player stories run with zero server dependencies |
| **`weftale-spec` (Contracts Hub)** | **Engineering reference book** | Holds JSON Schemas, ADRs, conformance tests, and wire specifications so this user site stays approachable |

## Guide to This Section

| Page | Question Answered | Deeper Technical Spec |
| :--- | :--- | :--- |
| [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) | How Data Packs, Asset Packs, Skin Packs, Plugins, Mods, and Distribution Profiles differ | [Classification (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/classification) · [Distribution Profile (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/distribution/profile) |
| [Trust Prompts & Safety Basics](/en/concepts/safety-and-trust) | Why some packs require signatures and re-approval while safety screens cannot be skinned | [Signing & TOFU (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/security/signing-and-tofu) · [Same-Realm Boundary (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/adr/ADR-0004-same-realm-trust-boundary) |
| [Plain-Language Glossary](/en/concepts/glossary) | Everyday explanations for "Orphan GC", "Isolated Trust Origin", "Virtual Path", and "IR" | [Full Technical Glossary (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/glossary) |

## Four Everyday Rules to Remember

1. **Zero bundled third-party IP**: The repository ships only the engine and an original demo story; you always control what external packs get loaded locally.
2. **Visual skins never touch security dialogs**: Skin and asset packs can restyle story screens, dialog boxes, and buttons, but security confirmation frames always stay immune.
3. **Approving code requires trusting the author**: Only approve executable Plugins or Mods from sources you trust, and always inspect file-change summaries when an unsigned pack updates.
4. **Uninstalling a pack will not wipe unrelated saves**: Even when you remove a chapter pack, unrelated saves remain intact and leftover progress flags are protected against silent deletion.
