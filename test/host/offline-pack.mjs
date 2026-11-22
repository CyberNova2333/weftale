// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

/** 原创最小剧本。只准备包文件，装载、信任审批、存读档均经玩家入口。 */
export function localStoryFiles() {
  const story = {
    'data/script/chapters/offline/test.json': { title: '断网测试章节', entry: 'offline:test' },
    'data/script/graphs/offline/test.json': {
      ir: '1.0', id: 'offline:test', entry: 'start', edges: [],
      nodes: { start: { body: [{ op: 'core:say', args: { text: '断网也能读到此行。' } }, { op: 'core:end' }] } },
    },
  }
  const files = Object.fromEntries(Object.entries(story).map(([key, value]) => [key, JSON.stringify({ value })]))
  files['pack.json'] = JSON.stringify({
    format: 1, id: 'offline.test', kind: 'datapack', version: '1.0.0', name: '本机测试包', publisher: 'Example',
    ir: '^1', persistence: 'closed', flagNamespaces: ['offline'],
    files: Object.fromEntries(Object.entries(files).map(([key, data]) => [key, 'sha256:' + createHash('sha256').update(data).digest('hex')])),
  })
  return files
}

/** 两端用同一包、相同的玩家操作。取消缺包读档后逐字段核对整条原档。 */
export async function verifyOfflinePack({ evaluate, click, wait, approve, restart }) {
  const loadPack = async () => {
    await click('[data-skin="shell.capsule.import"]')
    await click('[data-skin="import.pack.button"]')
  }
  const readSlot = () => evaluate(async () => {
    const db = await new Promise((ok, fail) => {
      const request = indexedDB.open('adv-save')
      request.onsuccess = () => ok(request.result)
      request.onerror = () => fail(request.error)
    })
    try {
      return await new Promise((ok, fail) => {
        const request = db.transaction('slots').objectStore('slots').getAll()
        request.onsuccess = () => ok(request.result)
        request.onerror = () => fail(request.error)
      })
    } finally { db.close() }
  })
  await loadPack()
  await approve()
  const enter = async () => {
    await wait(() => [...document.querySelectorAll('.home-chapter')].some(card => card.textContent.includes('断网测试章节')))
    await evaluate(() => [...document.querySelectorAll('.home-chapter')].find(card => card.textContent.includes('断网测试章节')).querySelector('button').click())
  }
  await enter()
  const line = () => document.querySelector('.adv-dialog-text')?.textContent.includes('断网也能读到此行。')
  await wait(line)
  await click('[data-skin="playback.button.menu"]')
  await click('[data-skin="modal.button.save"]')
  const card = '.save-card:nth-of-type(2)'
  await click(card + ' [data-skin="save.button.write"]')
  await wait(() => document.querySelector('.save-card:nth-of-type(2) [data-skin="save.button.load"]'))
  const original = await readSlot()
  assert.ok(original.length)
  await restart()
  await click('[data-skin="home.button.save"]')
  await click(card + ' [data-skin="save.button.load"]')
  await wait(() => document.querySelector('.missing-units')?.textContent.includes('offline.test @ 1.0.0')
    && document.body.textContent.includes('重新选择本机目录或 ZIP'))
  await click('[data-skin="modal.button.cancel"]')
  assert.deepEqual(await readSlot(), original)
  await restart()
  await loadPack()
  await wait(() => [...document.querySelectorAll('.home-chapter')].some(card => card.textContent.includes('断网测试章节')))
  await click('[data-skin="home.button.save"]')
  await click(card + ' [data-skin="save.button.load"]')
  await wait(line)
  assert.deepEqual(await readSlot(), original)
}
