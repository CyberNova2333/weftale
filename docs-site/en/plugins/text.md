---
title: Text & Localization
description: Services, mechanism slots, implementation slots, language tables, and typewriter display semantics of the text@1 large plugin.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/text) as the authoritative reference.
:::

# Text (Text & Localization)

Text resolves dialogue text from script IR into displayable text segments according to the active language, and manages typewriter animations, font selection, and missing string notices. It acts as the unified entry point for text presentation, but does not advance scenario execution.

## Summary Table

| Item | Details |
| :--- | :--- |
| Contract Version | `text@1` |
| Current Status | Completed (registered Phase 2 scope) |
| Source Directory | `src/core/text` |
| Page Positioning | Guides small plugin authors and shell integrators regarding available services, slots, implementation slots, and typewriter reveal boundaries |

## Responsibilities

**Responsible for**:

- Parsing dialogue according to the active language, converting script IR text into text segments;
- Rendering dialogue into containers with support for font weights, semantic colors, and line breaks;
- Typewriter reveal, interruption, and speed control;
- Language table lookups, missing string logging, and locale change notifications;
- Dialogue font registry management and per-chapter, per-locale font subsetting.

**Not responsible for**:

- Script progression, branching choices, history backlog, and auto-play (see [ScriptPlay](/en/plugins/scriptplay));
- Asset loading, decoding, caching, and font subset generation (see [Asset](/en/plugins/asset));
- Stage backdrops, character portraits, and camera management (see [Stage](/en/plugins/stage));
- Dialogue box progression pacing and save persistence; the built-in dialogue box merely consumes `text:view`.

## Public Interfaces

Names and policies strictly follow `src/core/text/contract.ts`.

| Name | Category | Policy | Description |
| --- | --- | --- | --- |
| `text:view` | Service | `trusted` | Renders dialogue text, controls typewriter speed |
| `text:style` | Service | `trusted` | Declared in contract only; currently unavailable |
| `i18n:runtime` | Service | `trusted` | Locales, dictionary lookups, dialogue parsing, and missing string notifications |
| `text:resolve-style` | Mechanism slot | `public` (`before`/`after`: `public`; `replace`: `trusted`) | Declared in contract with phase-differentiated admission |
| `text:compute-measure` | Mechanism slot | `trusted` | Declared in contract only; currently unavailable |
| `text:on-advance` | Notification | — | Declared in contract only |
| `text:on-history-push` | Notification | — | Declared in contract only |
| `text:fonts` | Registry | `public` | Data pack dialogue font declarations |
| `text:shaper@1` | Implementation slot (single) | `public` | Typewriter reveal and text layout; default built-in `builtin`, falls back on unmount |
| `i18n:resolver@1` | Implementation slot (single) | `public` | Locale selection resolution; currently vacant |

### `text:view`

- `render(text, container, { reveal? })`: Renders IR text into the specified DOM container.
- `reveal.cps` represents characters per second, which must be non-negative; `reveal.signal` halts the typewriter effect when aborted, stopping further display.
- Bold text uses CSS font weights, semantic colors resolve to design system CSS custom properties, and `\n` represents line breaks.
- Writes plain text nodes only, never interpreting text strings as HTML markup.
- Stale asynchronous renders on the same container do not overwrite newer rendering requests.
- `speed()` reads the current typewriter reveal speed; `setSpeed(cps)` writes it; valid range 0–120, default 40, where 0 indicates instantaneous reveal.

### `i18n:runtime`

- `language()` / `setLanguage(tag)`: Reads and switches the active BCP 47 language tag.
- `subscribe(listener)`: Subscribes to language changes; returns an unsubscribe function.
- `lookup("<ns>:<key>")`: Asynchronously looks up localized strings; returns `undefined` if missing.
- `resolve(dialogue)`: Asynchronously parses dialogue IR text into rendered text segments.
- `notices()`: Returns accumulated missing translation notices.

## Key Semantics

### Rendering Sequence

1. Parses text segments under the active language.
2. Resolves the appropriate font family for the current chapter and locale.
3. Inserts text nodes and applies font family styles.
4. If `reveal` options are present, hands off to the active `text:shaper@1` for typewriter animation.

Rendering obtains a fresh request token on the container at start; if a newer rendering request arrives while awaiting parsing or subsetting, the older request is discarded immediately to prevent slow queries from clobbering newer dialogue.

### Language Tables and Fallbacks

