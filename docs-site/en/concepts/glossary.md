---
title: "Plain-Language Glossary"
description: "Everyday explanations of terms encountered when running, importing packs, or adjusting settings; deep engineering specs live in weftale-spec."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/glossary) as the authoritative reference.
:::

# Plain-Language Glossary

If you come across unfamiliar terms in settings, logs, or import dialogs, start here. For full machine-checked definitions and code field tables, visit the [Technical Glossary (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/glossary).

## Packs & Content

| Term | Everyday Meaning |
| :--- | :--- |
| **Data Pack (`datapack`)** | A codeless pack containing story scripts, branches, or stat tables |
| **Asset Pack (`resourcepack`)** | A codeless pack providing images, sprites, BGM, voices, fonts, `lang` translation tables, or UI skins |
| **Plugin (`plugin`)** | An executable extension adding a new capability implementation without altering built-in rules |
| **Mod (`mod`)** | An executable extension hooking into allowed override points to alter core mechanics |
| **Bundle (`bundle`)** | A single folder or `.zip` packaging assets, story data, and optional signed command plugins together—still checked piece-by-piece on import |
| **Translation Layer** | An isolated converter that turns external formats into standard Weftale data and asset packs |
| **Auto Variants (`.variants.json`)** | An optional sidecar file selecting alternate media files by active language or device performance tier |
| **Script IR** | Weftale's neutral internal story graph and instruction format |

## UI, Trust & Saves

| Term | Everyday Meaning |
| :--- | :--- |
| **Isolated Trust Origin** | A separate security frame/origin dedicated to trust confirmations so the shell and extensions cannot forge approvals |
| **TOFU (Trust on First Use)** | Remembers a non-official signed publisher's key fingerprint on first approval so future updates with the same key require no repeat prompt |
| **Key Conflict** | A pack using a known publisher name arrives with a different key fingerprint—requires manual review before trusting |
| **Security-Critical UI** | Trust, diff, revocation, and irreversible delete confirmation screens; permanently locked against custom skins or fonts |
| **Manual / Auto / Quick Slots** | 20 manual saves (`01`–`20`), 10 rotating read-only auto-saves (`auto-01`–`auto-10`), and 6 rotating quick-saves (`F5`/`F9`) |
| **Orphan Data & GC** | Leftover flags or caches from an uninstalled pack; protected progress is never deleted silently and only stripped after explicit two-step confirmation |
| **Distribution Profile** | Build-time switches letting publishers prune unwanted mods, shop, online, or telemetry modules cleanly from player builds |

> [!TIP]
> Looking up an uppercase error code (`GUARD_*`, `LOADER_*`, `RPM_*`, `IR_*`)? Full auto-generated tables of invariants and error codes are hosted at [`weftale-spec`](https://docs.cbnv.me/weftale-spec/).
