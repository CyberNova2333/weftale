---
title: Online (Live Services & Operations)
description: Responsibilities, host-isolated credential vault, restricted authenticated proxy & isolated payment channel, open REST/JSON v1 protocol (36 endpoints / 32 error codes), all four batches, and Online/Gacha/Payment UI reference for the Online large plugin (online@1).
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/online) as the authoritative reference.
:::

# Online (Live Services & Operations)

## Summary Table

| Item | Details |
| :--- | :--- |
| **Large Plugin** | `Online` |
| **Contract Version** | `online@1` |
| **Milestone Phase** | Phase 5 (All 4 batches landed: Batch 1 foundation / open protocol v1 / credential vault / account auth, Batch 2 hotfix distribution / remote signing-list sync, Batch 3 live-ops / mail / friends / profile & restricted auth proxy, and Batch 4 gacha & host-isolated payment channels) |
| **Current Status** | Completed (All services, mechanism slots, notifications, and implementation slots across Batches 1–4 passed shared contracts across Web and native Linux / Windows 11 / Android 14 / macOS 15.8.3 hosts) |
| **Source Directories** | `src/core/online/`, `src/shared/online-*.ts`, `src/shared/hotfix-guard.ts`, `src-tauri/src/online_vault.rs`, `src/trust/online-vault.ts`, `src/shell/{online-hub-modal,gacha-modal,payment-modal}.ts` |

## Responsibilities and Boundaries

- **Responsibilities**:
  - Provides the open REST/JSON v1 protocol client (36 endpoints), 32 centralized error codes, download route and custom network transport switching (`net:transport@1`), and the endpoint resolution mechanism slot (`online:resolve-endpoint`).
  - Provides host-isolated account login, session restoration, token refresh, logout, one-time transfer-code issuance/redemption, real-name status query/submission (`account:auth`), and login state notifications (`account:on-login`).
  - Provides hotfix manifest checks, concurrent streaming downloads, SHA-256 verification, remote signed publisher list synchronization (`update:hotfix`), and live progress broadcasts (`update:on-progress`).
  - Provides public live-ops schedules/announcements, restricted authenticated mail claiming/cleanup, and friends/profile/support management (`liveops:schedule`, `liveops:mail`, `social:friends`, `social:profile`) plus `liveops:on-event` / `social:on-update`.
  - Provides gacha pool disclosures, pool metadata hook slot, server draws / spark exchange / offline simulated rolls (`gacha:pools`, `gacha:draw`, `gacha:resolve-pool`, `gacha:on-result`, `gacha:rng@1`) plus host-isolated payment channels with Rust loopback / isolated-origin HMAC-SHA256 callback verification (`payment:catalog`, `payment:orders`, `payment:on-order`, `payment:provider@1`).
- **Non-Goals**:
  - Does not manage local save slots or orphan garbage collection (owned by [Save](/en/plugins/save)); mail claiming, gacha draws/exchanges, and payment verification return server receipts or update online currency balances only and **never modify** any local `Save` slot.
  - Never persists access tokens, refresh tokens, transfer passwords, real-name ID numbers, or payment callback secrets/provider tokens in the shell origin's `localStorage`, `sessionStorage`, or IndexedDB, and never exposes raw credentials to the shell or extensions.
  - Hotfixes can **never** modify, replace, or overwrite any large plugin, the Root Plugin Manifest (RPM), bundled built-in packs, or security-critical trust UI; dual manifest and archive hard guards reject forbidden targets before loading.
  - When online services are unavailable, unconfigured, or lack an isolated credential vault, single-player flows, built-in chapters, and local packs continue operating normally. Without a configured online route, startup issues no online requests; gacha simulation always uses offline local RNG.

## Public Interfaces (`online@1` Batches 1–4)

