# Weftale · 织叙

[简体中文](README.md) | **English**

**Weftale · 织叙** is a general ADV framework with a Cordis plugin kernel and separate browser/Tauri host adapters. The shell starts by verifying a build manifest and root-plugin entrypoints, then loads the root structure and built-in packages through the kernel.

## Main capabilities

- Explicit root-plugin contracts, capability injection and lifecycle cleanup.
- Verified package loading, trust decisions, signatures and controlled extension boundaries.
- Script playback, stage/text/audio presentation, saves, translation, battle and authoring areas.
- A shared Web API core with host-specific capabilities behind adapters; unsupported browser features must be reported explicitly.

The Chinese README and existing documentation site contain detailed plugin contracts and dated test records. A plugin appearing in the source does not mean that all platforms or every feature have been validated in this pass. The new source guide follows startup only.

Phase 3 remains in progress. The built-in battle package implements the core loop, search-based AI, status effects, active/passive skills, formations, redraw and cooldown acceleration; scripts can start a battle and branch on its settled result. Multi-cell bosses and scenario coefficient variants, Explore, Growth, Collection and Extra remain unimplemented. The newer battle features still need real Tauri-host validation, and the damage-pipeline implementation slot remains vacant. See the [Battle reference](src/core/battle/README.md) for the implemented scope; older documentation-site snapshots do not describe all current battle behavior.

## Development

Weftale uses the application ID `io.weftale.app` and new application/browser storage namespaces. Existing application directories, saves, trust records and browser data remain in their original locations. They are not automatically migrated or deleted, and the new build does not automatically resume the old state.

Install the locked dependencies and use the existing development entrypoint:

```sh
npm ci
npm run dev
```

Desktop development also requires the Rust/Tauri platform prerequisites described in the Chinese README. Browser release builds use `npm run build:web`; `npm run build:release` is the desktop-oriented build and cannot stand in for a browser deployment. Follow the existing build/signing instructions and provide your own configuration. Never publish private keys or local design documents.

## Verification

```sh
npm run typecheck
npm run test:node -- test/unit/boot-deadline.test.ts test/unit/rpm.test.ts
npm run test:web
npm run test:tauri
```

The last two commands have different browser/native-host requirements. The complete project test entrypoint is `npm test`; native changes also require native compilation. Static builds, Node tests, browser contracts, native contracts and real-device checks are separate evidence. None of those business validations was run in this documentation pass.

## Constraints

The developer's local design manuscript governs implementation and terminology. It stays outside the repository and all online locations. Design changes require explicit authorization before implementation; this README does not reproduce it. Plugins communicate through the kernel, while sensitive capabilities remain on the Rust side. Third-party scripts, media and content packages do not belong in this repository; use minimal original fixtures for tests.

## Documentation

Start with the [Chinese source-reading path](repo-docs/README.md), follow [verified startup and cleanup](repo-docs/walkthroughs/one-real-run.md), then open the [code map](repo-docs/code-map.md). Existing VitePress documentation remains the detailed plugin/concept reference, with the same source guide included in its navigation. Documentation maintenance/build commands are described below and in `docs-site/README.md`.

## License

Framework code and the original Weftale logo and application icons use [AGPLv3](LICENSE). See the [icon notice](src-tauri/icons/README.md) for their source and generation process. Preserve the separate licenses and notices for third-party components and fonts.

## Documentation site

The existing VitePress site includes the source guide without duplicating its body. From the repository root:

```sh
npm --prefix docs-site ci
npm --prefix docs-site run docs:dev
npm --prefix docs-site run docs:build -- --outDir D:/Projects/CyberNova2333/temp/repo-maintenance-20261029/sites/tauri-adv-framework
```

For another checkout, replace the output argument with your own isolated absolute directory. The site uses the default VitePress theme. Documentation builds, local preview refreshes, whole-site content review and deployment are recorded separately.
