import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnQueue } from '../../packages/modules/chat/turn/queue.ts'
import { h } from '../../src/core/message/element/element.ts'
import { parseInbound } from '../../packages/modules/chat/events/parse.ts'
import { normalize } from '../../src/core/config/index.ts'
import { roomSettings } from '../../src/chat/policy/room-settings.ts'

function setup(t, classify, overrides = {}, chat = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const config = normalize({ merge: overrides, chat })
  const sent = []
  const turnGuard = {
    groupChatAllowed: () => true,
    isBusy: () => false,
    clearRunning() {},
    turnSignature: () => '',
    pending: new Map(),
    RANK: {},
    busyTurns: new Map(),
    busySessions: new Map(),
    busy: new Map(),
  }
  const queue = createTurnQueue({
    getConfig: () => config,
    isDisposed: () => false,
    turnGuard,
    groups: { groupEngagedRun: new Map(), groupRefs: new Map(), groupMusts: new Map() },
    groupPrompt: async () => ({ text: '群聊', query: '', speakers: [], archiveMessages: [] }),
    lastSpeaker: new Map(),
    classify,
    log: { info() {} },
    pushToSession: async (chat, content) => sent.push([chat.chatId, content[0].text]),
  })
  const say = (text, id = 'sandbox:a') =>
    queue.enqueue(
      { kind: 'private', chatId: id },
      [{ type: 'text', text }],
      'admin',
      false,
      'must',
      { userText: text },
    )
  const tick = async (ms) => {
    await Promise.resolve()
    await Promise.resolve()
    t.mock.timers.tick(ms)
    await Promise.resolve()
    await Promise.resolve()
  }
  return { say, tick, sent, queue, config }
}

test('私聊立即提交不调用分类器，跳过引子和缺少说明的转发，不改变群聊', async (t) => {
  const calls = []
  const { say, queue, sent, tick } = setup(t, async text => { calls.push(text); return 1 },
    {}, { inputWait: { mode: 'off' } })
  say('哦对了')
  await tick(0)
  queue.enqueue({ kind: 'private', chatId: 'p' }, [{ type: 'text', text: '转发' }], 'u',
    false, 'must', { forwardCaption: '' })
  await tick(0)
  say('完整句子。', 'other')
  await tick(0)
  assert.deepEqual(sent.map(s => s[1]), ['哦对了', '转发', '完整句子。'])
  assert.deepEqual(calls, [])
  queue.enqueue({ kind: 'group', chatId: 'g' }, [], 'a', false, 'must', { userText: '群聊' })
  await tick(0)
  assert.deepEqual(calls, ['群聊'])
  assert.equal(sent.length, 3)
  await tick(5000)
  assert.equal(sent.length, 4)
})

test('私聊阈值等于分数时按基础停顿，低于阈值时只等设定的总时长', async t => {
  const { say, tick, sent } = setup(t, async s => s === '甲' ? 0.6 : 0.59, {},
    { inputWait: { mode: 'fixed', threshold: 0.6, quietSec: 1, incompleteSec: 2 } })
  say('甲', 'a')
  say('乙', 'b')
  await tick(999)
  assert.equal(sent.length, 0)
  await tick(1)
  assert.deepEqual(sent, [['a', '甲']])
  await tick(1000)
  assert.deepEqual(sent[1], ['b', '乙'])
})

test('改成立即提交会让尚未返回的分类结果失效', async t => {
  let finish
  const { config, say, tick, sent } = setup(t, () => new Promise(resolve => { finish = resolve }))
  say('先说一件事')
  config.chat.inputWait.mode = 'off'
  say('补充')
  finish(0.1)
  await tick(0)
  assert.deepEqual(sent, [['sandbox:a', '先说一件事\n补充']])
  await tick(20000)
  assert.equal(sent.length, 1)
})

for (const [gap, wait] of [[1000, 4125], [8000, 5875]]) {
  test('私聊跟随语速按近期连发间隔调整且不同会话独立 ' + gap, async t => {
    const { say, tick, sent } = setup(t, async () => 1)
    for (let i = 0; i < 3; i++) {
      say('哦对了')
      await tick(gap)
    }
    say('就是这样了。')
    say('独立会话。', 'b')
    await tick(wait - 1)
    assert.equal(sent.some(([id]) => id === 'sandbox:a'), false)
    assert.equal(sent.some(([id]) => id === 'b'), wait > 5000)
    await tick(1)
    assert.ok(sent.some(([id]) => id === 'sandbox:a'))
    await tick(5000)
    assert.equal(sent.length, 2)
  })
}