| Name | Category | Policy | Description |
| :--- | :--- | :--- | :--- |
| `account:auth` | Service | Write edge `closed`; invokePolicy `public` (see method table) | Account login, sanitized session summary, refresh, logout, transfer, real-name verification, and route queries |
| `update:hotfix` | Service | Write edge `closed`; invokePolicy `public` (see method table) | Hotfix checks, bounded concurrent streaming downloads and loading, cancel/retry/redownload/verify, and remote signing-list sync |
| `liveops:schedule` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Public event schedule time-window filtering, pinned announcement sorting, and local announcement read retention |
| `liveops:mail` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Cursor-paginated mailbox list, unread count, mark-read, single-flight idempotent attachment claims, and read cleanup |
| `social:friends` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Friends list, player search, incoming/outgoing friend requests, friend removal, and block/unblock |
| `social:profile` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Own and peer public profile summaries and support squad queries/updates |
| `gacha:pools` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Public gacha pool catalog, probability disclosures, pity/spark state queries, and catalog refresh |
| `gacha:draw` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Server draws, spark exchanges, offline local RNG simulation (`gacha:rng@1`, zero network), and draw history |
| `payment:catalog` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Public storefront product catalog and isolated online currency balance queries |
| `payment:orders` | Service | Write edge `closed`; invokePolicy `public` (reads `public`, admin `closed`) | Order creation, isolated callback listener/verification (Rust loopback or trust-origin HMAC-SHA256), status polling, and cancellation |
| `online:resolve-endpoint` | Mechanism slot | `trusted` (`before` / `after` / `replace` all `trusted`) | Resolves logical endpoint identifiers into validated URLs, paths, and safe custom headers |
| `gacha:resolve-pool` | Mechanism slot | `trusted` (`before` / `after` / `replace` all `trusted`) | Customizes pool display title/summary/`bannerUrl`/costs/rates, re-sanitized via `sanitizeGachaPool` with `poolId`/`pityCount`/`sparkPt` locked |
| `account:on-login` | Notification | — | Broadcasts `{ event, session, at }` whenever login, refresh, logout, transfer redemption, or real-name update changes the session summary |
| `update:on-progress` | Notification | — | Broadcasts `{ status, at }` for hotfix checks, slot transfer progress/speed, hash checks, security rejections, and installation status |
| `liveops:on-event` | Notification | — | Broadcasts `{ kind, at, ... }` on schedule updates, announcement read changes, mailbox updates, or attachment claim receipts |
| `social:on-update` | Notification | — | Broadcasts `{ kind, at, ... }` when friends, friend requests, blocklist, or profile/support slots update |
| `gacha:on-result` | Notification | — | Broadcasts `{ kind, at, ... }` on pool refresh, server draw, offline simulation, spark exchange, or history refresh |
| `payment:on-order` | Notification | — | Broadcasts `{ kind, at, ... }` on catalog, balance, order creation, checkout callback, verification, or cancellation updates |
| `net:transport@1` | Implementation slot | `trusted` (`single`, `onUnload: 'fallback'`, `default: 'builtin'`, `selectPolicy: 'never'`) | Network transport adapter slot; registration never preempts `builtin`, and switching is restricted to Settings → "Download Routes" |
| `gacha:rng@1` | Implementation slot | `trusted` (`single`, `onUnload: 'fallback'`, `default: 'builtin'`, `selectPolicy: 'never'`) | Local gacha simulation RNG slot; never auto-preempts `builtin` and falls back cleanly on unload while retaining user selection |
| `payment:provider@1` | Implementation slot | `trusted` (`single`, `onUnload: 'fallback'`, `default: 'builtin'`, `selectPolicy: 'never'`) | Payment provider slot; external adapters never access host vault secrets and never silently fall back to `builtin` on missing methods |

### `account:auth` Method Policies

| Method | Kind | Policy | Description |
| :--- | :--- | :--- | :--- |
| `session(options?)` | `read` | `public` | Returns the sanitized session summary (`AccountSessionSummary`) without raw tokens; `remote: true` syncs with the server |
| `realnameStatus(options?)` | `read` | `public` | Queries the sanitized real-name verification status (`unverified` / `pending` / `verified` / `rejected`) |
| `routes(options?)` | `read` | `public` | Returns configured or server-published download routes |
| `activeRoute()` | `read` | `public` | Returns a snapshot of the active route, base URL, selected transport, and vault isolation mode |
| `login(input)` | `admin` | `closed` | Restricted to built-in shell and root plugins; executes login inside the host credential vault and returns only a sanitized summary |
| `logout()` | `admin` | `closed` | Restricted to built-in shell and root plugins; revokes the remote session and unconditionally clears the host vault |
| `refresh()` | `admin` | `closed` | Restricted to built-in shell and root plugins; single-flight token refresh inside the host vault |
| `issueTransfer(input)` | `admin` | `closed` | Restricted to built-in shell and root plugins; issues a one-time transfer code (transfer password is never persisted) |
| `redeemTransfer(input)` | `admin` | `closed` | Restricted to built-in shell and root plugins; redeems a transfer code and replaces the active host-vault session |
| `submitRealname(input)` | `admin` | `closed` | Restricted to built-in shell and root plugins; forwards real-name details via the host without storing or returning raw PII |
| `selectRoute(routeId)` | `admin` | `closed` | Restricted to built-in shell and root plugins; switches the active route |

