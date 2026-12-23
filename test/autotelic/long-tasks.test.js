import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { presetFor } from '../../src/chat/policy/rules/access.ts'
import { rulesText } from '../../src/persona/personas.ts'
import { createDangerGuard } from '../../src/security/danger.ts'

test('聊天默认自主选择，历史开关失效，额外授权默认关闭', () => {
  for (const raw of [{}, { longTasks: false, forceDelegation: false }, { longTasks: true, forceDelegation: true }]) {
    const cfg = normalize(raw)
    assert.ok(!('longTasks' in cfg) && !('forceDelegation' in cfg))
    for (const key of ['taskStrategy', 'delegateAdminHost', 'subagentBackground']) assert.ok(!(key in cfg))
    assert.equal(cfg.delegatedTaskMinutes, 180)
    assert.equal(presetFor('full', cfg), 'aurabot-private-long')
    assert.equal(presetFor('social', cfg), 'aurabot-social')
    const text = rulesText('private', cfg)
    assert.match(text, /优先自己.*研究方案.*验收标准.*后台.*批量/)
    assert.equal(rulesText('private', { ...cfg, taskStrategy: 'main' }), text)
    assert.match(rulesText('social', { ...cfg, taskStrategy: 'delegate' }), /工具未授权或调用失败不能作为委派理由/)
    assert.doesNotMatch(text, /subagent|spawn_teammate|放到后台/)
  }
})

test('授权会话预设提供可按轮次收起的本机工具，普通聊天不加载', () => {
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(yml, /^\s*(- id:|name:).*agent-team/m)
  const presets = yml.split('    - id: preset-aurabot-')
  for (const name of ['private', 'private-long', 'group-owner', 'social']) {
    const preset = presets.find(p => p.split(/\r?\n/)[0] === name)
    assert.ok(preset, name)
    assert.doesNotMatch(preset, /- id: tool-(jobs|schedule)/)
    for (const tool of ['bash', 'pwsh', 'fs', 'fs-search', 'web'])
      assert.equal(preset.includes('- id: tool-' + tool), name !== 'social', name + ' ' + tool)
  }
  const worker = presets.find(p => p.startsWith('subagent'))
  for (const tool of ['bash', 'pwsh', 'fs', 'web']) assert.ok(worker.includes('- id: tool-' + tool))
})

test('spawn_teammate 只有主人私聊能用', async () => {
  const guard = createDangerGuard({
    getConfig: () => ({ owners: [{ platform: 'qq', userId: '1' }] }),
    chatOfSession: (id) =>
      ({
        own: 'private:1#qq/adapter-onebot',
        group: 'group:9#qq/adapter-onebot',
        other: 'private:2#qq/adapter-onebot',
        sys: 'system:diary',
      })[id] || '',
  })
  const run = (id, name = 'spawn_teammate') =>
    guard.preExecute({ name, agent: { session: { id } } }, async () => ({ kind: 'allow' }))
  for (const tool of ['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_agent']) {
    assert.equal((await run('own', tool)).kind, 'allow')
    for (const id of ['group', 'other', 'sys']) assert.equal((await run(id, tool)).kind, 'deny', tool)
  }
  assert.equal((await run('dsh-normal')).kind, 'allow', 'DSH 自己的会话不管')
  assert.equal((await run('group', 'send_message')).kind, 'allow')
})