test('会话等待配置保留部分继承，非法值回退，延长等待不短于基础停顿', () => {
  const key = JSON.stringify(['sandbox', 'private', 'a'])
  const cfg = normalize({
    chat: { inputWait: { mode: 'adaptive', quietSec: 4, threshold: 0.65 } },
    chatRooms: { [key]: { chat: { inputWait: { mode: 'invalid', threshold: null, incompleteSec: -5 } } } },
  })
  assert.deepEqual(roomSettings(cfg, key).chat.inputWait,
    { mode: 'adaptive', quietSec: 4, incompleteSec: 4, threshold: 0.65 })
  assert.equal(cfg.chat.inputWait.incompleteSec, 15)
  assert.deepEqual(normalize({ chat: { inputWait: { quietSec: 100, threshold: -1, incompleteSec: 99 } } }).chat.inputWait,
    { mode: 'adaptive', quietSec: 15, incompleteSec: 30, threshold: 0 })
  assert.deepEqual(normalize({}).chat.inputWait,
    { mode: 'adaptive', quietSec: 5, incompleteSec: 15, threshold: 0.8 })
  assert.deepEqual(normalize({ chat: { inputWait: { quietSec: 0, incompleteSec: -1 } } }).chat.inputWait,
    { mode: 'adaptive', quietSec: 1, incompleteSec: 1, threshold: 0.8 })
})

test('快速连发积累足够样本后，基础停顿仍至少一秒', async t => {
  const { say, tick, sent } = setup(t, async () => 1)
  for (let i = 0; i < 12; i++) {
    say('哦对了')
    await tick(300)
  }
  say('说完了。')
  await tick(999)
  assert.equal(sent.length, 0)
  await tick(1)
  assert.equal(sent.length, 1)
})

test('私聊基础停顿与未说完等待可分别达到 15 秒和 30 秒', async t => {
  const { say, tick, sent } = setup(t, async () => 1, {},
    { inputWait: { quietSec: 15, incompleteSec: 30 } })
  say('说完了。', 'a')
  say('哦对了', 'b')
  await tick(14999)
  assert.equal(sent.length, 0)
  await tick(1)
  assert.deepEqual(sent, [['a', '说完了。']])
  await tick(14999)
  assert.equal(sent.length, 1)
  await tick(1)
  assert.deepEqual(sent[1], ['b', '哦对了'])
})

test('连发三个引子先等待，补完整句后按原顺序只提交一次', async (t) => {
  const inputs = []
  const { say, tick, sent } = setup(t, async (text) => {
    inputs.push(text.trim())
    return 0.99
  })
  for (const part of ['哦对了', '我想起来了', '就是']) {
    say(part)
    await tick(3200)
    assert.equal(sent.length, 0)
  }
  say('活动改到周六下午三点了，你能来吗？')
  await tick(5000)
  const all = '哦对了\n我想起来了\n就是\n活动改到周六下午三点了，你能来吗？'
  assert.deepEqual(inputs, [all])
  assert.deepEqual(sent, [['sandbox:a', all]])
})

test('分类器判断未完时继续等待；并行会话的完整问句正常提交', async (t) => {
  const { say, tick, sent } = setup(t, async (text) => (text.includes('回去拿') ? 0.1 : 0.99))
  say('我打算回去拿')
  say('几点集合？', 'sandbox:b')
  await tick(5000)
  assert.deepEqual(sent, [['sandbox:b', '几点集合？']])
  await tick(10000)
  assert.deepEqual(sent[1], ['sandbox:a', '我打算回去拿'])
})

test('迟到的分类结果不能抢在新分句前提交，停发后只提交一次', async (t) => {
  let resolve
  const { say, tick, sent } = setup(
    t,
    () =>
      new Promise((r) => {
        resolve = r
      }),
    { maxSec: 8 },
  )
  say('我今天')
  await tick(200)
  say('就是')
  resolve(1)
  await tick(0)
  await tick(14900)
  assert.equal(sent.length, 0)
  await tick(100)
  await tick(30000)
  assert.deepEqual(sent, [['sandbox:a', '我今天\n就是']])
})

