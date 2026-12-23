import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const readRow = () => {
  const source = readFileSync(
    new URL('../../client/tabs/system/ModulePanels.tsx', import.meta.url),
    'utf8',
  )
  const start = source.indexOf('function ModuleRow(')
  const end = source.indexOf('\nfunction ', start + 1)
  assert.ok(start > 0 && end > start, 'client 源码里找不到 ModuleRow')
  return source.slice(start, end)
}

test('ModuleRow 删除按钮覆盖社区模块与本地模块', () => {
  const row = readRow()
  assert.ok(row.includes("'/modules/community/remove'"), '社区模块走现有卸载接口')
  assert.ok(row.includes("'/modules/remove'"), '本地模块走新增删除接口')
  assert.ok(row.includes('&& m.community ?'), '社区模块按钮条件')
  assert.match(row, /&&\s*!m\.community\s*&&\s*!m\.localDevelopment\s*\?/, '本地删除按钮排除社区模块和开发目录源码')
  assert.ok(row.includes("m.builtin ? '删除副本' : '删除'"), '内置副本与自写模块的按钮文案')
  assert.ok(row.includes('const purge = await confirmRemoval('), '删除前确认是否清数据和设置')
})
