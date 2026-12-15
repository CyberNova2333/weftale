---
title: "Packs, Skins & Extensions"
description: "How to tell Data Packs, Asset Packs, Skin Packs, Plugins, Mods, Bundles, and Distribution Profiles apart."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/packs-and-extensions) as the authoritative reference.
:::

# Packs, Skins & Extensions

Whether you are loading a `.zip` shared by a creator or exporting your own project from the studio, you will run into four extension tiers plus terms like Skin Pack, Bundle, and Distribution Profile. Here is a quick, practical guide.

## Four Core Package Types

| Tier | Contains Code? | Typical Contents | Risk & Signature Rule |
| :--- | :---: | :--- | :--- |
| **Data Pack (`datapack`)** | No | New story chapters, choices, character/item stat definitions | Low risk; unsigned allowed in release with first-time user approval |
| **Asset Pack (`resourcepack`)** | No | Backgrounds, character sprites, BGM, voice lines, fonts, `lang` tables, UI skins | Lowest risk (visuals/audio & allowlisted styles only; never alters UI layout behavior or security dialogs) |
| **Plugin (`plugin`)** | **Yes** | New dialog/choice renderers, extra story commands, save backends, optional mini-games | **Executes code**; valid publisher signature mandatory in release builds |
| **Mod (`mod`)** | **Yes** | Alters built-in gameplay rules, condition logic, staging pipelines, or audio mixing | **Highest impact**; mandatory signature in release plus compatible framework version window |

### Quick Litmus Test: Story Content vs. Visual Assets

Ask: *"If I delete this pack, does part of the story logic or choices break or vanish?"*

- **Yes** (missing chapter or branch logic) → **Data Pack**.
- **No** (story keeps working, just missing portraits, music, or translation text) → **Asset Pack**.

## Bundles and Skin Packs

- **Bundles (`bundle`)**: When a project combines media/translations, story graphs, and optional signed command plugins, exporting produces one Bundle directory or `.zip`. On import, Weftale unpacks and inspects each unit separately so a script cannot hide quietly inside a media pack.
- **Skin Packs**: Customize design tokens, 9-slice frames, and allowlisted control styling. Skins never run behavioral code and cannot skin security dialogs or remove system navigation controls.

## What Is a Distribution Profile?

When packaging a **finished standalone commercial or fan game**, creators often do not want Mod loaders, online storefronts, or telemetry inside the player build. A **Distribution Profile** lets publishers configure these switches at build time so disabled subsystems are cleanly pruned out—and the studio editor never enters player builds.

## Developer Links (`weftale-spec`)

For manifest schemas, automated `.variants.json` selection, pluggable slots, and build-time pruning closures:

- [Unit Classification & Write-Edge Criteria](https://docs.cbnv.me/weftale-spec/concepts/classification)
- [Slots, Policy & Dependency Cascade](https://docs.cbnv.me/weftale-spec/concepts/slots-and-policy)
- [Packages, Translation & Neutrality](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation)
- [Script IR Schema](https://docs.cbnv.me/weftale-spec/specs/runtime/script-ir)
- [Distribution Profile Schema](https://docs.cbnv.me/weftale-spec/specs/distribution/profile)
