---
title: "About"
description: "Positioning of the documentation site, content provenance, retention of design drafts, documentation versioning, and disclaimers."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/about) as the authoritative reference.
:::

# About

This site serves as the official public documentation for **Weftale**, currently hosted prior to domain binding. It is authored for three primary audiences: users seeking to run the framework, authors creating extension packages, and contributors reading or modifying framework source code.

This site is **not a mirror of internal design drafts**, nor does it publish raw drafts, internal numbering schemes, or internal audit logs. Design drafts are preserved strictly on the developer's local machine as the project's internal authority; this site rewrites verified, public conclusions into reader-facing documentation.

## Site Positioning

| Dimension | Description |
| :--- | :--- |
| Content Scope | Installation and running, concepts and specifications, system architecture, Large Plugin API references, phase roadmaps, reference materials, project collaboration |
| Exclusions | Verbatim design drafts, internal rule indices, audit logs, internal endpoints, server configs, private keys, or access credentials |
| Target Audience | End users, extension authors, code and documentation contributors |
| Architecture | Pure static site built with VitePress, defaulting to domain root |
| Features | Local search, last updated timestamps, light and dark themes |
| Not Provided | User accounts, comments, uploads, or online editing; feedback is handled via repository Issues |

The content is organized into the following layers:

```text
Guide         Installation, running, first run, FAQ, troubleshooting
Concepts      Four-tier model, policy and write edges, slots, trust, translation layer, Script IR, packaging
Architecture  Large plugins, RPM, loading and guard, asset pipeline, orphan data, naming, platform matrix, isolation
Plugins       15 implemented Large Plugins and 1 planned Large Plugin
Roadmap       Phases 0–6 and current test status
Reference     IR Schema, error reason codes, package manifests, glossary, decision summaries
Project       Contributing, feedback, license, changelog, about
```

## Content Provenance

| Source | Role |
| :--- | :--- |
| Repository source code, `contract.ts`, and plugin `README.md` files | Interface names, contract versions, implementation states, and behavioral boundaries |
| Contract tests, unit tests, and build artifacts | Factual basis for determining "Completed / Testing / In Progress / Planned" |
| Public architectural conventions | Conceptual models, design tradeoffs, naming conventions, and roadmap phases |
| Public repository changelogs | Bug fixes and verification results documented in [Changelog](/en/project/changelog) |
| Site build configuration | Navigation, sidebar layout, search indexing, and page last updated timestamps |

Information architecture draws from established documentation patterns, but page prose is entirely rewritten for this project without copying internal materials.

## Retention of Design Drafts

- Design drafts are retained exclusively on the developer's local machine and **never enter the repository, nor are they uploaded to this site or any public host**.
- This site does not reference internal draft chapter numbers, item identifiers, discussion ticket IDs, rule fingerprints, or version echo formats.
- Authority to modify design drafts belongs to the developer; interface, criterion, or terminology changes must be registered in drafts before code changes are made. This internal discipline does not alter public reader workflows.
- If this site diverges from internal drafts, drafts represent internal design intent; however, **public behavior is governed by code and tests**, and this documentation will be corrected accordingly.

## Discrepancies Between Docs and Code

First check [Current Status & Tests](/en/phases/status) and [Changelog](/en/project/changelog) to verify whether the discrepancy relates to an un-synchronized page. If inconsistencies persist:

1. Repository source code, `contract.ts`, and dual-runtime contract tests serve as authoritative ground truth;
2. Submit a documentation defect via [Feedback Channels](/en/project/feedback), citing page path, existing text, and verifiable evidence of intended behavior;
3. Never cite stale documentation pages as justification for implementation bugs or compatibility claims.

## Documentation Versioning

This documentation site does not maintain standalone SemVer numbers. Recent brand, technical naming, storage boundary, and deployment updates represent targeted synchronization without advancing the entire site baseline. The original content baseline is **2026-10-19**; verified changes are listed in [Changelog](/en/project/changelog). Every build displays the last updated timestamp in the footer, with search indices generated at build time; sitemaps will be generated once production URLs are finalized.

When citing content, include the page path and date of access. Structural reorganizations or status changes are documented in [Changelog](/en/project/changelog); synthetic version numbers are avoided, and build dates are not presented as product release tags.

## Disclaimer

- Site content is provided as-is without warranty; framework licensing and liability limitations are defined in `LICENSE`.
- Implementation status evolves continuously, and pages may temporarily lag behind code commits; tests and committed code serve as truth.
- Nothing on this site constitutes legal advice; for licensing and commercial usage questions, review [License](/en/project/license) and consult legal counsel if necessary.
- External links point to third-party resources; this project assumes no responsibility for third-party availability, accuracy, or privacy practices.
- Rights and regulatory compliance for user-supplied input assets, data packs, asset packs, and translation artifacts remain the sole responsibility of the user; the repository hosts zero third-party content.

## Branding and Third-Party Content

- Framework source code, original Weftale branding, and application icons are licensed under GPLv3; redistributions must retain applicable notices.
- Third-party components used by this project (Cordis, Tauri, PixiJS, @noble/ed25519, miniz_oxide, Anime.js, fonts, Unicode confusables) are subject to their respective original licenses, as detailed in [License](/en/project/license).
- Neither the repository nor this site hosts third-party story scripts, media assets, audio/video, or game binaries; built-in samples are original works.

## Maintenance and Contact

This documentation site is maintained in lockstep with framework code. If you encounter errors, broken links, or prose conflicting with code behavior, please file a report through [Feedback Channels](/en/project/feedback); to contribute code or documentation changes, review [Contributing](/en/project/contributing). Security vulnerabilities must never be posted publicly; follow the confidential disclosure process outlined on the feedback page.
