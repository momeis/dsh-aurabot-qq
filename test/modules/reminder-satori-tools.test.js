import { promptBlock, createPromptSnapshot } from '../../src/core/module/kernel/prompts.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createContributions } from '../../src/core/module/kernel/contributions.ts'
import { aurabotSystemPrompt } from '../../src/persona/personas.ts'
import {
  promptMessage,
  promptQuote,
  textElements,
} from '../../packages/modules/chat/format/prompt-message.ts'
import { flatHistory, identityNote } from '../../packages/modules/chat/history.ts'
import { createSessionBindings } from '../../packages/modules/chat/session/bindings.ts'
import { h } from '../../src/core/message/element/element.ts'
import { clockLabel } from '../../src/chat/reply/format/sanitize.ts'

test('子任务不复制主会话提示词，主会话跟随插件卸载', () => {
  const live = new Map(['prompt', 'tool'].map(category => [category, {
    key: category, moduleId: category, source: 'user', def: { category, platforms: ['qq'] },
    contexts: ['section', 'turn', 'context'].map(kind => promptBlock(category, kind, 'style', '风格')),
  }]))
  const reg = createContributions(live, () => ({}), assert.fail, assert.fail)
  const blocks = ['section', 'context', 'turn'].flatMap(k => reg.promptBlocks(k))
  for (const block of blocks) assert.equal(block.read({ task: true, target: { platform: 'qq' } }), '')
  const section = reg.promptBlocks('section').find(b => b.name.includes('prompt'))
  assert.equal(section.read({}), '风格')
  live.delete('prompt')
  assert.equal(section.read({}), '')
})

test('#87 ctx.prompt 支持静态文本、动态回调、按房间轮次提醒与插件清理', () => {
  const recA = {
    key: 'mod-a',
    moduleId: 'mod-a',
    instance: 'mod-a',
    contexts: [],
    rules: [],
    dshTools: [],
    tools: [],
  }
  const recB = {
    key: 'mod-b',
    moduleId: 'mod-b',
    instance: 'mod-b',
    contexts: [],
    rules: [],
    dshTools: [],
    tools: [],
  }
  const live = new Map([
    ['mod-a', recA],
    ['mod-b', recB],
  ])
  const reg = createContributions(
    live,
    () => ({}),
    () => {},
    () => {},
  )

  recA.contexts.push(promptBlock('mod-a', 'section', 'lookup', '【梗知识库】按需查梗'))
  recA.contexts.push(promptBlock('mod-a', 'context', 'dynamic', ({ chat }) => (chat?.kind === 'private' ? ['【动态规则】仅私聊', ''] : '')))
  const offTurn1 = reg.addTurnReminder('mod-b', 'private:1#qq/bot', '[GIF 关键帧说明] 3x3 网格图')
  reg.addTurnReminder('mod-b', 'private:2#qq/bot', '其他房间的轮次提醒')

  const room1 = reg.contextFor({ chat: { kind: 'private', chatId: 'private:1#qq/bot' } })
  assert.match(reg.promptBlocks('section')[0].read({}), /【梗知识库】按需查梗/)
  assert.doesNotMatch(room1, /梗知识库/)
  assert.match(room1, /【动态规则】仅私聊/)
  assert.doesNotMatch(room1, /GIF 关键帧说明/)
  assert.deepEqual(reg.takeTurnReminders('private:1#qq/bot'), ['[GIF 关键帧说明] 3x3 网格图'])
  assert.doesNotMatch(room1, /其他房间的轮次提醒/)

  reg.clearTurnReminders('private:1#qq/bot')
  const afterClear = reg.contextFor({ chat: { kind: 'private', chatId: 'private:1#qq/bot' } })
  assert.doesNotMatch(afterClear, /GIF 关键帧说明/)
  assert.match(afterClear, /动态规则/)

  offTurn1()
  reg.clearTurnReminders(undefined, 'mod-b')
  live.delete('mod-a')
  live.delete('mod-b')
  assert.equal(reg.contextFor({ chat: { kind: 'private', chatId: 'private:2#qq/bot' } }), '')
})

test('#87 aurabotSystemPrompt 明确 Satori XML 协议与系统提醒边界', () => {
  const sys = aurabotSystemPrompt()
  assert.match(sys, /AuraBot 系统协议/)
  assert.match(sys, /<message\b/)
  assert.match(sys, /<quote\b/)
  assert.match(sys, /系统提醒/)
})

