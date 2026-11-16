---
title: Trust Boundaries & Signatures
description: Four core trust boundaries, what signatures answer, four-state verification, official manifests, TOFU first-encounter trust, identity vs. display name separation, and isolated trust storage.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/concepts/trust) as the authoritative reference.
:::

# Trust Boundaries & Signatures

Because the framework admits third-party extensions and external inputs, it enforces **four explicit trust boundaries** and answers a foundational question first: **Who published the code being loaded, and has its content been tampered with?**

| Trust Boundary | Isolation & Guard Mechanism | Stops Already-Mounted Code from Acting Maliciously? |
| :--- | :--- | :--- |
| **1. Same-Realm Declarative Boundary** (Kernel / Large & Small Plugins / Mods) | Build-sealed RPM hashes, stateless 3-state `judge`, slot allowlists, scoped `ctx`, LIFO rollback | **Not a code sandbox**; admitted code shares one JS realm, so `release` builds mandate Ed25519 signatures |
| **2. Isolated Trust Store Boundary** (Shell `5173` vs Trust `5174` / Tauri Custom Origin) | Browser cross-origin IndexedDB isolation; Tauri dedicated custom protocol origin & handshake | **Yes**; shell and extensions cannot read or silently mutate TOFU records, official manifests, or user consent |
| **3. Untrusted Input Isolation Boundary** (`translate:codec@1`) | `sandbox="allow-scripts"` opaque-origin iframe + dedicated Worker + `acgcore` WASM + 3 budgets | **Isolates shell DOM, storage, network & host handles**; main thread proxies reads against an approved snapshot |
| **4. Host Capability Gate Boundary** (`src/host/web` & `src/host/tauri`) | Grants capabilities per manifest & explicit user consent; Tauri disables native routes on hash mismatch | **Blocks unauthorized host access**; unsupported host capabilities fail closed without silent fallback |

Related pages: [Isolated Execution](/en/architecture/isolation), [Loading Pipeline & Guard](/en/architecture/loader-guard), [Policy & Write Edges](/en/concepts/policy-and-writes), [Package Manifest](/en/reference/manifest), [Error Reason Codes](/en/reference/error-codes).

## Signature ≠ Trustworthy

| What Signatures Answer | What Signatures Do NOT Answer |
| :--- | :--- |
| Whether the package was published by its claimed publisher | Whether this code is safe or bug-free |
| Whether archive contents were altered by a third party | Whether the publisher will never act maliciously |
| Who accountability rests with when issues arise | Whether this operation can be safely executed without risk |

**A validly signed package from the official manifest can still act maliciously.** A signature provides clear accountability and is a necessary prerequisite for admission, not a guarantee of safety. Any assertion that "the signature passed, therefore it is safe" or "it was officially signed, so it can be fully trusted" is fundamentally flawed.

Consequently, three layers of defense surround signatures: code units in release builds must be signed, sensitive capabilities must be consented to per-item, and trust state changes must be completely transparent to the user.

## The Trust Chain

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale Four-State Signature & Trust Chain Lifecycle (Interactive Dynamic Diagram)
    </span>
    <a href="/diagrams/trust-chain.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      Open in Fullscreen ↗
    </a>
  </div>
  <iframe src="/diagrams/trust-chain.html" width="100%" height="480px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

| Stage | Rule |
| :--- | :--- |
| Root Public Key | Embedded into artifacts at build time, immutable across updates; neither framework nor manifest holds private keys |
| Manifest Signature | The official manifest is signed with Ed25519 using the root key; signature verification failure causes manifest rejection |
| Publisher Public Key | The manifest records publisher names, public keys, and fingerprints; key/fingerprint mismatches invalidate the manifest |
| Unit Signature | Extension units carry their publisher's public key; framework verifies signature and checks fingerprint against official manifest or local records |

Private keys remain solely in publisher custody. The framework only performs verification; it cannot sign on behalf of anyone, nor can a new manifest "self-appoint" itself as a trust root.

## Four-State Verification

**The four distinct outcomes must be strictly separated, never conflated, and never substituted with vague messages.**

| State | Meaning | Handling |
| :--- | :--- | :--- |
| **Signature verified, and listed in official manifest** | Publisher registered by official manifest; content unmodified | Loaded directly |
| **Signature verified, but NOT in official manifest** | Signature is valid, but publisher is not yet trusted by framework | User alerted explicitly; loaded upon user consent (TOFU) |
| **Signature verification failed** | Archive contents do not match signature; high probability of tampering | Load rejected |
| **Unsigned** | No verifiable signature information present | Rejected for code units in release builds; permitted in debug; data units proceed through unsigned approval workflow |

> **Iron Rule: Verification Failed ≠ Unsigned ≠ Not in Manifest.**
> "Verification failed" declares not that "this is a raw package from a third-party developer," but that "this package has almost certainly been altered by an intermediary." Collapsing these three states into a generic "signature error" deprives users of critical decision-making evidence.

