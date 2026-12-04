---
title: "License"
description: "AGPLv3 licensing for framework source code and original branding, third-party component licenses, and rules regarding third-party content."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/license) as the authoritative reference.
:::

# License

This page describes the licensing applicable to framework source code, brand assets, and third-party software components. This document does not constitute legal advice; specific rights and obligations are governed strictly by the respective license texts.

## Code: AGPLv3

Framework source code is licensed under the **GNU Affero General Public License v3.0**. The full text is available in the repository root `LICENSE`.

| You May | Under Conditions |
| :--- | :--- |
| Run, study, and modify the code | No additional permission required |
| Distribute verbatim or modified copies | Preserve copyright and license notices; accompany with AGPLv3 text |
| Distribute compiled binaries | Provide corresponding complete source code enabling recipients to rebuild and modify |
| Use for commercial purposes | Permitted, provided distribution complies with AGPLv3 |
| Charge a fee for distribution | Permitted; cannot restrict rights granted to recipients under AGPLv3 |

| You Cannot | Explanation |
| :--- | :--- |
| Distribute derivative works under proprietary closed-source licenses | AGPLv3 requires the entire derivative work (including network interaction use) to be licensed under AGPLv3 |
| Impose additional restrictions | Cannot place restrictions beyond those permitted by AGPLv3 |
| Use patents or contracts to impair user freedom | Terms conflicting with AGPLv3 cannot be imposed as conditions of distribution |

Pursuant to Section 7 of AGPLv3, Covered Material is governed by root `LICENSE-ADDITIONAL_TERMS-zh-CN.md` (v1.6.7-r4; English reference translation: `LICENSE-ADDITIONAL_TERMS-en.md`; engineering implementation guide: `IMPLEMENTATION-GUIDE.zh-en.md`; the Simplified Chinese Full Text prevails), which sets rules on provenance, Modified Version marking, anti-impersonation, conditional permissive-extension exemptions under Sections 9.5–9.6, and Project Identifiers. The unified four-section manifest of human authors, AI assistants, upstream/third-party code, and independent artwork, fonts, and project identifier assets is maintained in root `ASSETS_LICENSES.md`. Authorization for additional requirements and for Sections 9.5–9.6 additional permissions is verified separately per copyright holder; unconsented third-party materials remain governed by their existing valid licenses. Strictly private internal operations without external distribution or network interaction do not trigger AGPLv3 source disclosure.

## Brand Assets and Application Icons

Original Weftale branding and application icons are licensed alongside the project under **AGPLv3**; redistributions must preserve applicable notices. This grant does not substitute for third-party licenses, nor does it grant trademark ownership.

Platform icons covering Desktop, Android, and iOS are generated from the project logo; generation instructions and asset sources are documented in `src-tauri/icons/README.md`.

## Third-Party Components

The following external software components are used within the framework, each governed by its respective upstream license:

| Component | Purpose | License | License File Location |
| :--- | :--- | :--- | :--- |
| [Cordis](https://cordis.moe/) | Plugin kernel & lifecycle orchestration | MIT | [Runtime third-party notices](https://github.com/CyberNova2333/weftale/blob/main/public/licenses/runtime-dependencies.txt) |
| [Tauri](https://tauri.app/) | Desktop and mobile host runtime | MIT / Apache-2.0 | Bundled with package |
| [PixiJS](https://pixijs.com/) | Stage Pixi compositor, loaded on demand | MIT | [Runtime third-party notices](https://github.com/CyberNova2333/weftale/blob/main/public/licenses/runtime-dependencies.txt) |
| [@noble/ed25519](https://github.com/paulmillr/noble-ed25519) | Verification of historical signatures and lists | MIT | `public/licenses/noble-ed25519.txt` |
| @noble/post-quantum | Verification of current list roots and signing keys | MIT | `public/licenses/noble-post-quantum.txt` |
| [miniz_oxide](https://github.com/Frommi/miniz_oxide) | Deflate decompression within `acgcore` | MIT / Apache-2.0 / Zlib | Bundled with crate |
| Source Han Sans SC, Source Code Pro | Built-in trust page typography | SIL Open Font License 1.1 | `src/trust/fonts/` |
| Unicode confusables 18.0.0 | Publisher name confusable character validation | Unicode License | `build/unicode/` |
| Anime.js 4.5.0 | Documentation site motion and scroll animations | MIT | `docs-site/.vitepress/theme/vendor/animejs/LICENSE.md` |
| IBM Plex Sans, JetBrains Mono | Documentation site body and code typography | SIL Open Font License 1.1 | `docs-site/.vitepress/theme/fonts/` |

When distributing compiled artifacts, preserve third-party attribution notices and license copies; never overwrite them with the project's AGPLv3 license, nor confuse their terms with authorization to use project brand assets.

## Third-Party Content

The repository hosts only framework source code and **strictly excludes third-party content**:

- Excludes story scripts, game logic, images, audio, fonts, video, or game archives from specific input sources;
- Excludes data packs, asset packs, or translation artifacts converted from third-party content;
- Test fixtures exclusively use self-authored minimal synthetic datasets.

The built-in sample "A Belated Letter" bundled with artifacts is an original creative work designed to exercise branching, flags, and chapter transitions. All rights, permissions, and regulatory compliance obligations regarding user-provided input assets and resulting data/asset packs rest entirely with you; ensure you possess legitimate rights to use and transform external materials before distribution.

If copyrighted content accidentally enters the repository, notify maintainers immediately without further redistribution or processing. File notices via [Feedback Channels](/en/project/feedback).

## Frequently Asked Questions

| Question | Answer |
| :--- | :--- |
| Can I use the framework for commercial projects? | Yes; distribution of framework code, original branding, and icons must comply with AGPLv3, and third-party components follow their respective licenses. |
| Must I open-source my modifications? | AGPLv3 source distribution obligations are triggered upon external distribution or network interaction; strictly local private use does not trigger disclosure requirements. |
| Can I distribute pre-built binaries only? | No; you must provide corresponding complete source code alongside binaries. |
| Must Plugins or Mods use AGPLv3? | Depends on whether the extension constitutes a derivative work under copyright law; independent works aggregate differently from tightly coupled derivatives. Consult legal counsel for specific determinations. |
| What license governs this documentation site? | Original prose expressly licensed by its rights holders for the official documentation site is also available under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). You may share, adapt and commercially reuse it. Credit the author and source, link the license and indicate changes. Share adaptations under the same or a compatible license. Code examples, themes, third-party materials, fonts and marks retain their respective terms. |
| Where can I inspect third-party licenses? | Refer to the locations listed in the "Third-Party Components" table above; notices bundled within build artifacts carry equal legal effect. |

If you have questions regarding licensing or brand asset usage, review this page first; if uncertainties persist, inquire via [Feedback Channels](/en/project/feedback). Authorship and signing requirements for contributing code are detailed in [Contributing](/en/project/contributing).