test('#88 入站消息与引用块按 Satori XML 严格转义属性且保留元素结构', () => {
  const tQuote = Date.UTC(2026, 10, 9, 13, 33)
  const tMsg = Date.UTC(2026, 10, 9, 13, 34)
  const quote = promptQuote('q-1', {
    ok: true,
    uid: 'u"1',
    who: 'A&B<测试>',
    isBot: true,
    time: tQuote,
    text: '第一行\n第二行"引文"',
    source: '来源<1>',
  })
  assert.equal(
    quote,
    `<quote id="q-1" userId="u&quot;1" userName="A&amp;B&lt;测试&gt;" role="bot" time="${clockLabel(tQuote)}" content="第一行 第二行&quot;引文&quot;" source="来源&lt;1&gt;"/>`,
  )
  assert.equal(promptQuote('missing', null), '<quote id="missing"/>')

  const msg = promptMessage(
    { mid: 'in-123', uid: 'admin', nick: 'Admin', t: tMsg },
    [h.at('bot1', '小鱼'), ...textElements('你好\n世界')],
    quote,
    '[3] ',
  )
  assert.equal(
    msg,
    `${quote}<message seq="3" id="in-123" userId="admin" userName="Admin" time="${clockLabel(tMsg)}"><at id="bot1" name="小鱼"/> 你好\n世界</message>`,
  )
  assert.doesNotMatch(msg, /\{"messageId":/)

  const rows = flatHistory(
    [
      { id: 'm1', userId: 'bot1', userName: '小鱼', content: '大家好', createdAt: 0 },
      {
        id: 'm2',
        userId: 'u2',
        userName: '路人',
        elements: [h.at('bot1', '小鱼'), h.text(' 嗨')],
        createdAt: 0,
      },
    ],
    'bot1',
  )
  assert.equal(
    rows[0],
    '<message id="m1" userId="bot1" userName="小鱼" role="bot">大家好</message>',
  )
  assert.equal(
    rows[1],
    '<message id="m2" userId="u2" userName="路人" mentioned="true"><at id="bot1" name="小鱼"/> 嗨</message>',
  )
  assert.match(identityNote('sandbox', 'bot1'), /role="bot"/)
})

test('#89 会话绑定对重复工具名与冲突 legacy 别名严格去重', () => {
  const registered = []
  const agent = {
    id: 'sess-dedup',
    session: { id: 'sess-dedup' },
    ctx: {
      tools: {
        register(tool) {
          registered.push(tool.name)
          return () => {}
        },
        restrict() {
          return () => {}
        },
      },
      systemPrompt: {
        context() {
          return () => {}
        },
      },
    },
  }
  const bindings = createSessionBindings({
    assertActive() {},
    isDisposed: () => false,
    getConfig: () => ({ chat: {}, stickers: {} }),
    log: { info() {}, debug() {}, warn() {} },
    buildTools: () => [
      {
        name: 'aura-tool-alpha',
        description: 'a1',
        parameters: { type: 'object' },
        execute: async () => ({ ok: true }),
      },
      {
        name: 'aura-tool-alpha',
        description: 'a2',
        parameters: { type: 'object' },
        execute: async () => ({ ok: true }),
      },
      {
        name: 'aura-tool-beta',
        description: 'b',
        parameters: { type: 'object' },
        execute: async () => ({ ok: true }),
        legacyTools: [
          {
            name: 'aura-tool-alpha',
            description: 'dup-legacy',
            parameters: { type: 'object' },
            execute: async () => ({ ok: true }),
          },
          {
            name: 'aura-tool-old',
            description: 'old1',
            parameters: { type: 'object' },
            execute: async () => ({ ok: true }),
          },
          {
            name: 'aura-tool-old',
            description: 'old2',
            parameters: { type: 'object' },
            execute: async () => ({ ok: true }),
          },
        ],
      },
    ],
    toolsGeneration: () => 1,
    botSelfId: () => 'bot1',
    hooks: {},
    turnState: new Map(),
    turnGuard: { running: new Set(), groupChatAllowed: () => true },
    outbound: { sendText: async () => {}, sendSticker: async () => {} },
    contextProviders: [],
    sourcesFor: () => ({
      chatId: 'private:1#qq/bot',
      system: new Map(),
      context: '',
      memory: [],
      userText: '',
    }),
    outputSources: new Map(),
    cleaningFor: () => ({}),
    replyDifferencesFor: () => '',
    outputScope: { run: (_s, fn) => fn() },
    random: () => 0.5,
  })
  bindings.mount(agent, { kind: 'private', chatId: 'private:1#qq/bot', userId: '1' }, 'full')
  assert.deepEqual(registered, ['aura-tool-alpha', 'aura-tool-beta', 'aura-tool-old'])
})

test('按块、按会话记录变化，清理卸载块，稳定排序与加载顺序无关', () => {
  const a = createPromptSnapshot(), b = createPromptSnapshot()
  const live = new Map(['b', 'a'].map(key => [key, { key, contexts: [
    promptBlock(key, 'section', 'z', key + '2'), promptBlock(key, 'section', 'a', key + '1'),
  ] }]))
  const reg = createContributions(live, () => ({}), () => {}, () => {})
  const blocks = reg.promptBlocks('section')
  assert.deepEqual(blocks.map(block => block.read({})), ['a1', 'a2', 'b1', 'b2'])
  for (const block of blocks) assert.equal(a.update(block.name, block.read({})), true)
  assert.equal(a.update(blocks[0].name, 'a1'), false)
  assert.equal(a.update(blocks[1].name, 'a3'), true)
  assert.equal(b.update(blocks[0].name, 'a1'), true)
  live.delete('b')
  assert.equal(blocks[2].read({}), '')
  a.keep(reg.promptBlocks('section').map(block => block.name))
  assert.equal(a.text(), 'a1\n\na3')
  assert.equal(b.text(), 'a1')
  assert.throws(() => promptBlock('bad', 'turn', '', 'x'), /ID/)
})