**Same name, different key is not a fifth signature state.** It arises after signature verification passes, representing a collision where "the publisher name conflicts with local records or the official manifest." Its handling belongs to TOFU adjudication, leaving the four-state classification of the signature itself unchanged.

Supplementary rules:

- **Code units** (Plugins, Mods) must be signed in release builds; debug builds permit unsigned code for development testing.
- **Data units** (Data Packs, Asset Packs) do not require signatures. Attack surfaces are mitigated by ensuring "security-critical UI is immune to data units," rather than requiring signatures on every asset pack.
- If a signed unit's public key is revoked in the official manifest, **new loads** are rejected; already loaded units continue running and are not unloaded or scoped out by the revocation. Higher sequence manifests can reinstate keys.
- Manifest expiration is not verification failure: offline scenarios continue using the verified manifest while displaying an expiration notice in the UI.

## Official Signed Manifest

| Attribute | Requirement |
| :--- | :--- |
| Algorithm | Ed25519 |
| Root Public Key | Embedded at build time; updating the manifest cannot replace the root key |
| Sequence Number | Monotonically increasing; manifests with sequence numbers less than or equal to current are rejected |
| Rollback Protection | Baselined on accepted manifest sequence number; older manifests cannot overwrite newer ones |
| Revocation | Registered by public key fingerprint; rejects new loads only, leaving active units intact |
| Expiration | Records issuance and expiration timestamps; expiration prompts notice without discarding verified content |
| Update Scope | Replaces official manifest only; retains local trust records, unsigned approvals, and capability consents |
| Distribution Scope | Manifest lists official and officially trusted developers; other developers are unrestricted, requiring user consent upon load |

Manifest update entry points are reserved exclusively for the built-in shell and cannot be invoked by standard extensions. Local trust records and the official manifest represent two separate datastores: the official manifest answers "who is registered by the project," whereas local records answer "whom the user has personally trusted."

## TOFU: Trust On First Use & Unique Mapping

TOFU means "recording upon first encounter, and verifying against records thereafter." It does not mean "perpetual whitelist upon first sight."

| Rule | Specification |
| :--- | :--- |
| One key per publisher name | Records `publisherName → publicKeyFingerprint` upon first load |
| Same name, different key must interrupt | Subsequent units claiming the same name with a different fingerprint halt immediately and prompt user; silent loading forbidden |
| Incumbent unaffected during conflict | Incumbent records remain active; newcomer halts pending adjudication |
| Full evidence in adjudication | Displays **full fingerprints** for both public keys, timestamps (stated explicitly if absent), and official manifest presence |
| Overwriting requires audit trail | Choosing "Trust New Key" overwrites the record and logs the override to the trust audit trail |
| Revocation entry point | Users can clear local records for a publisher; subsequent loads revert to first-encounter handling |
| Active units unaffected | Overwriting or clearing records neither unloads active units nor revokes their scopes |

Conflict dialogues must explicitly label which party is "in manifest" and which is "external." This represents the user's sole actionable evidence when an attacker attempts to preempt a publisher name.

**Known Cost (Explicitly Accepted)**: If an attacker preempts a name, the legitimate extension will trigger a conflict and cannot enter directly. The UI must indicate "installed content may be compromised" to prevent damage—this is deliberate architectural design, not a bug.

## Separation of Identity and Display Name

| Rule | Specification |
| :--- | :--- |
| Identity = Public Key Fingerprint | Security decisions must never rely on human-readable names |
| Display Name is for Presentation Only | Sourced from signed manifest fields, preventing third-party tampering |
| Unsigned units must be marked | Displayed with explicit badge: "Unsigned; name unverified" |
| Name comparison inside guard | Normalization and comparison logic is hidden from extensions to prevent offline brute-force matching |

Display names must pass strict name checks before presentation:

- Unicode NFC normalization; all comparisons execute post-normalization.
- Rejection of control characters, zero-width characters, and bidirectional (Bidi) overrides that alter rendering order.
- Homoglyph and mixed-script detection; permutations like `1`/`I`/`l` or Latin-Cyrillic mixing cannot spoof existing publisher names.
- Names **visually indistinguishable** from existing publishers are rejected outright.
- Publisher name character sets are restricted; non-ASCII names undergo additional verification and render normalized equivalents.
- Normalization routines are provided by the framework; untrusted unit data cannot act as normalization inputs.

## Unsigned Packages & Re-Approval

Unsigned packages record approval via `stableId → archiveHash`. **If the hash changes, the user must be prompted anew**; prior approval cannot be reused.