### `update:hotfix` Method Policies

| Method | Kind | Policy | Description |
| :--- | :--- | :--- | :--- |
| `status()` | `read` | `public` | Returns aggregate hotfix status snapshot (phase, release ID, slot counts, monotonic overall percent, smoothed speed, and task list) |
| `manifest()` | `read` | `public` | Returns the latest validated `HotfixManifest` (or `null`) |
| `tasks()` | `read` | `public` | Returns read-only snapshots of current hotfix task slots |
| `check(options?)` | `admin` | `closed` | Restricted to built-in shell and root plugins; fetches the hotfix manifest (and optionally syncs the signing list) without silently downloading large packs |
| `apply(options?)` | `admin` | `closed` | Restricted to built-in shell and root plugins; streams downloads via a bounded concurrency pool (default 3), verifies SHA-256 and archive hard guards, and loads through the standard kernel pipeline |
| `cancel(key?)` | `admin` | `closed` | Restricted to built-in shell and root plugins; cancels one or all active tasks, aborting streams and deleting partial `.part` files |
| `retry(key)` | `admin` | `closed` | Restricted to built-in shell and root plugins; retries a recoverable (`error-retry`) or cancelled task; fatal (`error-fatal`) targets remain blocked |
| `redownload(key)` | `admin` | `closed` | Restricted to built-in shell and root plugins; resets a slot and re-downloads the archive (two-click guarded in the download overlay) |
| `verify(key)` | `admin` | `closed` | Restricted to built-in shell and root plugins; verifies an `unchecked` matching-version entry against the manifest |
| `syncSigningList()` | `admin` | `closed` | Restricted to built-in shell and root plugins; fetches the remote signed publisher list and delegates root-key verification and monotonic sequence update to the isolated trust frame |

### `liveops:schedule`, `liveops:mail`, `social:friends`, and `social:profile` Method Policies

| Service | `read` (`public`, readable by extensions) | `admin` (`closed`, restricted to built-in shell and root plugins) |
| :--- | :--- | :--- |
| `liveops:schedule` | `events(options?)`, `activeEvents(at?)`, `announcements(options?)`, `status()` | `refresh(options?)`, `markAnnouncementRead(announcementId)` |
| `liveops:mail` | `list(options?)`, `unreadCount()` | `refresh(options?)`, `markRead(mailIds)`, `claim(mailId)`, `claimAll()`, `deleteRead(mailIds?)` |
| `social:friends` | `list()`, `requests()`, `blocked()` | `refresh(options?)`, `search(query, limit?)`, `sendRequest(input)`, `respondRequest(input)`, `removeFriend(accountId)`, `block(input)`, `unblock(targetAccountId)` |
| `social:profile` | `mine()`, `get(accountId, options?)`, `supports(accountId?)` | `refresh(options?)`, `updateProfile(input)`, `setSupports(supports)` |
| `gacha:pools` | `list(options?)`, `get(poolId)` | `refresh(options?)` |
| `gacha:draw` | `history(options?)` | `draw(input)`, `simulate(input)`, `exchange(input)`, `refreshHistory(options?)` |
| `payment:catalog` | `products(options?)`, `balances()` | `refresh(options?)`, `refreshBalances()` |
| `payment:orders` | `list()`, `get(orderId)` | `status(orderId)`, `create(input)`, `checkout(input)`, `pollCheckout(callbackId)`, `verify(input)`, `cancel(orderId)` |

## Mechanism Slot vs. Implementation Slot Boundaries

