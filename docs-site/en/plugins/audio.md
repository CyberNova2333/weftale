---
title: Audio
description: "Audio large plugin audio@1: four-channel playback, mixing, voice volume, unlock semantics, and output implementation slots."
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/audio) as the authoritative reference.
:::

# Audio

| Item | Details |
| :--- | :--- |
| Contract Version | `audio@1` |
| Current Status | Completed (registered Phase 2 scope) |
| Source Directory | `src/core/audio/` |
| Page Positioning | Audio playback reference: channel routing, volume mixing, voice interruption, and level metering |

Audio is exclusively responsible for "playing sounds according to playback semantics". Decoding is handled by Asset's `stream` delivery form and variant producers; raw audio files themselves never enter Audio's internal storage.

## Responsibilities

**Responsible for**:

- Four logical channels: `bgm`, `se`, `voice`, `ambient`.
- Channel-level playback, stopping, looping, fading, and volume control.
- Master volume and per-channel gain mixing, alongside the `audio:resolve-mix` mechanism slot.
- Voice line playback, interruption, and real-time RMS metering (for character portrait lip-sync).
- Unlocking and catch-up playback under browser autoplay policies.
- Registering BGM and sound effect presentation executors with `script:presentation@1`.

**Not responsible for**:

- Does not recognize audio container formats, decode HCA, or convert PCM; these are handled via Asset's `stream` form.
- Does not persist volume preferences; the shell calls `setVolume` at boot based on local user settings.
- Does not manage subtitles, dialogue progression, or the alignment between voice lines and dialogue text.
- Does not provide audio editing, bus visualization, or offline rendering.

## Public Interfaces

### Services

| Name | Policy | Description |
| :--- | :---: | :--- |
| `audio:channel` | `trusted` | `play(channel, vpath, { loop?, volume?, fadeMs? })`, `stop(channel, { fadeMs? })`, `playVoice(vpath)`, `voiceLevel()` |
| `audio:mixer` | `trusted` | `volumes()`, `setVolume(channel | 'master', 0–1)`, `unlocked()` |

### Mechanism Slots

| Name | Policy | Description |
| :--- | :---: | :--- |
| `audio:resolve-mix` | `trusted` | Receives `{ channel, vpath, volume, master }` and outputs the final gain; default multiplies channel volume by master volume |

### Notifications and Implementation Slots

| Name | Category | Policy | Description |
| :--- | :--- | :---: | :--- |
| `audio:on-voice` | Notification | — | `{ vpath, state: 'start' | 'end' }` |
| `audio:on-track-end` | Notification | — | `{ channel, vpath }`, emitted only when non-looping tracks reach natural completion |
| `audio:output@1` | Implementation slot (single) | `public` | Default `webaudio`; shape `{ context() → AudioContext, unlocked() → boolean }` |
| `audio:bus@1` | Implementation slot (single) | `public` | Default `builtin`; shape `{ build(context, destination) → { input(channel), dispose() } }` |

Channels accept `bgm` / `se` / `voice` / `ambient`. Both implementation slots are `single`, `public`, falling back to default built-in entries on unmount.

## Key Semantics

### Four Channels

| Channel | Concurrency | Looping | Track Switching Behavior |
| :--- | :--- | :--- | :--- |
| `bgm` | Exactly one track concurrently | Loops by default | Previous track fades out over `fadeMs`, new track fades in; identical VPaths do not restart, adjusting volume only |
| `ambient` | Exactly one track concurrently | Loops by default | Same as `bgm` |
| `se` | Polyphonic / overlapping | Non-looping by default | New sound effects do not interrupt existing ones; `stop('se')` stops all active effects |
| `voice` | Exactly one voice line concurrently | Non-looping | `playVoice` interrupts active voice playback before starting |

PCM with `loop` metadata loops according to defined loop points. `loop` defaults to `true` (`bgm` / `ambient`) or `false` (`se` / `voice`); when `fadeMs` is omitted, the built-in implementation chooses a default transition duration, unless explicitly specified.