| Rule | Specification |
| :--- | :--- |
| Scope | Release-mode unsigned Data Packs and Asset Packs, and all debug-mode unsigned units (code and data); release-mode unsigned code units are rejected |
| First-Time Approval | Records archive hash, approval timestamp, and complete file manifest |
| Post-Change Approval | Displays old hash → new hash, file modification times, writing process/identity, and file-by-file diff |
| Writer Identification | When discoverable, displays filesystem owner, process name/origin, and certificate subject; shows "Unknown" if indeterminate |
| Per-File Diff | Must list added, deleted, and modified files, explicitly distinguishing executable files from static assets |
| Archive Hash | Covers relative paths and SHA-256 hashes of all files (including manifest and signature files), normalized; repackaging timestamp excluded |

**Why per-file diffs are mandatory**: Malicious modifications are most prone to slipping in when users intentionally edit extensions. At that moment, user vigilance is lowest, expecting "content to change." Providing only an opaque hash diff forces users to approve without evidence. Clearly distinguishing "only one text file changed" from "a `.js` file was modified" provides necessary decision clarity.

## Transparency and the Right to Know

Whenever trust states change, the user must be shown identity, timestamps, origin, and exact modifications; substituting presentations with "Handled" or "Automatically verified" is strictly prohibited.

| Scenario | Mandatory Presentation |
| :--- | :--- |
| Signature Conflict | Full fingerprints of both public keys, timestamps (or explicit absence), and official manifest presence |
| Unsigned Package Update | Hash changes, modification times, writer identification, and per-file diffs |
| Orphan GC Notice | Unit name, stable ID, last claim timestamp, disk usage, and data digest |
| Load Requiring Adjudication | Publisher, fingerprint, requested capabilities, and targeted trusted rewrite hooks |

Implementations may not trim this information in the name of "clean UI" or "reduced user friction." Security-critical UI surfaces are additionally constrained:

- Sourced exclusively from build-embedded fonts and styles, never resolving via the asset pipeline.
- Cannot be rendered, decorated, or replaced by any extension unit.
- If an asset pack contains files within reserved security UI namespaces, the entire pack is rejected.

The reasoning is immediate: malicious fonts can use homoglyph glyphs to spoof publisher names and fingerprints; an extension capable of replacing this screen could forge the information users rely on to make safety decisions.

## Trust Store Placement and Boundaries

**The trust store does not belong to the extension system.** It records trust decisions; if extensions could read or write it, they could forge approvals for themselves or manipulate others' records.

| Constraint | Specification |
| :--- | :--- |
| Independent Datastore | Located outside framework boundaries, isolated from Cordis service space |
| Not registered into `ctx` | Loader accesses it directly via host bindings; inaccessible to extensions |
| Excluded from Hot Reload | Not managed by effects; does not roll back on extension unmount |
| Scoped Snapshots Only | Loader reads only records, approvals, and consents relevant to the unit under evaluation, never querying the entire database |
| Writes User-Triggered Only | Written by the trust UI upon explicit user click; loader receives adjudication outcomes only |

Host platform differentiation:

| Host | Storage Location | Guarantee Level |
| :--- | :--- | :--- |
| Tauri | Held on Rust side; JS side has no direct access path | Strong |
| Pure Browser | Separate origin storage (isolated from shell origin) | Moderate: same-origin storage is inevitably readable/writable by same-realm code |
| Neither Available | — | Must be explicitly declared as weak assurance, with no security guarantees claimed |

The trust store represents the sole exception to "plugins communicate exclusively via the kernel." Because it is unmanaged by effects and excluded from hot reload, exposing it as a kernel service would turn it into an injectable service interceptable by Mods, enabling forged approvals and tampered records.

## Trust Page Invocation Timeouts

Non-interactive calls (`signingList`, `updateSigningList`, `snapshot`, `theme`) wait at most 10 seconds per request; timeouts reject the call and discard pending state, preventing delayed responses from being misattributed to subsequent calls. Interactive user actions (`decide`, `manage`) have no automatic timeout while the trust page remains active, persisting until user response or window dismissal.

## Current Implementation Status

| Capability | Status |
| :--- | :--- |
| Four-state verification, same-name key collision, TOFU recording & revocation | Completed |
| Official manifest root signature verification, monotonic anti-rollback, revocation & expiry notice | Completed |
| Unsigned unit approval, hash diff re-approval & per-file diff | Completed |
| Isolated-origin trust page & security-critical UI isolation | Completed |

"Completed" indicates automated contract tests pass across both web and host runtimes. Production root public keys and official manifests are maintained in repository release workflows, rather than mocked by documentation or tests. See [Current Status & Tests](/en/phases/status).

## See Also

- [Loading Pipeline & Guard](/en/architecture/loader-guard): Four-state verification positioning in the loading pipeline and reason codes.
- [Policy & Write Edges](/en/concepts/policy-and-writes): Capability consent and trusted targets.
- [Packages & Structure](/en/concepts/packaging): Files covered by archive hashing.
- [Isolated Execution](/en/architecture/isolation): Isolating untrusted inputs, complementing digital signatures.
- [Error Reason Codes](/en/reference/error-codes): Meanings of `GUARD_SIGNATURE_INVALID`, `GUARD_PUBLISHER_KEY_CONFLICT`, and related error codes.