| Dimension | Mechanism Slots (`online:resolve-endpoint`, `gacha:resolve-pool`) | Implementation Slots (`net:transport@1`, `gacha:rng@1`, `payment:provider@1`) |
| :--- | :--- | :--- |
| **Role** | `online:resolve-endpoint` rewrites logical endpoint resolution via `before` / `after` / `replace`; `gacha:resolve-pool` mutates pool display title, summary, `bannerUrl`, costs, or rate notes | `net:transport@1` supplies HTTP/JSON & streaming artifact transport; `gacha:rng@1` provides local simulation RNG; `payment:provider@1` supplies third-party payment adapters |
| **Four-Tier Classification** | Units hooking either mechanism slot are classified as **Mods** (`policy: 'trusted'`, recorded in audit reports) | Units registering any implementation are classified as **Plugins** (`policy: 'trusted'`, requiring trust approval and never auto-preempting built-in) |
| **Safety Guardrails** | `online:resolve-endpoint` passes `validateEndpointUrl` & `sanitizeCustomHeaders` (stripping `Authorization`, `Cookie`, `Host`, `X-Api-Version`, `Idempotency-Key`, `Adv-Caller-Token`); `gacha:resolve-pool` re-runs `sanitizeGachaPool` while locking `poolId`, `pityCount`, and `sparkPt` | All three use `single`, `onUnload: 'fallback'`, `default: 'builtin'`, `selectPolicy: 'never'`: registration **never auto-preempts** `builtin`, switching happens manually in Settings → "Download Routes", and unload reverts cleanly while preserving preference |
| **Credential Boundary** | Observes only logical keys or public presentation metadata; never sees tokens or payment secrets | Selecting an external `net:transport@1` or `payment:provider@1` **never accesses** built-in host vault tokens or callback secrets; missing external payment methods throw `PAYMENT_PROVIDER_UNSUPPORTED` without falling back to `builtin` |

## Host-Owned Credentials and Origin Isolation

1. **Tauri Native Host (`host-native`)**:
   - Access tokens and refresh tokens are stored exclusively on the Rust host side in `online-vault.json` (under the application local data directory, Unix permissions `0600`, protected by `fsguard::no_follow` and cross-process file locks).
   - All **17** `host.online.*` static routes (10 account/public routes, the restricted authenticated proxy `host.online.authed`, 3 isolated payment routes `host.online.payment.{request,callback.start,callback.poll}`, plus 3 streaming download routes `host.online.download.{start,poll,cancel}`) enforce `Callers::TrustFrame`. Code in the shell realm cannot invoke them directly and must go through the single-use `MessageChannel` established by `boot` to the isolated trust frame. Rust executes HTTPS requests via `ureq` + `rustls` with redirects disabled and `apiOrigin` binding, injecting `Authorization: Bearer <token>` only on authenticated routes and never on public or hotfix download routes. `host.online.authed` allows `GET`/`POST` under `/v1/liveops/`, `/v1/social/`, and `/v1/gacha/` while **explicitly rejecting `/v1/payment/`**; dedicated payment routes handle `/v1/payment/`, bind a Rust loopback listener (`std::net::TcpListener::bind("127.0.0.1:0")`) with random anti-replay nonce (`getrandom`) and RFC 2104 HMAC-SHA256 verification before posting directly to `/v1/payment/orders/verify`, and strip `callbackSecret`, `providerToken`, `clientSecret`, `webhookSecret`, `receiptRaw`, `providerSignature`, and `callbackPayload`, clearing both vault and payment sessions on `401 AUTH_TOKEN_REVOKED`.
2. **Web Dual-Origin Host (`isolated-origin` / `unsupported`)**:
   - When an isolated trust origin distinct from the shell origin is configured (such as `5173` / `5174` in dev or separate production origins), tokens reside solely in the trust origin's IndexedDB (`adv-online-vault`) and pending payment callback secrets stay scoped inside trust memory (cleared on login, session swap, refresh, logout, or transfer redemption), while restricted `/v1/liveops/`, `/v1/social/`, and `/v1/gacha/` requests, hotfix downloads, and `trust-origin-redirect` + WebCrypto HMAC-SHA256 payment verifications run inside the trust frame. Selecting a third-party `net:transport@1` or `payment:provider@1` adapter without required methods **never falls back** to the built-in vault.
   - When no isolated trust origin is available, the vault honestly reports `ONLINE_VAULT_UNSUPPORTED` and never falls back to shell-origin `localStorage`.

## Hotfix Hard Boundaries & Remote Signing-List Sync

