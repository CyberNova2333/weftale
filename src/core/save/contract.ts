import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'save',
  contract: 'save@1',
  services: [
    { name: 'save:slots', policy: 'trusted' },
    { name: 'save:codec', policy: 'trusted' },
    { name: 'save:orphans', policy: 'closed' },
    { name: 'progress:stats', policy: 'trusted' },
  ],
  mechanismSlots: [{ name: 'save:resolve-field', policy: 'trusted' }],
  notifySlots: [
    { name: 'save:on-save' },
    { name: 'save:on-load' },
    { name: 'save:on-orphan-detected' },
    { name: 'save:on-gc-completed' },
  ],
  implSlots: [
    { name: 'save:backend@1', policy: 'trusted', cardinality: 'single', onUnload: 'fallback', default: 'indexeddb' },
    { name: 'save:codec-impl@1', policy: 'trusted', cardinality: 'single', onUnload: 'fallback', default: 'json' },
    { name: 'save:orphan-store@1', policy: 'closed', cardinality: 'single', onUnload: 'fallback', default: 'indexeddb' },
  ],
})
