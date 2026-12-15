---
title: "About"
description: "Positioning of the Weftale user & creator guide, two-tier split with weftale-spec, provenance, and licensing."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/about) as the authoritative reference.
:::

# About

This site is the public user and creator guide for **Weftale** (published at <https://docs.cbnv.me/weftale/>, paired with the public web preview at <https://weftale.cbnv.me/>). To keep onboarding approachable while preserving rigorous engineering specs, Weftale documentation follows a **two-tier structure**:

- **Surface User & Creator Guide (This site, `weftale/docs-site`)**: installation, launch commands, UI walkthroughs, Web vs. Native comparisons, plain-language concepts, FAQs, troubleshooting, and release status.
- **Standalone Specs & Contracts Site ([`weftale-spec`](https://docs.cbnv.me/weftale-spec/))**: five-domain ADRs, JSON Schemas, golden conformance vectors, property-based tests, and detailed RPM / Guard / Signing / Asset / GC contracts.
- **Engineering Code Guide (`repo-docs/` inside the repository)**: codebase walkthroughs and module maps for contributors debugging core files directly.

All content reflects committed source code and verified test output. This site **never publishes private drafts, rule indices, internal audit logs, private endpoints, or secrets**.

## Site Sections

| Section | Audience | What It Covers |
| :--- | :--- | :--- |
| **Getting Started (`guide/`)** | Players, evaluators, first-time builders | Prerequisites, build/run commands, UI tour, Web vs Native comparison, FAQ, troubleshooting |
| **Core Concepts (`concepts/`)** | Story/art creators, pack users | Five-domain overview, distinguishing packs/skins/plugins/mods/profiles, understanding trust prompts, plain glossary |
| **Project & Releases (`project/`)** | Release watchers, contributors | [Current Status](/en/project/status), [Changelog](/en/project/changelog), [Contributing](/en/project/contributing), [Feedback](/en/project/feedback), and [License](/en/project/license) |
| **Deep Specs (`weftale-spec`)** | Engine & plugin engineers | [Weftale Specs & Contracts](https://docs.cbnv.me/weftale-spec/) |

## Discrepancies Between Docs and Code

Check [Current Status & Tests](/en/project/status) and [Changelog](/en/project/changelog) first. When documentation lags behind code:

1. Committed source code, `contract.ts`, and dual-runtime tests serve as ground truth;
2. Report discrepancies via [Feedback Channels](/en/project/feedback) with page path and code/test references.

## Disclaimer & Licensing

- Documentation is provided as-is; framework code and original branding terms are defined in root `LICENSE` and [License](/en/project/license).
- Bundled fonts and third-party libraries retain their original upstream licenses (listed in [License](/en/project/license)).
- Neither the repository nor this site ships third-party commercial scripts or media; the bundled demo story is original, and users remain responsible for the compliance of external assets they load.