test('旧配置关闭了连发合并也使用本地判断', async (t) => {
  let calls = 0
  const { say, tick, sent } = setup(
    t,
    async () => {
      calls++
      return 0.1
    },
    { enabled: false, checkCompleteness: false },
  )
  say('我发现')
  await tick(5000)
  assert.equal(calls, 1)
  assert.equal(sent.length, 0)
  await tick(10000)
  assert.equal(sent.length, 1)
})

test('模型不可用时按基础停顿提交', async (t) => {
  const { say, tick, sent } = setup(t, async () => {
    throw Error('离线')
  })
  say('明天几点集合？')
  await tick(5000)
  assert.equal(sent.length, 1)
})

test('分类器超时后仍提交一次', async (t) => {
  let resolve
  const { say, tick, sent } = setup(
    t,
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  say('明天几点集合？')
  await tick(5000)
  await tick(1000)
  resolve(0)
  await tick(10000)
  assert.equal(sent.length, 1)
})

test('截图里的拆词持续超过旧上限，结束时八段只提交一次', async (t) => {
  const { say, tick, sent } = setup(t, async (text) =>
    text.trim().endsWith('我发现') ? 0.1758 : 0.975,
  )
  const parts = ['哦对了', '我发现', '就是', '鸣潮', '好像', '要', '更新', '了']
  for (const part of parts.slice(0, -1)) {
    say(part)
    await tick(3150)
    assert.equal(sent.length, 0, part)
  }
  say('了')
  await tick(5000)
  assert.deepEqual(sent, [['sandbox:a', parts.join('\n')]])
})

test('整句高分但最新短片段不完整时等，单独的完整短答案按基础停顿回', async (t) => {
  const { say, tick, sent } = setup(t, async (text) => (text === '好像' ? 0.26 : 0.97))
  say('刚才我看了那个视频')
  await tick(300)
  say('好像')
  say('收到', 'sandbox:b')
  await tick(5000)
  assert.deepEqual(sent, [['sandbox:b', '收到']])
  await tick(9999)
  assert.equal(sent.length, 1)
  await tick(1)
  assert.deepEqual(sent[1], ['sandbox:a', '刚才我看了那个视频\n好像'])
  await tick(30000)
  assert.equal(sent.length, 2)
})

test('连续短片段在模型超时的情况下也能等到真正停顿', async (t) => {
  const { say, tick, sent } = setup(t, () => new Promise(() => {}))
  for (const part of ['说起', '那次', '旅行']) say(part)
  await tick(5000)
  await tick(1000)
  assert.equal(sent.length, 0)
  await tick(9000)
  assert.deepEqual(sent, [['sandbox:a', '说起\n那次\n旅行']])
})

test('同群两人交错讲话，完整度只用各自的文本，最后合并为一个群轮次', async (t) => {
  const inputs = []
  const { queue, tick, sent } = setup(t, async (text) => {
    inputs.push(text)
    return text === '我发现' ? 0.1 : 0.99
  })
  const say = (id, text) =>
    queue.enqueue({ kind: 'group', chatId: 'group:1' }, [], id, false, 'engaged', {
      userText: text,
    })
  say('a', '我发现')
  say('b', '你打游戏吗？')
  await tick(500)
  assert.equal(sent.length, 0)
  say('a', '活动改到下午三点了。')
  await tick(4999)
  assert.equal(sent.length, 0)
  await tick(1)
  assert.deepEqual(inputs, ['我发现', '你打游戏吗？', '我发现\n活动改到下午三点了。'])
  assert.deepEqual(sent, [['group:1', '群聊']])
})

function enqueueForward(queue, elements) {
  const msg = parseInbound({
    type: 'private',
    userId: 'admin',
    channelId: 'admin',
    bot: { platform: 'qq', id: 'adapter-onebot', selfId: 'bot' },
    elements,
  })
  queue.enqueue(
    { kind: 'private', chatId: 'sandbox:a' },
    [{ type: 'text', text: msg.text }],
    msg.userId,
    false,
    'must',
    { userText: msg.text, forwardCaption: msg.forwardCaption },
  )
}

test('单发合并转发后补问题，只判断提问并把转发和问题一起交给聊天模型', async (t) => {
  const inputs = []
  const { say, tick, sent, queue } = setup(t, async (text) => {
    inputs.push(text)
    return 1
  })
  const question = '你看得到合并转发的内容吗？'
  enqueueForward(queue, [
    h('forward', { id: 'record' }, [h('message', {}, [h.text('转发里的点歌菜单')])]),
  ])
  await tick(6000)
  assert.deepEqual(sent, [])
  assert.deepEqual(inputs, [])
  say(question)
  await tick(4999)
  assert.deepEqual(sent, [])
  await tick(1)
  await tick(30000)
  assert.deepEqual(inputs, [question])
  assert.deepEqual(sent, [['sandbox:a', '转发里的点歌菜单\n' + question]])
})

test('转发自带说明时按普通私聊停顿，正文不参与完整度判断', async (t) => {
  const inputs = []
  const { tick, sent, queue } = setup(t, async (text) => {
    inputs.push(text)
    return 1
  })
  enqueueForward(queue, [h('forward', {}, [h.text('别人说的')]), h.text('你怎么看？')])
  await tick(4999)
  assert.deepEqual(sent, [])
  await tick(1)
  assert.deepEqual(inputs, ['你怎么看？'])
  assert.deepEqual(sent, [['sandbox:a', '别人说的你怎么看？']])
})

test('只有未展开的转发也能在停顿后提交一次', async (t) => {
  const inputs = []
  const { tick, sent, queue } = setup(t, async (text) => {
    inputs.push(text)
    return 1
  })
  enqueueForward(queue, [h('forward', { id: 'record' })])
  await tick(14999)
  assert.deepEqual(sent, [])
  await tick(1)
  await tick(30000)
  assert.deepEqual(inputs, [])
  assert.deepEqual(sent, [['sandbox:a', '[合并转发]（ID record）']])
})

for (const [setting, limit] of [
  [undefined, 50],
  [30, 30],
  [72, 72],
  [90, 90],
  [10, 30],
  [100, 90],
]) {
  test('连续转发使用整轮最长等待 ' + setting, async (t) => {
    const { tick, sent, queue } = setup(t, async () => 1, {}, { maxInputWaitSec: setting })
    const count = Math.ceil(limit / 10)
    for (let i = 0; i < count; i++) {
      enqueueForward(queue, [h('forward', { id: String(i) })])
      await tick(i === count - 1 ? (limit - i * 10) * 1000 - 1 : 10000)
      assert.equal(sent.length, 0)
    }
    await tick(1)
    assert.deepEqual(sent, [['sandbox:a', Array.from({ length: count }, (_, i) => '[合并转发]（ID ' + i + '）').join('\n')]])
  })
}

test('单个会话的等待上限同样限制在 30 到 90 秒，无效覆盖值继承共用设置', () => {
  const key = JSON.stringify(['qq', 'private', 'alice'])
  for (const [input, expected] of [
    [100, 90],
    [1, 30],
    [57, 57],
    ['bad', undefined],
  ]) {
    const cfg = normalize({ chatRooms: { [key]: { chat: { maxInputWaitSec: input } } } })
    assert.equal(cfg.chatRooms[key].chat.maxInputWaitSec, expected)
  }
})

test('私聊合并后仅首条标注好感度，下一窗口使用最新分数', async (t) => {
  const { queue, sent, tick } = setup(t, async () => 1)
  const say = (mid, affinity) =>
    queue.enqueue({ kind: 'private', chatId: 'private:a' }, [], 'a', false, 'must', {
      privateMessage: {
        row: {
          uid: 'a',
          mid,
          affinity,
          alias: '阿甲',
          nick: '同名',
          role: 'owner',
          authority: 5,
          t: 1700000000000,
        },
        body: [h.text('今天好吗？')],
      },
      userText: '今天好吗？',
    })
  say('1', '60/友善')
  say('2', '60/友善')
  await tick(5000)
  assert.equal((sent[0][1].match(/ affinity=/g) || []).length, 1)
  assert.match(sent[0][1], /userName="同名" alias="阿甲" role="owner" authority="5"/)
  assert.match(sent[0][1], /<message id="2" userId="a" time="[^"]+">/)
  say('3', '64/友善')
  await tick(5000)
  assert.match(
    sent[1][1],
    /userName="同名" alias="阿甲" role="owner" authority="5" affinity="64\/友善"/,
  )
  say('4', undefined)
  say('5', undefined)
  await tick(5000)
  assert.match(sent[2][1], /<message id="5" userId="a" time="[^"]+">/)
})
