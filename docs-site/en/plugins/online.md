---
title: Online (Live Services & Operations)
description: Responsibilities, host-isolated credential vault, open REST/JSON v1 protocol, centralized error codes, and Batch 1 account endpoint reference for the Online large plugin (online@1).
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
| **Milestone Phase** | Phase 5 (delivered in 4 sequential batches; Batch 1 foundation, open REST/JSON v1 protocol, host-owned credential vault, and account authentication have landed) |
| **Current Status** | In Progress (`account:auth`, `account:on-login`, `online:resolve-endpoint`, and `net:transport@1` passed shared contracts across Web and all four native hosts; Batches 2–4 hotfix distribution, live-ops/social, and gacha/payment remain planned) |
| **Source Directories** | `src/core/online/`, `src/shared/online-*.ts`, `src-tauri/src/online_vault.rs`, `src/trust/online-vault.ts` |

## Responsibilities and Boundaries

- **Responsibilities**: Provides the online protocol client and centralized error codes, download route and custom network transport switching (`net:transport@1`), the endpoint resolution mechanism slot (`online:resolve-endpoint`), host-isolated account login, session restoration, token refresh, logout, transfer-code issuance/redemption, and real-name status query/submission (`account:auth`), plus login state change notifications (`account:on-login`). Subsequent batches extend hotfixes, live-ops schedules, social features, and gacha/payments.
- **Non-Goals**:
  - Does not manage local save slots or orphan garbage collection (owned by [Save](/en/plugins/save)).
  - Never persists access tokens, refresh tokens, transfer PINs, or real-name digests in the shell origin's `localStorage`, `sessionStorage`, or IndexedDB, and never exposes raw token strings to the shell or extensions.
  - When online services or an isolated credential origin are unavailable, single-player flows, built-in chapters, and local packs continue operating normally.

## Public Interfaces (`online@1` Batch 1)

| Name | Category | Policy | Description |
| :--- | :--- | :--- | :--- |
| `account:auth` | Service | See method table | Account login, sanitized session summary, refresh, logout, account transfer, and real-name verification |
| `online:resolve-endpoint` | Mechanism slot | `trusted` (`before` / `after` / `replace` all `trusted`) | Resolves logical endpoint identifiers into validated URLs, paths, and custom headers |
| `account:on-login` | Notification | — | Broadcasts `{ session }` whenever login, transfer redemption, refresh, or logout changes the active session summary |
| `net:transport@1` | Implementation slot | `public` (`single`, `onUnload: 'fallback'`, `selectPolicy: 'never'`) | Network transport implementation slot; registration never preempts `builtin`, and switching is restricted to the standalone Settings "Download Routes" panel |

### `account:auth` Method Policies

| Method | Kind | Policy | Description |
| :--- | :--- | :--- | :--- |
| `status()` | `read` | `public` | Returns host credential vault availability, isolation mode, and the current sanitized session summary |
| `session()` | `read` | `public` | Returns the current sanitized session summary (`AccountSessionSummary \| null`) without raw tokens |
| `routes()` | `read` | `public` | Fetches available download routes published by the server or active transport |
| `realnameStatus()` | `read` | `public` | Queries the current account's real-name verification status (`unverified` / `adult` / `minor`) |
| `login(req)` | `write` | `ask-on-use` | Executes login inside the host credential vault, retaining tokens host-side and returning only a sanitized summary |
| `refresh()` | `write` | `ask-on-use` | Refreshes the session inside the host vault using the retained refresh token |
| `logout()` | `write` | `ask-on-use` | Revokes the remote session and clears the host credential vault |
| `issueTransfer(req)` | `admin` | `trusted` | Issues a one-time transfer code (PIN is sent directly by the host vault and never persisted) |
| `redeemTransfer(req)` | `admin` | `trusted` | Redeems a transfer code and replaces the active account session inside the host vault |
| `submitRealname(req)` | `admin` | `trusted` | Hashes full name and ID number with SHA-256 on the host side before submission; raw strings are never stored |

## Mechanism Slot vs. Implementation Slot Boundaries

