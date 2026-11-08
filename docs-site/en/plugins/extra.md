---
title: Extra Large Plugin
description: Registration, controlled mounting, exit, and unload cleanup for third-party gameplay modules.
---

::: warning AI Translation Notice
This document was translated by an AI language model. In case of any discrepancies or ambiguities, please refer to the [original Chinese documentation](/plugins/extra) as the authoritative reference.
:::

# Extra (Extended Gameplay)

Extra hosts self-contained swappable gameplay modules, maintaining the architectural rule that third parties cannot introduce new large plugins. Specific gameplay logic is registered by external small plugins with `gameplay:module@1`; Extra manages controlled lifecycles without dictating concrete gameplay rules.

## Public Interfaces

| Name | Category | Policy | Purpose |
| --- | --- | --- | --- |
| `extra:modules` | Service | `trusted` | Queries module IDs, mounts specified modules, exits active modules in containers |
| `extra:resolve-module` | Mechanism slot | `trusted` | Resolves requested module IDs to concrete IDs; defaults to returning input verbatim |
| `extra:on-module-enter` | Notification | — | Broadcasts `{ id }` after mounting successfully |
| `extra:on-module-exit` | Notification | — | Broadcasts `{ id }` after teardown |
| `gameplay:module@1` | Implementation slot (multi) | `public` | Registers gameplay modules; no built-in entry, vacant on unmount |

## Module Entries

Entries provide `mount(container, params?)`, returning a synchronous teardown cleanup function. Extra creates a child DOM node within the caller's container, passing cloned JSON parameters to the module. Modules operate inside their own Cordis scope, with capabilities and write edges audited per manifest admission; they never receive the root control plane or other plugins' internal contexts.

Child containers define DOM cleanup boundaries only, not process isolation sandboxes. Modules performing asynchronous tasks must register teardown handlers in their own scope; there is no asynchronous suspension protocol in this phase.

```ts
export const inject = ['gameplay:module@1']

export function apply(ctx) {
  ctx['gameplay:module@1'].register('demo', {
    mount(container, params) {
      container.textContent = 'Demo'
      return () => { container.textContent = '' }
    },
  })
}
```

## Entering, Exiting, and Failures

- `extra:modules.list()` returns an independent array of registered module IDs.
- `enter(id, container, params?)` resolves the module through `extra:resolve-module` and mounts it. Rejects if the module does not exist or if the container already hosts an active module, without overwriting running instances.
- `exit(container)` invokes the teardown function and removes the mounted child container; no-op if no module is active. If the teardown function throws an error, active registrations and child DOM nodes are still cleaned up before re-throwing the error to callers.
- Mount failures emit no enter notifications; notifications broadcast only after real mounting or unmounting completes.
- Unloading a module plugin or tearing down the root plugin disposes of all active instances, without relying on modules to monitor unload events themselves.

## Verification Scope

`test/contract/extra.test.ts` uses an authentic signed external plugin fixture to verify registration, parameter cloning, real DOM operations, re-entry rejections, exit notifications, mechanism intercept auditing, teardown exception handling, and unload cleanup.

Current Status: Completed (within the controlled lifecycle scope described here). 13 Node and browser-directed tests pass with 1 skipped by environment; shared contracts on Windows WebView2 and Android native pass 420 checks with 2 conditional skips, with all 7 Extra contracts passing on both platforms. This status does not imply Phase 3 as a whole or additional gameplay systems are complete.

## Related Pages

- [Master Plugin Index](/en/plugins/)
- [Slots and Implementation Slots](/en/concepts/slots)
- [Policy and Write Edges](/en/concepts/policy-and-writes)
- [Phase 3 Gameplay and Content](/en/phases/phase-3)
