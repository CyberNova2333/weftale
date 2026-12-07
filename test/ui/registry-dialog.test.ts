// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 独立信任源商店确认对话框（DOM 交互）：倒计时锁定、trusted-realm 必选复选框、Web 本地 ZIP 校验门禁与 Esc 拒绝。

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaggedHash } from '../../src/shared/hash'
import type { RegistryInstallPreview } from '../../src/shared/registry-types'
import type { PendingRegistryConfirm } from '../../src/trust/registry-vault'
import type { VisibilityGuard } from '../../src/trust/ui/dialog'
import { registryConfirmDialog } from '../../src/trust/ui/registry-dialog'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const PUB_KEY_FP = `sha256:${'ab12'.repeat(16)}` as TaggedHash
const ZIP_SHA = `sha256:${'cd34'.repeat(16)}` as TaggedHash

const okGuard = (ok = true): VisibilityGuard => ({
  ok: () => ok,
  reason: () => '自检未通过',
  subscribe: () => () => {},
})

function samplePreview(over: Partial<RegistryInstallPreview> = {}): RegistryInstallPreview {
  return {
    proposalId: 'prop-1',
    packageId: 'demo.mod',
    version: '1.0.0',
    operation: 'install',
    environment: 'desktop',
    hostVersion: '0.1.0',
    securityEpoch: 1,
    rootVersion: 1,
    catalogSequence: 1,
    revocationSequence: 1,
    requiresTrustedRealm: true,
    grantedPermissionsSha256: `sha256:${'ef'.repeat(32)}` as TaggedHash,
    packages: [{
      id: 'demo.mod',
      version: '1.0.0',
      name: '高权限演示模块',
      kind: 'mod',
      publisherName: 'ShopDev',
      publisherKeyId: PUB_KEY_FP,
      executionTier: 'trusted-realm',
      zipSha256: ZIP_SHA,
      zipBytes: 1024,
      downloadUrl: `https://github.com/CyberNova2333/weftale-extension-shop/releases/download/ext-demo.mod-release/${ZIP_SHA.slice(7)}.zip`,
      blobCached: false,
      dependencies: [],
      unitIds: ['demo.mod'],
    }],
    graph: [{
      id: 'demo.mod',
      version: '1.0.0',
      manifest: { sha256: ZIP_SHA, bytes: 512 },
      zipSha256: ZIP_SHA,
      dependencies: [],
    }],
    permissionSummary: { schema: 1, requiresTrustedRealm: true, packages: [] },
    permissionDiff: null,
    existingGeneration: 0,
    missingBlobPackageIds: ['demo.mod'],
    ...over,
  }
}

function mountDialog(pending: PendingRegistryConfirm, guard = okGuard()) {
  const done = vi.fn()
  const handle = registryConfirmDialog(pending, guard, done)
  document.body.append(handle.element)
  handle.focus()
  const footButtons = () => [...handle.element.querySelectorAll<HTMLButtonElement>('.sui-foot button')]
  return {
    element: handle.element,
    handle,
    done,
    reject: () => footButtons()[0]!,
    approve: () => footButtons()[1]!,
  }
}

describe('独立信任源商店确认对话框（SUI）', () => {
  it('默认焦点在拒绝、Esc 等同拒绝，trusted-realm 须勾选独立复选框与倒计时后才可点击', () => {
    vi.useFakeTimers()
    const approve = vi.fn(async () => {})
    const decline = vi.fn()
    const pending: PendingRegistryConfirm = {
      preview: samplePreview(),
      isDesktopAutoDownload: true,
      stageLocalBytes: vi.fn(),
      approve,
      decline,
    }
    const d = mountDialog(pending)
    expect(document.activeElement).toBe(d.reject())
    expect(d.element.textContent).toContain(location.origin)

    vi.advanceTimersByTime(1600)
    // 即使倒计时已到，未勾选 trusted-realm 复选框前同意按钮仍禁用
    expect(d.approve().disabled).toBe(true)

    const checkbox = d.element.querySelector<HTMLInputElement>('#sui-trusted-realm-consent')!
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change'))
    expect(d.approve().disabled).toBe(false)

    // Esc 必须始终走 decline
    d.handle.element.querySelector('.sui-frame')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(decline).toHaveBeenCalledTimes(1)
    expect(approve).not.toHaveBeenCalled()
  })

  it('浏览器模式下必须选入并校验通过缺失的本地 ZIP 后才启用同意按钮', async () => {
    vi.useFakeTimers()
    const approve = vi.fn(async () => {})
    const stageLocalBytes = vi.fn(async () => ({ blobCached: true, missingBlobPackageIds: [] }))
    const pending: PendingRegistryConfirm = {
      preview: samplePreview({
        environment: 'browser',
        requiresTrustedRealm: false,
      }),
      isDesktopAutoDownload: false,
      stageLocalBytes,
      approve,
      decline: vi.fn(),
    }
    const d = mountDialog(pending)
    vi.advanceTimersByTime(1600)
    expect(d.approve().disabled).toBe(true)

    const link = d.element.querySelector<HTMLAnchorElement>('a[target="_blank"]')!
    expect(link.href).toContain('/ext-demo.mod-release/')

    const input = d.element.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], 'demo.zip', { type: 'application/zip' })
    Object.defineProperty(input, 'files', { value: [file] })
    input.dispatchEvent(new Event('change'))

    await vi.waitFor(() => expect(stageLocalBytes).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(d.approve().disabled).toBe(false))

    d.approve().click()
    await vi.waitFor(() => expect(approve).toHaveBeenCalledWith({ trustedRealmApproved: true }))
  })
})
