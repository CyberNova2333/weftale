import { expect, it } from 'vitest'
import { signingFixture } from '../helpers/signing-fixture'
import { runSigningProbe } from '../host/signing-probe'

it('与真实宿主复用同一份签名清单用例', async () => {
  expect(await runSigningProbe(await signingFixture())).toHaveLength(9)
})