| Dimension | `online:resolve-endpoint` (Mechanism Slot) | `net:transport@1` (Implementation Slot) |
| :--- | :--- | :--- |
| **Role** | Rewrites logical endpoint resolution (such as `'account.login'`) via `before` / `after` / `replace` hooks before a request is sent | Supplies a full HTTP/JSON transport adapter (such as a custom gateway or mock transport) |
| **Four-Tier Classification** | Units hooking this slot are classified as **Mods** (`policy: 'trusted'`, recorded in audit reports) | Units registering an implementation are classified as **Plugins** (`policy: 'public'`, no Mod audit) |
| **Safety Guardrails** | Results must pass `validateEndpointUrl` (`https:` or local loopback `http://127.0.0.1` / `http://localhost` / `http://[::1]` only; rejects unsafe schemes and embedded credentials) and `sanitizeCustomHeaders` (blocks overriding `Authorization`, `Cookie`, `Host`, etc.) | Registration **never auto-preempts** `builtin` (`selectPolicy: 'never'`); players must explicitly select it under Settings → "Download Routes". Unloading falls back to `builtin` while preserving preference for reload |
| **Credential Boundary** | Observes only logical endpoint keys, public URLs, and safe headers; never sees tokens | Used for public endpoints or isolated-origin delegated requests; on native Tauri hosts, authenticated requests are always executed directly by the Rust vault |

## Host-Owned Credentials and Origin Isolation

1. **Tauri Native Host (`native-rust-vault`)**:
   - Access tokens and refresh tokens are stored exclusively on the Rust host side in `online-vault.json` (under `app_local_data_dir`, Unix permissions `0600`, guarded by `fsguard::no_follow` and cross-process file locks).
   - All 10 `host.online.*` static routes enforce `Callers::TrustFrame`: code in the shell realm cannot invoke `host.online.*` directly and must pass through the single-use `MessageChannel` established by `boot` to the isolated trust frame. Rust executes HTTPS requests directly via `ureq` + `rustls` and injects `Authorization: Bearer <accessToken>` natively. Raw tokens never cross IPC into any WebView JavaScript realm.
2. **Web Dual-Origin Host (`web-isolated-origin`)**:
   - When an isolated trust origin distinct from the shell origin is configured (such as `5173` / `5174` in dev or separate origins in production), tokens are stored exclusively in the trust origin's IndexedDB (`adv-online-vault`) and authenticated requests are executed by the trust origin, returning only allow-list sanitized `AccountSessionSummary` objects to the shell.
   - When no isolated trust origin is available, the vault honestly reports `ONLINE_VAULT_UNSUPPORTED` and never falls back to shell-origin `localStorage`.

## Centralized Error Codes

| Error Code | Trigger Condition | Auto-Retryable | User-Facing Message |
| :--- | :--- | :---: | :--- |
| `ONLINE_VAULT_UNSUPPORTED` | Current environment does not provide an isolated credential vault | No | Isolated credential vault is not enabled in the current environment. |
| `ONLINE_TRANSPORT_UNAVAILABLE` | Selected network transport implementation is unavailable | No | Selected network transport is unavailable; switch back to the default route in Settings. |
| `ONLINE_ENDPOINT_INVALID` | Endpoint URL uses an unsafe protocol, contains embedded credentials, or has an invalid path | No | Online endpoint URL is unsupported or failed security validation. |
| `ONLINE_NETWORK_ERROR` | Underlying connection failure or DNS/TLS handshake error | Yes (idempotent endpoints only) | Network connection failed; check connectivity or switch routes. |
| `ONLINE_TIMEOUT` | Request exceeded timeout budget | Yes (idempotent endpoints only) | Online service timed out; retry later or switch routes. |
| `ONLINE_PROTOCOL_MISMATCH` | Response `X-Api-Version` header is incompatible with protocol major version `1` | No | Client and online service protocol versions are incompatible. |
| `ONLINE_HTTP_ERROR` | Unmapped HTTP 4xx/5xx status code | 502/503/504 on idempotent endpoints | Online service returned an error status. |
| `ONLINE_RESPONSE_MALFORMED` | Response is not valid JSON or lacks required contract fields | No | Online service response format is invalid. |
| `ONLINE_AUTH_INVALID_CREDENTIALS` | Incorrect account identifier or password | No | Incorrect account or password. |
| `ONLINE_AUTH_SESSION_EXPIRED` | Access token or refresh token expired or revoked (HTTP 401) | No | Session has expired; please log in again. |
| `ONLINE_AUTH_TRANSFER_INVALID` | Transfer code is invalid, already redeemed, expired, or PIN mismatched | No | Transfer code or PIN is invalid or has already been used. |
| `ONLINE_AUTH_REALNAME_REJECTED` | Real-name verification parameters invalid or rejected | No | Real-name verification failed; please check the submitted details. |
| `ONLINE_RATE_LIMITED` | Server rate limit triggered (HTTP 429) | Yes (idempotent endpoints only) | Too many requests; please try again later. |
| `ONLINE_SERVICE_UNAVAILABLE` | Server maintenance or gateway unreachable (HTTP 502/503/504) | Yes (idempotent endpoints only) | Online service is temporarily unavailable. |

