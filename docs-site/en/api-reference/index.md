---
layout: page
sidebar: false
title: API & Component Reference
description: Apifox-style interactive contract reference for Weftale RPM (16 root plugins), slots and Mod write edges, pack.json and stateless guard adjudicator, sandboxed translation codecs, and Script IR v1.
---

<script setup lang="ts">
import { apiSpecEn } from '../../.vitepress/data/api-spec'
</script>

<ApiExplorer :spec="apiSpecEn">

### Build-Sealed Root Plugin Manifest (`rpm.json`) {#rpm-root-plugins}

Locks 15 root plugins in `runtime` and 16 in `editor` (`author@1`), all 16 large plugins implemented and verified within 60 seconds via JCS SHA-256.

### Host Capability Model (`caps:*`) {#rpm-caps-model}

Exposes `caps:raw-bytes` and `caps:fs-read` across Web and Tauri while keeping `caps:net-fetch` unavailable and never handing raw capability handles to extension scripts.

### Slots, Implementation Positions & Write Edges (`writes` / `registers`) {#slots-policy-writes}

Coordinates mechanism hooks (`before`/`after`/`replace`), registries, and revocable Mod writes verified by post-load `#postCheck`.

### Sandboxed Translation Codec (`translate@1` / `translate:codec@1`) {#plugin-translate-codec}

Isolates external format detection and decoding inside Web Workers and offline-compiled `acgcore` WASM without exposing the main realm.

### Package Manifest & Publisher Signature (`pack.json` / `signature.json`) {#schema-pack-manifest}

Code units have one bundled ESM entry. For clients with post-quantum verification, sign the entire JCS-canonicalized `pack.json` using `ml-dsa-65` for daily publication or `slh-dsa-sha2-192s` for offline fallback. [Signature file and publishing commands](/en/reference/manifest#signature-file).

### 7-Step Loader Pipeline & Stateless Guard Judge (`judge`) {#guard-judge-pipeline}

Runs stateless `allow` / `pending` / `reject` decisions at admission boundaries, re-evaluating fresh trust snapshots after user replies and blocking unsigned code in release builds. Runtime service calls are checked separately against method policies.

### Neutral Script IR v1 Schema (`script:graphs`) {#schema-script-ir-v1}

Defines linear `body` command lists and directed `edges` across nodes for core dialogue, choice, flag, stage, audio, and camera operations.

### Isomorphic Hosts & Split-Origin Trust Boundary (`5173` / `5174` / Tauri) {#host-dual-origin-trust}

Separates shell execution from trust storage across independent Web origins and Tauri custom protocol origins with 64 MiB chunked reads.

</ApiExplorer>
