---
title: "Trust Prompts & Safety Basics"
description: "Why trust prompts appear, how to read file diff alerts, why safety dialogs ignore custom skins, and realistic boundaries for extensions."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/safety-and-trust) as the authoritative reference.
:::

# Trust Prompts & Safety Basics

When importing local packs or authorizing advanced extension behaviors, Weftale displays a plain confirmation screen anchored in its own isolated container. This dialog protects you from silent tampering and hidden permission requests.

## Why Did a Trust Dialog Appear?

| Trigger Condition | What It Means | How to Decide |
| :--- | :--- | :--- |
| **Signed publisher outside the official manifest (TOFU)** | Cryptographically signed and untampered, but not on the bundled official roster | If you recognize and trust the author, trusting once remembers their key fingerprint |
| **First-time unsigned Data/Asset pack** | Common for community translations, scripts, or local drafts | Codeless data and media packs cannot execute scripts; approve if you trust the download source |
| **Unsigned pack modified after approval** | File digest changed since you last approved it | **Check the per-file diff list, timestamp, and writer** carefully—added story `.json` or textures are normal; unexpected `.js` code should be rejected |
| **Same publisher name, different key** | A previously trusted author name now presents a different public key | **High-caution alert**: inspect both full key fingerprints and official-list status before replacing trust |
| **Sensitive capability or protected write request** | Unit asks for file-read access or deep mechanic hooks | Review the explicit permission items and approve only when expected |

## Built-In Safety Guarantees

1. **Focus defaults to "Reject", and `Esc` / Back always rejects** so accidental double-taps never approve unknown code.
2. **Short confirmation cooldown**: Approval buttons lock briefly so prompts cannot be rush-clicked.
3. **Completely isolated & immune to UI skins**: Trust screens always use bundled built-in fonts and styling (and a separate origin on web builds), blocking malicious font packs from visually spoofing author names.
4. **Revocable anytime**: Open **Trust Management** in the top bar to inspect or clear saved publisher keys.

## Honest Security Expectations

::: warning Approving Code ≠ Sandboxed Black Box
- **Valid signature ≠ harmless code**: A cryptographic signature proves *who shipped the bytes* and *that nothing changed in transit*, not that an author's script is bug-free or benign.
- **Same JavaScript realm for Plugins & Mods**: Format translators (`codec`) are strictly sandboxed in isolated Workers, whereas approved Plugins and Mods share memory with the player runtime. Only authorize code from authors you trust.
:::

## Developer Links (`weftale-spec`)

For post-quantum algorithms (`ML-DSA-65` / `SLH-DSA`), UTS #39 homoglyph protections, dual-origin IndexedDB isolation, and Guard schemas:

- [Signing Chains, Post-Quantum Baseline & TOFU (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/security/signing-and-tofu)
- [Loader Pipeline & Two-Phase Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard)
- [Trust Boundaries & Right-to-Know Charter (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/trust-and-audit)
- [ADR-0004: Same-Realm Trust Boundary (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/adr/ADR-0004-same-realm-trust-boundary)