## Open REST/JSON v1 Protocol & Batch 1 Endpoint Reference

All requests carry `X-Api-Version: 1` and `Accept: application/json`; non-GET requests additionally carry `X-Request-Id: <nonce>`. If a response includes an `X-Api-Version` header other than `'1'`, the client immediately rejects it with `ONLINE_PROTOCOL_MISMATCH`. All examples below use the RFC 2606 reserved domain `https://api.example.invalid`.

1. **`online.routes`** (`GET /v1/online/routes`, public, idempotent, up to 2 retries): Returns `{ "routes": [{ "id", "label", "baseUrl", "priority"? }] }`.
2. **`account.login`** (`POST /v1/account/login`, host vault proxy, non-idempotent): Sends `{ "account", "password", "deviceLabel"? }`; host vault retains `accessToken` and `refreshToken` and returns `{ userId, displayName, expiresAt, realnameStatus, lastVerifiedAt }`.
3. **`account.session`** (`GET /v1/account/session`, host vault Bearer token, idempotent): Verifies and returns the sanitized `AccountSessionSummary`.
4. **`account.refresh`** (`POST /v1/account/refresh`, host vault refresh token, non-idempotent): Rotates tokens inside the host vault and returns the updated `AccountSessionSummary`.
5. **`account.logout`** (`POST /v1/account/logout`, host vault Bearer token, idempotent): Revokes the remote session and unconditionally clears local vault credentials.
6. **`account.transfer.issue`** (`POST /v1/account/transfer/issue`, host vault Bearer token, non-idempotent): Sends `{ "pin" }` (minimum 6 characters) and returns `{ "transferCode", "expiresAt" }`.
7. **`account.transfer.redeem`** (`POST /v1/account/transfer/redeem`, host vault proxy, non-idempotent): Sends `{ "transferCode", "pin", "deviceLabel"? }`, stores the new session tokens in the host vault, and returns the new `AccountSessionSummary`.
8. **`account.realname.status`** (`GET /v1/account/realname/status`, host vault Bearer token, idempotent): Returns `{ "status": "unverified" | "adult" | "minor", "verifiedAt"?, "ageBracket"? }`.
9. **`account.realname.submit`** (`POST /v1/account/realname/submit`, host vault SHA-256 digest proxy, non-idempotent): Hashes `fullName` and `idNumber` on the host side into `{ "nameDigest": "sha256:...", "idDigest": "sha256:...", "region"? }` and updates the cached session summary's `realnameStatus`.

## Shell UI Integration

- **Topbar Route Capsule** (`[data-skin="shell.capsule.route"]`): Displays the active download route and opens Settings directly on the "Download Routes" group when clicked.
- **Standalone Settings → "Download Routes"** (`[data-skin="settings.nav.route"]`): Configures the HTTPS base endpoint URL, refreshes server route lists, and switches between `builtin` and loaded `net:transport@1` transport implementations with strict IndexedDB persistence.
- **Standalone Settings → "Account"** (`[data-skin="settings.nav.account"]`): Displays the active host credential isolation mode, sanitized session summary, login/refresh/logout forms, one-time transfer-code issuance/redemption, and real-name verification controls; password and PIN fields are cleared immediately on submit.

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Phases 4–6: Platform, Online & Authoring](/en/phases/phase-4-6)
- [Current Status & Tests](/en/phases/status)
- [Trust Boundaries & Signatures](/en/concepts/trust)
- [Slots & Implementation Positions](/en/concepts/slots)
