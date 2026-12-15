---
title: "Frequently Asked Questions"
description: "High-frequency questions across installation, runtime, extensions, and testing: version requirements, ports, trust adjudication, plugins and mods, hot updates, and skipped tests."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/guide/faq) as the authoritative reference.
:::

# Frequently Asked Questions

This page groups answers by "Installation / Runtime / Extensions / Testing", reflecting strictly what current code can support. For implementation coverage boundaries, consult [Current Status & Tests](/en/project/status).

## Installation

### Is Node.js 24.x strictly required?

The baseline for development and testing is Node.js 24.x; the repository is verified on Windows and Linux using 24.21. Versions below 24 have not been validated against project dependencies and build scripts; if encountering build or test anomalies, switch to 24.x before reporting.

```bash
node --version
pnpm --version
```

Dependencies are pinned via `pnpm-lock.yaml`. Use pnpm consistently without mixing npm or yarn, and never delete the lockfile without prior impact evaluation. For full prerequisites, see [Requirements](/en/guide/requirements).

### Is Rust required even if I only run the web client?

Yes. The web build compiles `acgcore` into `wasm32-unknown-unknown` via `build/acgcore-plugin.ts`, which triggers even when not building the Tauri desktop host. If Rust or the wasm32 target is missing, both `pnpm run dev` and `pnpm run build:debug` will fail during the build step.

You only need stable Rust 1.82 or higher, with the target installed:

```bash
rustup target add wasm32-unknown-unknown
```

### What should I do if `pnpm install` fails or hangs?

First diagnose the category of the issue:

| Symptom | Primary Check |
| :--- | :--- |
| Version resolution failure, malformed dependency tree | Ensure Node is 24.x; verify no package manager mixing |
| Download timeout or certificate error | Check npm registry, network proxy, and TLS settings |
| Installation succeeds but subsequent build fails | Inspect Rust toolchain, wasm32 target, and Cargo cache |

Prefer reinstalling directly from the lockfile:

```bash
pnpm install --frozen-lockfile
```

If proxy variables (`http_proxy` / `https_proxy`) are present, ensure they do not intercept npm registry traffic or local loopback addresses. For concrete steps, see [Troubleshooting](/en/guide/troubleshooting).

### Why does the repository contain no third-party content?

The repository hosts only framework code, original samples, and self-authored minimal synthetic test fixtures. Third-party scripts, images, audio, fonts, and distribution packages are strictly prohibited from entering git tracking; external content is selected and loaded locally by users on their own devices. This avoids copyright and distribution entanglements while ensuring automated tests do not depend on external sources.

The built-in sample "A Belated Letter" is an original data pack demonstrating dialogue, choices, flags, and chapter branching, without stage images or audio. Its manifest is located at `builtin/framework.sample/pack.json`.

## Runtime

### What is `http://localhost:5174/`? Why can't I access the application there?

Port 5174 serves the isolated-origin trust page, not a second application entrypoint. The shell embeds this page via iframe and communicates over a private MessageChannel; it is displayed only when user adjudication is required or trust management is invoked. Navigating to it directly renders only the trust page container (or an empty page awaiting host connection) and will not launch the game.

The development server must run both origins concurrently. Running only 5173 or changing 5174 breaks the isolated-origin security relationship. For port configuration details, see [Installation, Running & Building](/en/guide/install).

### What are the differences between Web and Tauri runtimes?

Core framework behavior is isomorphic; differences reside strictly in host-level capabilities:

| Feature | Web Runtime | Tauri Runtime |
| :--- | :--- | :--- |
| External Package Loading | File picker for directory/ZIP; lists saved packs if OPFS available | Native file picker; scans `packs/` in app data directory |
| Translation Artifact Persistence | Written to site-private storage only when OPFS, Web Locks, and the file handle’s `createWritable` method exist | Written directly to `packs/` in application data directory |
| Trust Storage | IndexedDB within trust page's isolated origin | Secure application data file managed on Rust host |
| Code Unit Execution | Dynamic `import()` via `blob:` URL | One-time `advmod` custom protocol URL |
| Rendering & Audio | Canvas / Pixi and Web Audio | Identical web frontend hosted within system WebView |