### Voice Lines

- `playVoice(vpath)` is functionally identical to `play('voice', vpath)`.
- Emits `audio:on-voice` at start and completion (including natural completion, interruption, and explicit stop), with `state` set to `start` or `end`.
- `voiceLevel()` returns the real-time RMS audio level of the current voice line (range 0–1), measured via an analyzer node tapped before channel and master gain attenuation.
- Returns valid values even if the player turns down or mutes voice volume; returns 0 if no voice is playing or the environment lacks analyzer support.
- This value drives character portrait lip-sync and does not participate in mixing or save states.

### Unlocking and Catch-Up Playback

Browsers require an initial user gesture before emitting audio. The built-in `webaudio` implementation captures the first `pointerdown` / `keydown` / `touchend` during the document capture phase and calls `resume()` within that gesture.

| Channel | Pre-Unlock Behavior |
| :--- | :--- |
| `bgm` | Records the latest playback command and catches up after unlock |
| `ambient` | Records the latest playback command and catches up after unlock |
| `se` | Discarded immediately |
| `voice` | Discarded immediately |

The shell queries `unlocked()` after user interactions to determine whether to dismiss prompt banners.

### Playback Returns and Volume

- `play` resolves when audio playback begins or when recorded for catch-up playback due to locked state; rejects if asset acquisition or decoding fails.
- If superseded by a newer command on the same channel or interrupted by `stop` during acquisition, no audio is played.
- Volume defaults to 1 across all channels. Audio does not persist settings to storage; the host shell calls `setVolume` at startup according to local configuration.
- Final gain calculated by `audio:resolve-mix` applies to each track's individual gain node; evaluated at track start and on any volume update.
- Non-finite or out-of-range (outside 0–1) outputs fall back to default multiplicative gain with console warnings.
- `stop(channel, { fadeMs? })`: For `se`, stops all active instances; for `bgm` / `ambient`, stops the active track; for `voice`, interrupts current speech and emits `end`.

### Integration with Asset

- Acquires full PCM buffers with `as: 'stream'`; releases handles immediately once `AudioBuffer` is constructed without extra internal caching.
- `asset:on-invalidate` matching actively playing tracks does not disrupt current playback; subsequent `play` invocations re-acquire assets.
- The `loop` property in `stream` denotes sample bounds `{ start, end }` (`end` exclusive); Audio maps these directly to buffer loop boundaries.

### Presentation Dispatching

- Registers executors for `core:bgm` (`loop` defaults to `true`) and `core:se` with `script:presentation@1`.
- Fast-forward continues BGM playback normally while skipping sound effects.
- Voice lines accompanying `core:say` are played by the built-in dialogue box via `audio:channel`, stopping on scenario progression.

## Current Implementation Scope

**Completed**:

- Two services, mechanism slot, two notifications, two implementation slots, and built-in entries.
- Engine unit tests verifying playback semantics with mock audio contexts; contract suites passing in Node and Chromium/Edge.
- Physical gesture unlocking, catch-up playback, and track-end notifications verified under Edge.
- Four channels, voice interruption, `voiceLevel()`, volume mixing, and presentation dispatching fully wired.

**Incomplete / Limitations**:

- Phase 2 complete; verified across 409 automated checks on Windows WebView2 and Android with real scenarios, confirming voice retrieval and non-zero PCM playback scheduling.
- Subjective acoustic fidelity is outside the scope of this validation tier.
- In environments lacking analyzer nodes or when no voice is active, `voiceLevel()` returns a constant 0; callers must handle this fallback.
- Pre-unlock `se` / `voice` requests are dropped and do not queue for catch-up playback.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Loader Pipeline and Guard](/en/architecture/loader-guard)
- [Asset](/en/plugins/asset)
- [ScriptPlay](/en/plugins/scriptplay)
- [Stage](/en/plugins/stage)
