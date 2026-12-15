---
title: "Feedback Channels"
description: "How to submit effective feedback: self-inspection, issue classification, reproduction templates, and confidential security vulnerability reporting."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/project/feedback) as the authoritative reference.
:::

# Feedback Channels

The goal of feedback is to make problems reproducible, localizable, and verifiable. This page outlines preliminary checks, what constitutes an actionable feedback report, and why security vulnerabilities must never be disclosed publicly.

## Three Steps Before Filing Feedback

1. **Check FAQ & Troubleshooting**: Review [FAQ](/en/guide/faq) and [Troubleshooting](/en/guide/troubleshooting) first; common installation, build, browser, and host differences are already documented.
2. **Search Existing Issues**: Search the repository Issue tracker for error strings, plugin names, and key symptoms to avoid duplicate tickets.
3. **Confirm Version and State**: Cross-check against [Current Status & Tests](/en/project/status) and [Changelog](/en/project/changelog) to confirm whether the feature is currently "Testing", "In Progress", or "Planned".

If behavior differs between Web and Tauri runtimes, document outcomes on both platforms independently rather than assuming one implies the other.

## Where to Submit Feedback

| Channel | Purpose |
| :--- | :--- |
| Issue tracker on [Code Repository](https://github.com/CyberNova2333/weftale) | Bugs, extension compatibility issues, documentation defects, feature proposals |
| Maintainer contact listed on repository profile | Security vulnerabilities, credential leaks, or privacy issues |
| This documentation site | Read-only; report documentation errors via GitHub Issues, not on-site comments |

Inspect repository Issue templates and label definitions before submitting. If templates are unavailable, structure your report using the elements below.

## Elements of an Effective Feedback Report

| Element | What to Include | What to Avoid |
| :--- | :--- | :--- |
| Environment | OS & version, browser or WebView version, runtime mode (Web or Tauri), Node / Rust versions | "Doesn't work on Windows" |
| Version | Repository branch and commit date, or build artifact timestamp; page path for doc issues | "Latest version" |
| Steps to Reproduce | Minimal numbered steps from startup to reproduction | "Clicked around and it crashed" |
| Expected Behavior | What you expected to occur and what documentation/contract specifies it | "Should work normally" |
| Actual Behavior | Observed symptom, error messages, error reason codes | "Showed an error" |
| Logs | Sanitized snippets of console logs, host terminal output, or test logs | Massive unannotated log dumps |
| Frequency | Consistent / Intermittent / Only occurs under specific sequences | "Sometimes" |
| Scope | Affected plugins, extension units, data packs, or asset packs; platform specificity | "The entire framework is broken" |

Supporting materials significantly accelerate resolution:

- **Minimal reproduction package**: Contains only the script, manifest, and assets strictly required to trigger the issue, using self-authored test data.
- **Comparative evidence**: Differences in behavior between Web and Tauri runtimes, between rendering backends, or across different browsers.
- **Timeline**: When the issue first appeared and whether previous builds worked correctly.

## Issue Categorization

| Category | Typical Content | Reporting Focus |
| :--- | :--- | :--- |
| **Defect / Bug** | Crashes, hangs, state corruptions, lost save files, contract test failures | Reproduction steps, logs, blast radius, rollback viability |
| **Extension Compatibility** | Data/asset pack or plugin/mod load failure; write edge rejected; version mismatch | Manifest, declared write scopes, error reason codes, signature status |
| **Documentation Defect** | Discrepancy with code, broken links, non-reproducible steps, conflicting terms | Page path, quoted snippet, intended behavior with evidence |
| **Feature Proposal** | New capabilities, usability enhancements, performance optimizations | Use case, current friction points, desired behavior, willingness to implement |
| **Security Vulnerability** | Signature bypass, privilege escalation, isolation breakout, credential leak, path traversal | Never disclose details publicly; use private channels |

Categorization does not need to be absolute, and maintainers will triage appropriately; however, misfiling a bug as a feature proposal delays resolution. When documentation conflicts with code, code and automated tests serve as truth; cite source files and test results in the Issue.

## Template: Reproducible Bug Report

```text
Title: [Bug] Brief description of symptom and scope

Environment:
- OS:
- Runtime: Web / Tauri
- Browser or WebView:
- Build date or git branch:

Steps:
1.
2.
3.

Expected:

Actual:

Logs (Sanitized):

Frequency:

Additional Context: (Platform specificity, relation to specific extension units)
```

Keep the title focused on observable symptoms rather than speculative root causes; describe hypotheses in the body and mark them as such. Never post personal local absolute paths, user credentials, access tokens, private keys, or third-party copyrighted content.

## Confidential Security Vulnerability Reporting

Security vulnerabilities must **never** be posted to public Issues with exploitable details, exploit scripts, affected data dumps, or unpatched endpoints. Follow this procedure:

1. Contact the maintainer privately using the contact information on the repository profile; if the platform offers private vulnerability reporting or security advisories, use that feature.
2. Specify the affected component, version/date, vulnerability type, scope of impact, reproduction prerequisites, and proposed remediation.
3. Provide only the minimum information required to assess the vulnerability; do not attach third-party personal data, active credentials, or wide-scale scanner logs.
4. Keep details confidential until a fix is released, and avoid testing against environments you do not own.
5. Coordinate the timing and disclosure text with maintainers after confirmation.

If third-party components are involved, specify the component name and version to cross-reference their upstream advisories; do not expose internal configurations in the process.

## After Submitting Feedback

- Maintainers triage reports into Bug / Extension / Docs / Proposal / Security; requests for clarification will be posted in the ticket.
- Fix acceptance is determined by code commits, dual-runtime contract tests, and [Changelog](/en/project/changelog) updates, rather than informal comments.
- If feedback modifies public architectural conventions, related documentation pages are synchronized; to contribute code or documentation changes, see [Contributing](/en/project/contributing).
- For questions regarding licensing and brand usage, review [License](/en/project/license) first before opening an Issue.