- Language tables reside at `assets/<ns>/lang/<language-tag>.json` within asset packs as flat `{ "key": "text" }` JSON dictionaries, retrieved via `asset:acquire`.
- Initial language initializes from the UI locale reported by the host shell.
- Lookup falls back by progressively stripping trailing subtags (e.g., `zh-Hans-CN` → `zh-Hans` → `zh`).
- If locale changes occur while awaiting dictionary fetches or font subsets, pending asynchronous results for the older locale are invalidated, and queries re-execute under the new language without writing back stale text.
- Missing entries render the fallback key `<ns>:<key>` verbatim and log into `notices()`; scenario playback continues uninterrupted.
- Receiving `asset:on-invalidate` evicts affected language tables; newly mounted asset packs take effect on the next lookup.

### Typewriter Reveal Boundaries

- The built-in shaper lays out the complete text upfront before revealing characters by grapheme clusters. It uses platform `Intl.Segmenter` when available, falling back to a minimal grapheme cluster algorithm that merges combining marks, variation selectors, skin tone modifiers, ZWJ sequences, regional indicator flags, tag sequences, and CRLF, ensuring composite characters or emoji sequences are never broken mid-glyph.
- Layout width remains stable across reveal progress, eliminating reflow jitter during typewriter playback.
- A `cps` of 0 or active fast-forwarding reveals full text immediately.
- The built-in dialogue box reveals text at current speed; during typewriter animation, the first click (or tap on stage) reveals full text instantly, and a second click advances dialogue; auto mode starts its dwell timer only after reveal completes.
- `text:shaper@1` is a single implementation slot; unmounting custom plugins safely falls back to built-in `builtin`.

### Chapter Font Subsets

- Data packs register font mappings at `data/text/fonts/<ns>/<name>.json` with `{ asset, languages? }`.
- Omitted `languages` indicates a universal fallback font; specified arrays match language tags or prefix substrings, picking the first match.
- On the first dialogue render within a chapter, the system starts from the chapter entry graph and traces reachable out-edges across graphs to collect dialogue text, character names, branching choices, and prompt strings.
- After tokenizing text for the active locale and deduplicating codepoints, it calls `asset:acquire(<asset>, { as: 'font', variant: { subset } })` to fetch a subset font containing only these glyphs and mounts it to the document.
- The dialogue container font-family is configured as `"SubsetFont, BaseFontFamily"`, allowing missing glyphs to be supplemented by base fonts.
- Reused across the same chapter and language; switching chapters or changing languages mounts new fonts, unmounting and releasing old ones; omitted outside structured chapters.
- Font acquisition failures log warnings only, gracefully falling back to base font families.
- System locale and font registration are provided by `platform:host`; if the host cannot report locale, it defaults to `und`; if font registration capabilities are unavailable, chapter font subsetting is skipped, continuing with base fonts. Text never directly touches browser globals.
- Font entry `asset` properties enforce the same VPath validation rules as Asset, rejecting path traversals, empty segments, and excessive path depths; text segment sanitization extracts only own properties `text`, `bold`, and `color`, ignoring prototype chain properties.

## Current Implementation Scope

- **Completed**: `text:view` rendering, typewriter reveal, and speed control; `i18n:runtime`; `text:fonts` registry and locale matching; built-in `builtin` entry for `text:shaper@1`.
- **Verified**: Node and Edge suites cover data models, typewriter reveal, and subset fonts. Registered Phase 2 exits are closed, including 409 real-chapter checks each on Windows WebView2 and Android; see [Phase 2](/en/phases/phase-2).
- **Unimplemented**: `text:style`, `text:resolve-style`, and `text:compute-measure` are declared in the contract but currently unavailable; `i18n:resolver@1` slot is vacant.
- **Verification boundary**: These results do not cover every platform or all external content. Literal dialogue in the tested chapter does not establish bilingual coverage; language-switching evidence comes from frontend language tables.

## Related Links

- [Slots and Implementation Slots](/en/concepts/slots): Fallback rules and single slot semantics for `text:shaper@1`.
- [Policy and Write Edges](/en/concepts/policy-and-writes): Distinctions between `trusted` services and `public` registries.
- [Loader Pipeline and Guard](/en/architecture/loader-guard): Admission workflow before small plugins register implementation slots.
- [ScriptPlay](/en/plugins/scriptplay): How dialogue boxes and history logs consume text services.
- [Asset](/en/plugins/asset): Acquisition, caching, and invalidation of language tables and font assets.