- **Strict Prohibition on Touching Large Plugins, RPM, Built-in Packs, and Security-Critical UI**:
  - **Manifest-layer guard** (`parseHotfixManifest`): Only `datapack`, `resourcepack`, `plugin`, `mod`, and `bundle` entries with `format: 'zip'` and `sha256:<64-lowercase-hex>` are accepted. Any target ID matching a large plugin ID, built-in pack ID, or reserved system identifier (`rpm`, `boot`, `shell`, `trust`, `sui`, `core`, `root`, etc.) is immediately flagged as `HOTFIX_FORBIDDEN_TARGET` (`error-fatal`, non-retryable) before any network download begins.
  - **Streaming Disk Staging & Integrity Verification**: On Tauri hosts, `host.online.download.*` streams archives into `packs-staging/hotfix-<token>.zip.part`, computes incremental SHA-256, and enforces the 1 GiB per-pack limit; mismatches or cancellations immediately unlink the `.part` file, while verified files are atomically renamed into `packs/` and registered as opaque pack handles.
  - **Archive-layer secondary guard** (`assertHotfixArchiveSafe`): After download, every ZIP entry path and nested `pack.json` is scanned to reject paths targeting `rpm.json`, `src/core/`, `src/boot/`, `src/trust/`, `src/shell/`, or `src-tauri/`, or declaring forbidden unit IDs. Validated archives pass through the standard seven-step kernel loader and Guard pipeline. Cases requiring user consent enter the isolated trust page, unsigned code units are rejected outright in release mode, and a trusted signature does not bypass other admission checks. Approval cards preserve the source URL (`url`) and optional TLS subject (`tlsSubject`, omitted whenever unavailable) on trust approval cards.
  - **Same-ID Seamless Upgrade**: When updating an already-loaded unit, the previous instance is unloaded cleanly before loading the updated archive without ever altering the runtime RPM digest.
- **Remote Signing-List Sync & Post-Boot Quiet Check**:
  - `syncSigningList()` fetches the root-signed publisher list from `GET /v1/trust/signing-list` and hands it to the isolated trust frame for verification against the embedded root public key and atomic persistence. Only lists with a strictly higher monotonic `seq` are automatically accepted; tampered signatures or sequence rollbacks are rejected. Newly revoked publisher keys block subsequent loads without tearing down already-loaded units.
  - After first-frame render (`boot:settled`), if and only if an online route is configured, the shell asynchronously refreshes the signing list and checks the hotfix manifest without silently downloading large packs; sessions without a configured route issue zero network requests. With a configured route and an unavailable network, requests may fail while single-player flows remain usable.

## Centralized Error Codes

All requests send `X-Api-Version: 1`; any response reporting a major version other than `1` is rejected with `PROTOCOL_VERSION_UNSUPPORTED`. Error codes are centralized in `src/shared/online-errors.ts`:

| Error Code | Default HTTP Status | Auto-Retryable | Description |
| :--- | :---: | :---: | :--- |
| `AUTH_INVALID_CREDENTIAL` | 401 | No | Invalid account identifier or credentials |
| `AUTH_TOKEN_EXPIRED` | 401 | No | Access or refresh token has expired |
| `AUTH_TOKEN_REVOKED` | 401 | No | Session was revoked server-side (clears local vault automatically) |
| `AUTH_LOCKED` | 423 | No | Account is locked |
| `AUTH_TRANSFER_INVALID` | 400 | No | Invalid transfer code or transfer password |
| `AUTH_TRANSFER_EXPIRED` | 410 | No | Transfer code expired or already redeemed |
| `AUTH_REALNAME_REQUIRED` | 403 | No | Real-name verification is required before proceeding |
| `AUTH_REALNAME_REJECTED` | 422 | No | Submitted real-name details were rejected |
| `PROTOCOL_VERSION_UNSUPPORTED` | 426 | No | Server API major version is incompatible with client `v1` |
| `RATE_LIMITED` | 429 | Idempotent only | Request rate-limited; honors `Retry-After` backoff |
| `ONLINE_INVALID_REQUEST` | 400 | No | Invalid request parameters |
| `ONLINE_ENDPOINT_INVALID` | 0 | No | Non-HTTPS URL, embedded credentials, cross-origin token use, or redirect rejected |
| `ONLINE_OFFLINE` | 0 | Idempotent only | Offline or network unreachable; offline gameplay remains unaffected |
| `ONLINE_TIMEOUT` | 504 | Idempotent only | Online request timed out |
| `ONLINE_SERVER_ERROR` | 500 | Idempotent only | Transient server error |
| `ONLINE_VAULT_UNSUPPORTED` | 0 | No | Isolated host credential vault is unavailable in this environment |
| `ONLINE_VAULT_LOCKED` | 0 | No | Local vault file unreadable or corrupted |
| `ONLINE_CONFLICT` | 409 | No | Server-side state conflict |
| `ONLINE_NOT_FOUND` | 404 | No | Requested online resource or endpoint not found |
| `HOTFIX_FORBIDDEN_TARGET` | 403 | No | Hotfix target touches large plugins, RPM, built-in packs, or security-critical paths (non-retryable) |
| `HOTFIX_HASH_MISMATCH` | 422 | Manual retry/redownload only | Hotfix archive SHA-256 or byte size mismatched the manifest |
| `HOTFIX_MANIFEST_INVALID` | 422 | No | Remote hotfix manifest or archive structure is invalid |
| `HOTFIX_CANCELLED` | 0 | Manual retry | Hotfix download was cancelled by the user |
| `LIVEOPS_MAIL_ALREADY_CLAIMED` | 409 | No | Mail attachments have already been claimed |
| `LIVEOPS_MAIL_EXPIRED` | 410 | No | Mail has expired and cannot be claimed |
| `SOCIAL_USER_BLOCKED` | 403 | No | Action denied because one of the users blocked the other |
| `SOCIAL_LIMIT_REACHED` | 422 | No | Friend, pending request, or blocklist limit reached |
| `GACHA_POOL_CLOSED` | 410 | No | Gacha pool is closed or outside its active window |
| `GACHA_INSUFFICIENT_CURRENCY` | 402 | No | Insufficient gacha currency, tickets, or spark points |
| `PAYMENT_CANCELLED` | 0 | No | Payment flow was cancelled or the callback timed out |
| `PAYMENT_VERIFY_FAILED` | 422 | No | Payment callback signature, anti-replay nonce, or receipt verification failed |
| `PAYMENT_PROVIDER_UNSUPPORTED` | 0 | No | Host environment or selected payment provider does not support this operation |