Plugins and Mods share the same JavaScript realm as the framework in both runtimes, without sandboxing. For everyday usage differences, see [Web vs Native App](/en/guide/platforms), or visit [Host Matrix (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/platform/host-matrix).

### Why can't the web client export translation artifacts?

Web export requires OPFS, Web Locks, and the file handle’s `createWritable` method. When a required write capability is missing, the framework reports that artifact export is unsupported; existing OPFS artifacts remain readable, and external directories or ZIPs can still be loaded. Use a browser with the complete write capabilities or the Tauri host.

### Why do saved packages or file handles disappear?

On the web, incomplete artifacts are purged only after 24 hours with no active writers; the completed package list is capped at 10,000 entries. On Tauri, staging artifacts are garbage-collected after 1 hour of idle time, package lists are capped at 10,000 items, and unaccessed file handles expire after 24 hours upon the next registration. These boundaries prevent unbounded disk growth.

### Why does web production building require two origin parameters?

At runtime, the shell and trust page must reside on distinct HTTPS origins. Run `pnpm run build:web -- --shell-origin=https://… --trust-origin=https://…`; the build produces relative base paths and two tailored CSP files. `build:release` targets Tauri only and does not configure web origins.

### Why is there no sound during script playback?

Modern browsers require user interaction before an AudioContext can resume. If audio has not unlocked, the playback view renders a "Click to unlock audio" capsule; clicking it or performing any click/keyboard action unlocks audio.

If playback remains silent after unlocking, check:

1. Master volume and specific channel sliders in standalone or playback settings are not set to 0;
2. Active story content actually contains audio assets (the built-in sample contains no audio);
3. The browser tab or operating system has not muted the process;
4. The Tauri desktop build is not running in a minimal OS environment lacking audio backends.

Audio capabilities belong to Phase 2, which is completed; non-zero PCM decoding and scheduling have passed automated tests across both runtimes.

### Where are settings located? Why are there two settings buttons?

"Settings" on the home view opens standalone settings to configure audio, typography, languages, themes, scaling, skins, UI implementations, story keyboard / input schemes, storage & cleanup (including auto-save toggle and cloud/interchange actions), and host backend selection. "Settings" in the playback toolbar or menu opens the audio & typography drawer without pausing the scene or BGM. Both share identical audio and reading values, persisted immediately upon change. Download Routes and Account unlock when `Online` is active (grayed out only if unloaded).

### What is the difference between Default Skin and "Built-in Styles (No Skin)"?

The built-in default skin is supplied via bundled packages and applied through the skinning pipeline (colors, 9-slice textures, controls). On first run, it applies automatically when no prior selection exists. "Built-in Styles (No Skin)" strips these skin overrides; once explicitly chosen, refreshes will not re-apply the default skin.

When a skin's provider unit is uninstalled, preferences are remembered while temporarily falling back to built-in styles; reloading the unit restores the skin. Clicking "Restore Group Defaults" in Display settings clears the skin preference and reapplies the built-in default skin, falling back to built-in styles only if that skin is unavailable.

### I loaded a new Home Page implementation, why hasn't the home view changed?

Registering a UI component does not automatically activate it. Resolution precedence is: User Selection → Data Pack Default → Built-in Implementation; newly added interfaces with no built-in default pick the earliest registered implementation. Select your preferred implementation under "Display & Skins" in standalone settings; this selector only appears when multiple implementations exist or a chosen implementation was uninstalled.

### Why does pressing the back key on the home view not exit the app?

The home view is the root of the navigation stack; Esc and Android physical back keys are absorbed here to prevent unintended app termination. Settings pop one level; playback handles hidden dialogue, auto/skip, or opens the playback menu; exiting playback is done via "Return Home". This does not use browser history back navigation. While the isolated trust page is active, Android back events are forwarded to it to reject the pending adjudication or close management; they never approve or navigate the underlying page.

### Why are some UI entries grayed out?

Grayed-out, read-only, or degraded indicators represent intentional scope boundaries and security policies rather than loading failures. Notable active boundaries include:

- The Save/Load UI displays rotating auto-save slots (`auto-01`–`auto-10`) as read-only ("Auto" tab), while the story toolbar and `F5`/`F9` drive rotating quick-save slots (`quick-01`–`quick-06`);
- The `Author` studio (Phase 6 completed) is bundled into editor builds (`pnpm run build:editor`) rather than player runtime bundles;
- For `Online` (Phase 5 completed), Route, Download Routes, Account, Online Hub, Gacha, and Store entries are unlocked, gracefully staying zero-request offline or reporting `ONLINE_VAULT_UNSUPPORTED` on single-origin web setups;
- Hardware verification of physical gamepads, touchscreen multi-touch gestures, iOS devices, and stable-WebGL Macs remains open for final hardware sign-off.

These boundaries depend on build targets, Distribution Profiles, and host capabilities. See [Current Status](/en/project/status) for verified module coverage.

## Extensions

### What is the difference between Plugins and Mods? What are Large and Small Plugins?

Distinction hinges on "contains executable code" and "produces write edges":

| Tier | Contains Code | Produces Write Edges | Typical Behavior |
| :--- | :---: | :---: | :--- |
| Data Pack | No | No | Contributes registry entries (scripts, rules, stats) |
| Asset Pack | No | No | Provides virtual assets under `assets/` (images, audio, fonts) |
| Plugin | Yes | No | Registers implementations in slots, listens to events, invokes services under method policies |
| Mod | Yes | Yes | Modifies mechanics via `intercept`, mechanic slot hooks, or isolate `provide` |

Large Plugins are immutable root plugins sealed in the RPM at build time (Kernel, Platform, Asset, etc.); third parties cannot add Large Plugins. Small Plugins are slot implementation entries (Plugins). Runtime-loadable units are Data Packs, Asset Packs, Plugins, and Mods. See [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) or [Unit Classification (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/classification).

### Why was my package load rejected?

Rejections fall into four main categories:

| Category | Example | Investigation Direction |
| :--- | :--- | :--- |
| Invalid Manifest | Missing entrypoint, mismatched file table, multi-file code unit | Check `pack.json` and directory layout against [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation) |
| Signature Error | Invalid cryptographic signature, revoked publisher key | Inspect signature files, public keys, and publisher records |
| Admission Failure | Declared write edge targets a `closed` policy, code unit self-reports as Plugin but writes | Inspect `writes` declarations and target policy |
| Version or Dependency | Mismatched contract version, duplicate unit ID already loaded | Inspect `ir` versions, dependency requirements, and loaded units |

Rejection reasons and codes appear in the task slot and runtime logs. Look up all standardized `GUARD_*` and `LOADER_*` reason codes in [Loader Pipeline & Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard).

### Why am I being prompted for trust adjudication? Is something wrong?

No. The architecture mandates explicit user adjudication under the following circumstances:

- Valid publisher signature, but not listed in official signature manifest (Trust on First Use, TOFU);
- A data unit is unsigned, or a code unit is unsigned in the debug channel (release rejects unsigned code outright);
- An unsigned unit eligible for adjudication has changed since previous approval;
- The same publisher name presents a different public key;
- The unit requests sensitive capabilities or writes to a `trusted` policy target.

Adjudication occurs exclusively inside the isolated-origin trust page. Focus defaults to "Reject", Esc acts as Reject, and the approve button enforces a countdown lock; key overwrites require secondary confirmation. For details, see [First Run](/en/guide/first-run) and [Trust Prompts & Safety Basics](/en/concepts/safety-and-trust).

### Is an unsigned unit safe once I approve it?

No. Approval merely records that you inspected this specific archive and authorized execution, caching its archive hash; any change to the content requires renewed approval. It is not a code audit and does not alter the fact that Plugins and Mods run unsandboxed in the same realm as the framework.

Therefore:

- Only load extension units whose code you fully trust;
- Never ignore content modification alerts just because you approved an earlier version;
- Do not mistake trust records for a security sandbox;
- If suspicious behavior occurs, uninstall the unit and clear publisher records.

### Can Large Plugins be hot-reloaded?

No. The Large Plugin inventory is fixed at build time by the Root Plugin Manifest (RPM), verified on launch against manifest and entry hashes. Third parties cannot inject Large Plugins, nor replace root plugins at runtime. Phase 5's `update:hotfix` enforces dual manifest and archive hard guards (`HOTFIX_FORBIDDEN_TARGET`) blocking mutations to Large Plugins, RPM, built-in packs, or security-critical UI.

You can uninstall and re-load runtime Data Packs, Asset Packs, Plugins, and Mods, or update permitted mutable packs via `update:hotfix` (reloading atomically by ID without modifying the build-time RPM). See [RPM v1 Spec (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/rpm) and [Plugin Model (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/plugin-model).

### How do I create a Data Pack or Asset Pack?

Neither contains executable code; each centers around a `pack.json` manifest and a file directory:

| Tier | `kind` | File Contents |
| :--- | :--- | :--- |
| Data Pack | `datapack` | Script IR, rules, numeric tables, registry items |
| Asset Pack | `resourcepack` | Virtual path assets under `assets/` |

The `pack.json` declares ID, version, name, publisher, `kind`, IR version, and a SHA-256 file table. Do not declare code entrypoints or write edges. Start with [Packs, Skins & Extensions](/en/concepts/packs-and-extensions) or consult [Packages & Translation (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/concepts/packages-and-translation) for full specs.

Once built, use "Offline Import" to select the folder or ZIP and verify admission checks before proceeding to signing and distribution. Never modify the built-in sample directly during testing; keep it as a baseline.

## Testing

Playwright powers browser verification and compatibility testing. The commands below represent preserved regression and host test scripts; framework test runs do not substitute for documentation site page tests.

### Why do tests show "skipped" items?

`pnpm test` runs two separate projects:

| Project | Inclusions | Skipped Items |
| :--- | :--- | :--- |
| node | `test/unit/`, `test/contract/` | Browser-specific tests do not execute in Node |
| web | `test/contract/`, `test/ui/` | UI tests run exclusively in browser project |

Skipped tests under the Node project are expected behavior and do not indicate failure. Judge test outcomes by exit code and failure logs; do not sum pass counts between the two projects as coverage. See [Installation, Running & Building](/en/guide/install).

### How do I run tests against a real host?

```bash
pnpm run test:tauri
```

This is not a standalone browser test. It requires building and launching the debug desktop host first, after which Playwright attaches to the existing window to run contract tests. Windows `debug-channel` builds automatically expose WebView2 remote debugging port 9437; release builds never open this port. If the host is not running, the script reports "No testable Tauri shell found".

For prerequisites and constraints, see `test/host/`, `src-tauri/README.md`, and [Troubleshooting](/en/guide/troubleshooting). Never bind port 9437 to non-loopback addresses.

## Still Have Questions?

- Symptom lookup table: [Troubleshooting](/en/guide/troubleshooting)
- Plain-language terms: [Plain-Language Glossary](/en/concepts/glossary)
- Error codes & Guard rules: [Loader Pipeline & Guard (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/specs/runtime/loader-and-guard)
- Feedback channels: [Feedback](/en/project/feedback)
