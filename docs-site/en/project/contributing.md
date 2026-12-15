---
title: "Contributing"
description: "Collaboration guidelines for Weftale: branching and commits, languages, test gates, interface change procedures, and content hygiene."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/contributing) as the authoritative reference.
:::

# Contributing

This page is written for individuals modifying framework code, test fixtures, or this documentation site. If you intend to author extension packages, start with [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) and [Weftale Specs (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/); if you simply want to run the project, see [Quick Start](/en/guide/).

::: tip Before Getting Started
Authoritative specifications follow committed `contract.ts` files and documented phase gates; unpublished internal drafts and uncommitted workspace changes do not represent delivered APIs. Changes to interfaces, criteria, or terminology must align with phase specifications before code implementation.
:::

## Repository and Local Environment

| Item | Details |
| :--- | :--- |
| Code Repository | <https://github.com/CyberNova2333/weftale> |
| Runtime | Node.js 24.x; Rust stable 1.82 or higher |
| Extra Target | `rustup target add wasm32-unknown-unknown` (required for offline `acgcore` build) |
| Environment Setup | See [Requirements](/en/guide/requirements); for build and run commands, see [Installation & Build](/en/guide/install) |
| Verification | Complete a full local build and test pass before committing; do not judge correctness by visual inspection alone |

## Language and Terminology Conventions

| Scope | Requirement |
| :--- | :--- |
| Repository prose, comments, commit messages, and user-facing error messages | Consistently Chinese; avoid arbitrary English-Chinese mixed phrasing in sentence structures |
| Code identifiers | Variables, functions, fields, types, and file basenames must be in English |
| Core terminology | Consistently use: "Input Source", "Translation Layer", "Data Pack", "Asset Pack", "Plugin", "Mod", "Large Plugin", "Small Plugin", "Mechanic Slot", "Slot", "Write Edge", "Policy" |
| Implementation status | Strictly restricted to: "Completed / Testing / In Progress / Planned"; "Completed" requires passing dual-platform contract tests |
| External content | Never author instructions targeting specific external IP or franchises; descriptions must use neutral technical terms |

## Branching and Commits

### Branch Strategy

- Push directly to `main`; do not create long-lived feature branches, and do not use pull request workflows.
- Do not push to branches named after AI agents; local development uses official repository branches.

### Commit Granularity

- **One feature per commit**: do not bundle unrelated bug fixes, formatting changes, or documentation edits into a single commit.
- Every commit must pass all tests (`pnpm test` all green); commits touching `src-tauri/` must additionally compile cleanly.
- Incidental bug fixes must be explicitly itemized in the commit message body rather than silently sneaked in.

### Commit Title Format

```text
type(scope): Chinese description
```

| Type | Purpose |
| :--- | :--- |
| `feat` | New feature |
| `fix` | Bug fix |
| `chore` | Build scripts, dependencies, maintenance |
| `ci` | CI pipeline configuration |
| `test` | Tests and test fixtures |
| `docs` | Documentation updates |
| `refactor` | Refactoring without external behavioral changes |

### Commit Message Body

The message body must clearly state four things: what was changed, why it was changed, whether anything else was fixed incidentally, and what remains for human follow-up. Omit unfounded fields; never invent speculative values.

### Authorship and Signing

- The commit author must be the repository owner; AI assistants are credited exclusively via the `Co-authored-by` trailer using a generic name, without specifying model tiers, versions, or conversation links.
- Every non-initial commit must use **SSH signing**; unsigned commits are rejected.
- Never use shared generic AI signing keys; when generating keypairs, keep the private key locally and register only the public key with the repository owner.
- Never alter author or committer metadata on existing commits.

### Red Light Protocol

The repository includes local pre-commit and pre-push guardrails (`guardrails/`) checking commit messages, contents, and push targets. The following situations are considered red lights and require halting to fix the root cause immediately without bypassing:

| Red Light | Required Action |
| :--- | :--- |
| Commit message or diff intercepted by guardrail | Modify wording, remove sensitive info, or fix trailers per prompt, then re-commit |
| Unsigned commit or signed with generic key | Configure and register your personal SSH signing key, then re-sign |
| Push rejected | Verify whether target branch is permitted; correct before retrying |
| Test suite failure | Fix or revert the commit; never pile additional changes on top of red tests |

Never use `--no-verify`, `-n`, `--no-gpg-sign`, or overwrite `core.hooksPath` to bypass checks; never commit access tokens, keys, or credentials.

## Test Gates

| Modification Scope | Minimum Passing Criteria |
| :--- | :--- |
| Any commit | `pnpm test`, `pnpm run typecheck` |
| `src-tauri/` | `cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel`, verifying clean compilation |
| `acgcore/` | `cargo test --manifest-path acgcore/Cargo.toml --offline` |
| Host behavior, native routing, file exports | Launch debug host and execute smoke scripts per instructions in `test/host/` |
| Web-only behavior | `pnpm run test:node` and `pnpm run test:web` for localized debugging, validated finally by `pnpm test` |

- Contract tests must pass across both web and host runtimes; passing a single platform cannot be recorded as "Completed".
- Real runs are mandatory after modifying paths, arguments, permissions, or export rules; compilation, unit tests, contract tests, and physical device verification are recorded separately without substituting for one another.
- Environments without system Edge can set `ADV_TEST_BROWSER=webkit|chromium|firefox` for Playwright browsers; proxy and loopback handling in restricted networks follow README guidance.

## Interface and Terminology Changes

Interfaces and public names represent formal commitments. Changes must proceed in the following order:

1. **Update Design Agreement First**: Submit proposed interfaces, fields, error codes, or terminology changes to the developer for authorization and registration in design agreements; never write code before agreement registration.
2. **Update Contracts**: Modify `contract.ts` and entrypoint implementations in affected Large Plugins.
3. **Synchronize Specs & Docs**: Update schemas, contracts, and naming in [`weftale-spec`](https://docs.cbnv.me/weftale-spec/) first (see [Plugin Model & Naming (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/plugin-model) and [Spec Evolution (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/governance/spec-evolution)), then update user-facing guides here if workflows changed (code walkthroughs live in `repo-docs/README.md`).
4. **Supplement Contract Tests**: Ensure both runtimes pass tests covering valid paths, rejection paths, and reason codes.
5. **No Speculative Placeholders**: Do not reserve empty plugins, interfaces, or slots for speculative future needs; add them only when backed by concrete implementations.

Newly added "prohibited / forbidden" conventions must provide alternative pathways or architectural rationales; omitting both renders registration incomplete.

## Dependencies and Third-Party Content

- Keep runtime dependencies minimal; demonstrate necessity and obtain developer approval before adding dependencies, pinning versions strictly.
- When incorporating third-party software, confirm license compatibility and preserve original license texts in established repository locations; see [License](/en/project/license).
- The repository hosts framework code only: never commit third-party scripts, media, audio/video, game packages, or converted data packs; test fixtures must use self-authored minimal datasets.
- If copyrighted content accidentally enters the repository, notify the developer immediately without redistributing or processing it further.

## Documentation Contributions

- This site uses VitePress with pages located in `docs-site/`; every page starts with an H1 header, optionally configured with frontmatter `title` and `description`.
- Internal links must use absolute paths without `.md` extensions, pointing only to routes in the sitemap; cross-link related pages.
- Express content through structured tables, procedural steps, and concise bullet points rather than verbatim copying of internal drafts; use tables, lists, or interactive diagrams.
- Run `pnpm run docs:build` to verify builds; when documentation conflicts with code, code and automated tests serve as truth, reported to maintainers via [Feedback Channels](/en/project/feedback).

## Pre-Commit Checklist

- [ ] Commit is scoped to a single feature/fix with appropriate granularity
- [ ] Code comments, commit bodies, and docs follow language rules; identifiers in English
- [ ] `pnpm test` and `pnpm run typecheck` are fully green
- [ ] Rust tests pass if `src-tauri/` or `acgcore/` were touched
- [ ] Interface or terminology changes are registered in design agreements; contract tests pass on both runtimes
- [ ] Related documentation pages synchronized; internal links resolve cleanly
- [ ] Zero third-party copyrighted content, private keys, internal endpoints, or machine-specific absolute paths
- [ ] Commit title follows `type(scope): description`; commit is SSH-signed
- [ ] No bypass switches (`--no-verify`, etc.) were used

## Contribution Licensing

Do not modify authorship or signatures on existing published commits. Pursuant to Section 1.7 of root `LICENSE-ADDITIONAL_TERMS-zh-CN.md` (English reference: `LICENSE-ADDITIONAL_TERMS-en.md`), submitting a contribution confirms you hold the requisite rights and agree that contributions to first-party Covered Material are licensed under GNU AGPLv3 (`LICENSE`) together with the Additional Terms (including Sections 9.5–9.6 where applicable), with any standalone assets listed in `ASSETS_LICENSES.md`.