## Open REST/JSON v1 Protocol & Complete Endpoint Reference

All 36 endpoints use the RFC 2606 reserved domain `https://api.example.invalid`, free of proprietary endpoints or live operational configs. Idempotent write endpoints include an `Idempotency-Key` header.

1. **`online.routes`** (`GET /v1/routes`, public, idempotent, up to 2 retries): Returns `{ "routes": [{ "id", "label", "baseUrl", "region"?, "priority"?, "healthy"?, "latencyMs"? }] }`.
2. **`account.login`** (`POST /v1/account/login`, host vault proxy, non-idempotent): Sends `{ "username", "password", "deviceId" }`; host vault retains `token` and `refreshToken` and returns sanitized `AccountSessionSummary`.
3. **`account.session`** (`GET /v1/account/session`, host vault Bearer token, idempotent, up to 2 retries): Verifies and returns the sanitized `AccountSessionSummary`.
4. **`account.refresh`** (`POST /v1/account/refresh`, host vault single-flight refresh with `Idempotency-Key`, up to 1 retry): Rotates tokens inside the host vault and returns updated `AccountSessionSummary`.
5. **`account.logout`** (`POST /v1/account/logout`, host vault Bearer token, idempotent): Revokes remote session and unconditionally clears local vault credentials.
6. **`account.transfer.issue`** (`POST /v1/account/transfer/issue`, host vault Bearer token + `Idempotency-Key`, no auto-retry): Sends `{ "transferPassword" }` and returns `{ "transferCode", "expiresAt" }`.
7. **`account.transfer.redeem`** (`POST /v1/account/transfer/redeem`, host vault proxy, non-idempotent): Sends `{ "transferCode", "transferPassword", "deviceId" }` and replaces host-vault session tokens.
8. **`account.realname.status`** (`GET /v1/account/realname`, host vault Bearer token, idempotent, up to 2 retries): Returns `{ "status": "unverified" | "pending" | "verified" | "rejected", "ageBracket"?, "verifiedAt"?, "reason"? }`.
9. **`account.realname.submit`** (`POST /v1/account/realname`, host vault direct relay + `Idempotency-Key`, no auto-retry): Sends `{ "legalName", "idNumber", "idType"? }` without persisting raw values locally and returns sanitized `RealnameStatus`.
10. **`online.signing-list`** (`GET /v1/trust/signing-list`, public, unauthenticated, idempotent, up to 2 retries): Returns `{ "list": { "format": 1, "seq", "issuedAt", "expiresAt", "publishers", "revoked" }, "alg": "slh-dsa-sha2-192s", "signature" }`, for builds with the post-quantum root key. The trust frame verifies the root signature over the JCS-canonicalized UTF-8 bytes of `list`.
11. **`hotfix.manifest`** (`GET /v1/hotfix/manifest`, public, unauthenticated, idempotent, up to 2 retries): Returns `{ "format": 1, "releaseId", "publishedAt", "minFrameworkBuild"?, "packages": [{ "id", "version", "name", "kind", "format": "zip", "url", "sha256", "size"?, "required"?, "notes"? }] }`.
12. **`hotfix.artifact`** (`GET <validated artifact URL>`, public, unauthenticated, redirects disabled, 1 GiB cap): Streams binary ZIP payload verified incrementally against declared `sha256` and `size`, then double-checked for forbidden paths and unit IDs prior to kernel loading.
13. **`liveops.schedule`** (`GET /v1/liveops/schedule`, public, unauthenticated, idempotent, up to 2 retries): Returns `{ "events": [...] }` with local time-window status classification and banner URL sanitization.
14. **`liveops.announcements`** (`GET /v1/liveops/announcements`, public, unauthenticated, idempotent, up to 2 retries): Returns `{ "announcements": [...] }` sorted pinned-first while preserving local read flags.
15. **`liveops.mail.list`** (`GET /v1/liveops/mail`, restricted auth `Bearer`, idempotent, up to 2 retries): Cursor-paginated mailbox list (`cursor`, `limit`).
16. **`liveops.mail.read`** (`POST /v1/liveops/mail/read`, restricted auth `Bearer` + `Idempotency-Key`, up to 1 retry): Marks `{ "mailIds" }` read.
17. **`liveops.mail.claim`** (`POST /v1/liveops/mail/claim`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry, in-flight deduped): Claims single mail or all mails and returns server receipt without mutating local `Save` slots.
18. **`liveops.mail.delete`** (`POST /v1/liveops/mail/delete`, restricted auth `Bearer` + `Idempotency-Key`, up to 1 retry): Deletes read mails (`mailIds` optional).
19. **`social.profile.get`** (`GET /v1/social/profile`, restricted auth `Bearer`, idempotent, up to 2 retries): Fetches own or queried `accountId` public profile and support squad.
20. **`social.profile.update`** (`POST /v1/social/profile`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry): Updates display name/bio/support squad.
21. **`social.friends.list`** (`GET /v1/social/friends`, restricted auth `Bearer`, idempotent, up to 2 retries): Cursor-paginated friends, incoming/outgoing requests, and blocklist.
22. **`social.friends.search`** (`GET /v1/social/friends/search`, restricted auth `Bearer`, idempotent, up to 1 retry): Searches public player summaries by `q` and `limit`.
23. **`social.friends.request`** (`POST /v1/social/friends/request`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry): Sends a friend request to `{ "targetAccountId", "message"? }`.
24. **`social.friends.respond`** (`POST /v1/social/friends/respond`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry): Accepts, rejects, or cancels `{ "requestId", "action" }`.
25. **`social.friends.remove`** (`POST /v1/social/friends/remove`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry): Removes friend `{ "accountId" }`.
26. **`social.friends.block`** (`POST /v1/social/friends/block`, restricted auth `Bearer` + `Idempotency-Key`, no auto-retry): Blocks or unblocks `{ "targetAccountId", "blocked" }`.
27. **`gacha.pools`** (`GET /v1/gacha/pools`, public, unauthenticated, idempotent, up to 2 retries): Returns `{ "pools": GachaPoolEntry[] }` with probability tables and spark exchange options.
28. **`gacha.draw`** (`POST /v1/gacha/draw`, restricted `/v1/gacha/` auth `Bearer` + `Idempotency-Key`, no auto-retry): Executes a 1-pull or 10-pull draw and returns server receipts without mutating local `Save` slots.
29. **`gacha.exchange`** (`POST /v1/gacha/exchange`, restricted `/v1/gacha/` auth `Bearer` + `Idempotency-Key`, no auto-retry): Redeems spark points for a guaranteed pool reward.
30. **`gacha.history`** (`GET /v1/gacha/history`, restricted `/v1/gacha/` auth `Bearer`, idempotent, up to 2 retries): Cursor-paginated draw and spark exchange history (`poolId`, `cursor`, `limit`).
31. **`payment.products`** (`GET /v1/payment/products`, public, unauthenticated, idempotent, up to 2 retries): Returns storefront catalog items and purchase limits.
32. **`payment.balance`** (`GET /v1/payment/balance`, isolated payment proxy `Bearer`, idempotent, up to 2 retries): Fetches server-tracked online currency balances.
33. **`payment.order.create`** (`POST /v1/payment/orders`, isolated payment proxy `Bearer` + `Idempotency-Key`, no auto-retry): Creates an order; any `callbackSecret` or `providerToken` is intercepted at the host boundary and stripped from frontend payloads.
34. **`payment.order.status`** (`GET /v1/payment/orders/status`, isolated payment proxy `Bearer`, idempotent, up to 2 retries): Queries current order status and updated balances by `orderId`.
35. **`payment.order.verify`** (`POST /v1/payment/orders/verify`, isolated payment proxy `Bearer` + `Idempotency-Key`, no auto-retry): Verifies payment callbacks and settles rewards after Rust loopback / trust-origin HMAC-SHA256 validation, never mutating local `Save` slots.
36. **`payment.order.cancel`** (`POST /v1/payment/orders/cancel`, isolated payment proxy `Bearer` + `Idempotency-Key`, no auto-retry): Cancels a pending order and tears down the host callback session.

