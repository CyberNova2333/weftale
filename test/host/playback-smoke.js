async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, bypassCSP: false })
  const app = await context.newPage()
  app.setDefaultTimeout(8000)
  const errors = []
  app.on('pageerror', (error) => errors.push(error.message))
  const checks = []
  const check = (condition, name) => {
    if (!condition) throw new Error(`播放界面实测失败：${name}`)
    checks.push(name)
  }
  const advance = async () => {
    await app.waitForTimeout(180)
    await app.locator('.adv-dialog-view').focus()
    await app.keyboard.press('Space')
  }
  try {
    await app.goto('http://localhost:5173/')
    await app.waitForFunction(() => document.documentElement.dataset.advBoot === 'ready')
    check(await app.getByRole('button', { name: '浅色', exact: true }).count() === 1, '首次启动浅色')
    await app.getByRole('button', { name: '一封晚到的信 · 路口', exact: true }).click()
    await app.waitForSelector('.adv-dialog-text')
    await advance()
    await advance()
    await app.waitForSelector('.adv-choice-option')
    check(await app.locator('.adv-choice-option:disabled').count() === 1, '不可选的分支显示且禁用')
    await app.waitForTimeout(180)
    await app.keyboard.press('Escape')
    await app.getByRole('button', { name: '存读档', exact: true }).filter({ visible: true }).click()
    await app.locator('.save-card').first().getByRole('button', { name: '保存', exact: true }).click()
    await app.locator('.save-card').first().getByRole('button', { name: '读取', exact: true }).waitFor()
    check((await app.locator('.save-card').first().innerText()).includes('PC 3'), '保存分支位置与章节身份')
    for (const viewport of [{ width: 1280, height: 800 }, { width: 915, height: 412 }, { width: 360, height: 640 }]) {
      await app.setViewportSize(viewport)
      const last = app.locator('.save-card').last().getByRole('button', { name: '保存', exact: true })
      await last.scrollIntoViewIfNeeded()
      check(await last.evaluate((button) => {
        const bounds = button.getBoundingClientRect()
        return bounds.width > 0 && bounds.bottom <= innerHeight && button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
      }), `${viewport.width}×${viewport.height} 可滚动到第 20 槽并命中按钮`)
    }
    await app.keyboard.press('Escape')
    check(await app.getByRole('dialog', { name: '存读档', exact: true }).count() === 0, '列表重画后 Esc 仍关闭存档界面')
    await app.getByRole('button', { name: '01 沿河边走，听听水声' }).click()
    await app.waitForFunction(() => document.querySelector('.adv-dialog-text')?.textContent.includes('河水'))
    await app.waitForTimeout(180)
    await app.getByRole('button', { name: '存读档', exact: true }).filter({ visible: true }).click()
    await app.locator('.save-card').first().getByRole('button', { name: '读取', exact: true }).click()
    await app.waitForSelector('.adv-choice-option')
    await app.waitForTimeout(180)
    await app.getByRole('button', { name: '02 穿过小巷，看看街灯' }).click()
    await app.waitForFunction(() => document.querySelector('.adv-dialog-text')?.textContent.includes('小巷'))
    check(true, '等待对话时读档，回到分支点并改选另一支')
    await advance()
    await app.waitForFunction(() => document.querySelector('.adv-speaker')?.textContent === '守钟人')
    check(true, '恢复的章节播完后自动接下一章')
    await app.setViewportSize({ width: 1280, height: 800 })
    await app.getByRole('button', { name: '浅色', exact: true }).click()
    await app.getByRole('button', { name: /^降级记录 ·/ }).click()
    for (const viewport of [{ width: 1280, height: 800 }, { width: 915, height: 412 }, { width: 360, height: 640 }]) {
      await app.setViewportSize(viewport)
      check(await app.locator('.degrade-drawer').evaluate((drawer) => [...drawer.querySelectorAll('button')].every((button) => {
        const bounds = button.getBoundingClientRect()
        return bounds.bottom <= innerHeight && button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
      })), `${viewport.width}×${viewport.height} 深色抽屉按钮可命中`)
    }
    await app.locator('.degrade-drawer').getByRole('button', { name: '关闭', exact: true }).click()
    await advance()
    await advance()
    await app.getByRole('dialog', { name: '本段剧本已结束' }).waitFor()
    check(errors.length === 0, '播放到结束且没有页面异常')
    return { passed: checks.length, checks }
  } finally {
    await context.close()
  }
}
