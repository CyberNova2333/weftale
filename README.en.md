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

Phase 3 remains in progress. Battle implements S5, AUTO, session-scoped sequences, explicit Growth stat and active-skill handoffs, and idempotent reward claims. Its damage implementation slot now supports explicit selection and unload fallback inside the formula mechanism; execution and AI previews use the same implementation, and successful submissions retain formula records. Extra provides controlled gameplay-module lifecycles. Explore covers maps, hotspot actions, session inventory, deterministic pathfinding and story navigation. Growth provides levels, awakening, equipment and skill enhancement through explicit flags; Collection provides gallery, quests and purchase transactions. Full regression: 1392 passed, 101 environment-specific skips. Windows WebView2 158 and MuMu Android 15/WebView 110 each passed 499 shared contracts with 4 conditional skips, including all 9 damage-implementation contracts. Type checking, frontend and both native builds passed. Screen checks ran in system Edge; Android validation used an emulator. Earlier skill-dependency validation on November 10 separately passed three actual process-restart stages on each host; this damage batch adds no save format. Growth schema 2 preserves awakening and skill dependencies, reads legacy saves and rejects missing or incompatible definitions; older programs reject schema 2. Phase-wide acceptance still needs a consolidated check against current deliverables. Activity schedules belong to Phase 5; exchanges and persistent continuation are outside the current scope and are not additional Phase 3 exit requirements. See the [Battle reference](src/core/battle/README.md) and the [phase overview](docs-site/phases/phase-3.md).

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
