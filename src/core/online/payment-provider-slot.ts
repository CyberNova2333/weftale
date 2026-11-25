// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 支付提供方实现位 payment:provider@1（设计文稿 §18 Online、§29 Phase 5 第 4 批、TBD 12，doc-v1.132.0）。
//
// - 策略：trusted、single、onUnload: fallback、default: builtin、selectPolicy: never；
// - 切换至第三方支付提供方后绝不访问内置凭据保险库、会话令牌或宿主支付秘钥，亦不静默回落内置支付。

import { SlotError, type ImplSlot } from '../../shared/slots'
import type { PaymentChannelKind, PaymentProvider } from '../../shared/online-types'
import { ManagedImplSlot, unwrapSlotOriginal } from './managed-impl-slot'

export interface PaymentProviderCandidate {
  readonly name: string
  readonly label?: string
  readonly builtin: boolean
  readonly channelKind: PaymentChannelKind
}

const PROVIDER_METHODS = [
  'createOrder',
  'startCheckout',
  'pollCheckout',
  'queryStatus',
  'verifyOrder',
  'cancelOrder',
] as const

export class PaymentProviderSlot extends ManagedImplSlot<PaymentProvider, PaymentProviderCandidate> {
  readonly #hostChannelKind: () => PaymentChannelKind

  constructor(
    decl: ConstructorParameters<typeof ImplSlot<PaymentProvider>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<PaymentProvider>>[1],
    hostChannelKind: () => PaymentChannelKind,
    onChanged: () => void = () => {},
  ) {
    super('支付提供方', decl, authorizer, onChanged)
    this.#hostChannelKind = hostChannelKind
  }

  protected override validateImpl(_name: string, entry: unknown, isBuiltin: boolean): void {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new SlotError('支付提供方条目须为对象')
    }
    const raw = entry as Partial<PaymentProvider> & Record<string, unknown>
    let methodCount = 0
    for (const key of PROVIDER_METHODS) {
      if (raw[key] !== undefined) {
        if (typeof raw[key] !== 'function') {
          throw new SlotError(`支付提供方的 ${key} 必须为函数`)
        }
        methodCount++
      }
    }
    if (!isBuiltin && methodCount === 0) {
      throw new SlotError('第三方支付提供方至少须实现一种订单或结账方法')
    }
  }

  protected override toCandidate(name: string, impl: PaymentProvider, builtin: boolean): PaymentProviderCandidate {
    // 第三方支付提供方严禁冒充内置 host-loopback / trust-origin-redirect 通道
    const channelKind: PaymentChannelKind = builtin
      ? unwrapSlotOriginal(this).#hostChannelKind()
      : 'external-adapter'
    return Object.freeze({
      name,
      ...(impl.label ? { label: impl.label } : {}),
      builtin,
      channelKind,
    })
  }
}