## Shell UI Integration

- **Topbar Route Capsule** (`[data-skin="shell.capsule.route"]`): Displays the active download route and opens Settings directly on the "Download Routes" group when clicked.
- **Topbar Online Hub & Three-Tab Modal** (`[data-skin="shell.capsule.online-hub"]`, `[data-skin="shell.capsule.online-hub.badge"]`, `[data-skin="online-hub.frame"]`): Opens the "Online Hub" three-tab modal covering Live-Ops & Announcements (`online-hub.tab.liveops`), Mailbox (`online-hub.tab.mail`), and Friends & Profile (`online-hub.tab.social`); the badge tracks unread announcements and mail, while post-boot startup quietly refreshes schedule only when a route is configured (plus unread mail if signed in), issuing no requests when no route is configured.
- **Topbar Gacha & Store Modals** (`[data-skin="shell.capsule.gacha"]`, `[data-skin="gacha.frame"]`, `[data-skin="shell.capsule.payment"]`, `[data-skin="payment.frame"]`):
  - **Gacha modal**: Displays pool disclosures, rate tables, spark/pity progress, server 1/10 draws, spark redemption, offline simulation (`gacha:rng@1`, zero network), and history while keeping offline simulation free of network requests and never modifying local `Save`.
  - **Store & Payment modal**: Displays the active payment isolation boundary (`[data-skin="payment.isolation"]`), quick navigation to Account real-name settings, the strict local-save boundary banner (`[data-skin="payment.save-boundary"]`), storefront catalog, order creation, isolated callback polling, and order cancellation.
