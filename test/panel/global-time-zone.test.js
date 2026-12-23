import test from 'node:test'
import assert from 'node:assert/strict'
import { find, text, loadPanel } from '../helpers/panel-render.js'

test('时区设置同时显示浏览器和服务器时区，区分是否一致', () => {
  const ui = loadPanel(['TimeZoneSettings'])
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const other = zone === 'UTC' ? 'Asia/Shanghai' : 'UTC'
  for (const serverZone of [zone, other]) {
    const { tree } = ui.render('TimeZoneSettings', { draft: { timeZone: '' }, serverZone })
    const content = text(tree)
    assert.ok(content.includes(serverZone === zone ? '时区一致' : '时区不同'))
    assert.ok(content.includes('浏览器 · ' + zone) && content.includes('服务器 · ' + serverZone))
  }
})

test('同步时区与恢复服务器时区均需确认，仅修改草稿', async () => {
  const ui = loadPanel(['TimeZoneSettings'])
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  let draft = { timeZone: '' }
  let modal
  ui.env.document = {
    querySelector: () => null,
    body: { append: node => { modal = node } },
    createElement: tag => ({
      tag, children: [], setAttribute() {}, showModal() {}, focus() {}, remove() {},
      append(node) { this.children.push(node) },
      close(action) { this.returnValue = action; this.onclose() },
    }),
  }
  const click = async (label, action) => {
    const { tree } = ui.render('TimeZoneSettings', {
      draft, setDraft: update => { draft = update(draft) },
    })
    const original = draft
    const pending = find(tree, node => node.type === 'button' && text(node) === label).props.onClick()
    assert.equal(draft, original)
    const message = find(modal, node => node.tag === 'p').textContent
    assert.match(message, /同一个 DSH 进程内的其他插件.*不会修改操作系统时钟/)
    assert.ok(message.includes(label === '跟随服务器' ? label : zone))
    find(modal, node => node.tag === 'button' && node.textContent === action).onclick()
    await pending
    assert.equal(ui.calls.length, 0)
  }
  await click('同步浏览器时区', '取消')
  assert.equal(draft.timeZone, '')
  await click('同步浏览器时区', '确定')
  assert.equal(draft.timeZone, zone)
  await click('跟随服务器', '取消')
  assert.equal(draft.timeZone, zone)
  await click('跟随服务器', '确定')
  assert.equal(draft.timeZone, '')
})
