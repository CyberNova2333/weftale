// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'save',
  contract: 'save@1',
  services: [
    {
      name: 'save:slots',
      policy: 'trusted',
      writePolicies: { intercept: 'trusted', 'isolate-provide': 'trusted' },
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'save', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'load', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'previewInheritance', mode: 'read', policy: 'trusted', async: true },
        { name: 'inherit', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'remove', mode: 'admin', policy: 'trusted', async: true },
      ],
    },
    { name: 'save:codec', policy: 'trusted' },
    { name: 'save:orphans', policy: 'closed' },
    { name: 'progress:stats', policy: 'trusted' },
    {
      name: 'save:cloud',
      policy: 'trusted',
      writePolicies: { intercept: 'trusted', 'isolate-provide': 'trusted' },
      invokePolicy: 'public',
      methods: [
        { name: 'status', mode: 'read', policy: 'public', async: true },
        { name: 'conflicts', mode: 'read', policy: 'public', async: true },
        { name: 'queue', mode: 'read', policy: 'public', async: true },
        { name: 'pendingTombstones', mode: 'read', policy: 'public', async: true },
        { name: 'exportBundle', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'importBundle', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'syncNow', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'resolveConflict', mode: 'admin', policy: 'trusted', async: true },
      ],
    },
  ],
  registries: [{ name: 'save:inheritance', policy: 'trusted' }],
  mechanismSlots: [{ name: 'save:resolve-field', policy: 'trusted' }],
  notifySlots: [
    { name: 'save:on-save' },
    { name: 'save:on-load' },
    { name: 'save:on-orphan-detected' },
    { name: 'save:on-gc-completed' },
    { name: 'save:on-sync' },
    { name: 'save:on-conflict' },
  ],
  implSlots: [
    { name: 'save:backend@1', policy: 'trusted', cardinality: 'single', onUnload: 'fallback', default: 'indexeddb' },
    { name: 'save:codec-impl@1', policy: 'trusted', cardinality: 'single', onUnload: 'fallback', default: 'json' },
    { name: 'save:orphan-store@1', policy: 'closed', cardinality: 'single', onUnload: 'fallback', default: 'indexeddb' },
    { name: 'save:cloud@1', policy: 'trusted', cardinality: 'single', onUnload: 'vacant' },
  ],
})