- **Hotfix Control Bar & Download Overlay** (`[data-skin="hotfix.bar"]`, `[data-skin="hotfix.summary"]`, `[data-skin="hotfix.button.check"]`, `[data-skin="hotfix.button.apply"]`, `[data-skin="hotfix.button.cancel"]`):
  - Displays pending hotfix summaries and check/apply/cancel actions on non-fullscreen views, automatically hiding on fullscreen modes (Settings, Battle, Explore, Growth, Collection).
  - Drives live concurrent transfer slots and a monotonic bottom aggregate progress bar (smoothed throughput and ETA), with per-slot cancel, retry, two-click redownload, and `unchecked` verification controls.
- **Standalone Settings → "Download Routes"** (`[data-skin="settings.nav.route"]`, `[data-skin="settings.route.check-hotfix"]`, `[data-skin="settings.gacha.rng.list"]`, `[data-skin="settings.payment.provider.list"]`): Configures the HTTPS base endpoint URL, refreshes server route lists, triggers manual hotfix & signing-list checks, and switches `net:transport@1`, `gacha:rng@1`, and `payment:provider@1` via radio controls without auto-preempting `builtin`.
- **Standalone Settings → "Account"** (`[data-skin="settings.nav.account"]`): Displays the active host credential isolation mode, sanitized session summary, login/refresh/logout forms, one-time transfer-code issuance/redemption, and real-name verification controls; password fields are cleared immediately on submit.

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Phases 4–6: Platform, Online & Authoring](/en/phases/phase-4-6)
- [Current Status & Tests](/en/phases/status)
- [Trust Boundaries & Signatures](/en/concepts/trust)
- [Slots & Implementation Positions](/en/concepts/slots)
