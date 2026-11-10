# Weftale · 织叙

[简体中文](README.md) | **English**

**Weftale · 织叙** is a general ADV framework with a Cordis plugin kernel and separate browser/Tauri host adapters. The shell starts by verifying a build manifest and root-plugin entrypoints, then loads the root structure and built-in packages through the kernel.

## Main capabilities

- Explicit root-plugin contracts, capability injection and lifecycle cleanup.
- Verified package loading, trust decisions, signatures and controlled extension boundaries.
- Script playback, stage/text/audio presentation, saves, translation, battle and authoring areas.
- A shared Web API core with host-specific capabilities behind adapters; unsupported browser features must be reported explicitly.

The Chinese README and existing documentation site contain detailed plugin contracts and dated test records. A plugin appearing in the source does not mean that all platforms or every feature have been validated in this pass. The new source guide follows startup only.

Phase 2 is complete. The private image and l2d units passed bidirectional cast-renderer switching in system Edge, Windows WebView2 and Android WebView, with 86 checks in each environment. Full real-chapter audits passed 409 checks on each native host, covering both branches, six real trust-page approvals, native disk output and readback, five models, sixteen voice paths and non-silent PCM scheduling. Per Q70, bilingual evidence comes from the two 451-entry frontend language tables, not bilingual chapter text. A device-display screenshot on Android 13/WebView 109 shows the real background and model even though CDP screenshots omit the WebGL layer; this is recorded as a capture limitation, not a rendering failure. Live model resources are not automatically refetched after an in-place invalidation; this is not counted as completed hot replacement.

Phase 3 remains in progress. S5 covers multi-cell units, scenario modifiers and cooldown exceptions, evaluation statistics, pipeline-governed AUTO, and session-scoped sequences with participation and inheritance rules. Battle adds table-driven rewards, replaceable resolution, idempotent claims tied to explicit flags, and reward progress on the existing settlement screen; later sequence interruption does not roll back already committed rewards. Its `battle:growth-links` registry explicitly associates allied units with Growth targets, applies declared HP, attack, defense and optionally current level at setup, and leaves the active battle unchanged by later enhancement. Extra implements the controlled gameplay-module lifecycle. Explore provides data-driven maps, hotspot actions, session-scoped inventory, deterministic pathfinding, accessible DOM controls and the `explore:map` script command. Growth implements table-driven levels, enhancement costs and caps, replaceable formulas, explicit progress flags and a dedicated DOM screen. Collection implements gallery unlocking, quest completion and tracking, shop purchases with fully validated flag commits, and three independent screens. Full regression: 1365 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 490 shared contracts with 4 conditional skips. Each host passed three actual process-restart stages with both awakening and skill cases: 6 checks per host, no skips. Type checking, frontend and both native builds passed. Awakening, equipment and skill enhancement are implemented with explicit flags and Save round-trips. Three-stage actual process restart tests also passed on both hosts. Active skills now resolve explicit level-based cooldown and effect tables at setup, retaining the current battle snapshot. Growth save schema 2 preserves awakening and skill dependencies, reads legacy saves, and rejects missing or incompatible definitions; older programs reject schema 2. Scheduled activities, exchanges and persistent continuation remain open. See the [Explore reference](docs-site/plugins/explore.md), [Growth reference](docs-site/plugins/growth.md), [Collection reference](docs-site/plugins/collection.md) and [Battle reference](src/core/battle/README.md) for the implemented scopes.

## Development

Weftale uses the application ID `io.weftale.app` and new application/browser storage namespaces. Existing application directories, saves, trust records and browser data remain in their original locations. They are not automatically migrated or deleted, and the new build does not automatically resume the old state.

Install the locked dependencies and use the existing development entrypoint:

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

Desktop development also requires the Rust/Tauri platform prerequisites described in the Chinese README. Browser release builds use `pnpm run build:web`; `pnpm run build:release` is the desktop-oriented build and cannot stand in for a browser deployment. Follow the existing build/signing instructions and provide your own configuration. Never publish private keys or local design documents.

## Verification

```sh
pnpm run typecheck
pnpm run test:node -- test/unit/boot-deadline.test.ts test/unit/rpm.test.ts
pnpm run test:web
pnpm run test:tauri
```

The last two commands have different browser/native-host requirements. The complete project test entrypoint is `pnpm test`; native changes also require native compilation. Static builds, Node tests, browser contracts, native contracts and real-device checks are separate evidence. See the dated verification records in the Chinese README for the environments and results of each run.

## Constraints

The developer's local design manuscript governs implementation and terminology. It stays outside the repository and all online locations. Design changes require explicit authorization before implementation; this README does not reproduce it. Plugins communicate through the kernel, while sensitive capabilities remain on the Rust side. Third-party scripts, media and content packages do not belong in this repository; use minimal original fixtures for tests.

## Documentation

Start with the [Chinese source-reading path](repo-docs/README.md), follow [verified startup and cleanup](repo-docs/walkthroughs/one-real-run.md), then open the [code map](repo-docs/code-map.md). Existing VitePress documentation remains the detailed plugin/concept reference, with the same source guide included in its navigation. Documentation maintenance/build commands are described below and in `docs-site/README.md`.

## License

Framework code and the original Weftale logo and application icons use [AGPLv3](LICENSE). See the [icon notice](src-tauri/icons/README.md) for their source and generation process. Preserve the separate licenses and notices for third-party components and fonts.

## Documentation site

The existing VitePress site includes the source guide without duplicating its body. From the repository root:

```sh
pnpm --dir docs-site install --frozen-lockfile
pnpm --dir docs-site run docs:dev
pnpm --dir docs-site run docs:build -- --outDir D:/Projects/CyberNova2333/temp/weftale-docs-20261102
```

For another checkout, replace the output argument with your own isolated absolute directory. The site uses the default VitePress theme. Documentation builds, local preview refreshes, whole-site content review and deployment are recorded separately.
