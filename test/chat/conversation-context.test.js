import { testDatabase } from '../helpers/database.js'
import { openEvidenceStore } from '../../src/core/store/evidence.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createConversationArchive,
  queriesFor,
  retrieve,
  packEvidence,
  recentWithin,
} from '../../packages/modules/chat/recall.ts'

test('省略说法可以借助多轮用户线索，明确转题不会带入旧主题', () => {
  const recent = [
    { role: 'user', text: 'Coffee温控怎么调' },
    { role: 'assistant', text: '试试低一点的水温' },
    { role: 'user', text: '嗯' },
  ]
  assert.ok(queriesFor('那后来呢', recent).some((q) => q.includes('Coffee')))
  assert.deepEqual(queriesFor('换个话题，聊盆栽', recent), ['换个话题，聊盆栽'])
})

test('相关性检索不会给完全无关的问题制造记忆兜底', () => {
  const docs = [
    { id: 'a', text: 'Coffee温控需要稳定' },
    { id: 'b', text: '盆栽每周浇水' },
  ]
  assert.equal(retrieve(['Coffee'], docs)[0].id, 'a')
  assert.deepEqual(retrieve(['火星婚礼'], docs), [])
})

test('预算保留完整证据记录，不截断JSON，并尝试后面的较小记录', () => {
  const result = packEvidence([{ text: 'x'.repeat(100) }, { text: 'Coffee' }], JSON.stringify, 30)
  assert.equal(JSON.parse(result.text).text, 'Coffee')
  assert.ok(result.characters <= 30)
  assert.deepEqual(
    recentWithin(
      [
        { role: 'user', text: 'a'.repeat(20) },
        { role: 'assistant', text: 'b'.repeat(20) },
      ],
      30,
    ),
    [],
  )
})

test('长会话中间的事实在重启后可检索，原话角色和证据ID保持不变', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-archive-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  let archive = createConversationArchive({ store, directory, namespace: 'paperboat' })
  const chat = 'private:fixture'
  for (let i = 0; i < 100; i++) {
    await archive.append(chat, {
      role: 'user',
      id: 'u' + i,
      at: 1700000000000 + i * 1000,
      text: i === 40 ? 'Coffee温控约定用八十八度' : '今天讨论盆栽第' + i + '次',
    })
    await archive.append(chat, {
      role: 'assistant',
      id: 'a' + i,
      at: 1700000000500 + i * 1000,
      text: '知道了',
    })
  }
  archive = createConversationArchive({ store, directory, namespace: 'paperboat' })
  const found = await archive.recall(chat, 'Coffee温控的约定')
  assert.match(found.text, /八十八度/)
  assert.ok(found.selected.some((e) => e.context.some((m) => m.id === 'u40' && m.role === 'user')))
  assert.ok(found.characters <= 4000)
})

test('不同聊天、群聊和不同账号互相不能召回；重复结束事件不重复入库', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-isolation-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  const a = createConversationArchive({ store, directory, namespace: 'a' })
  await a.append('private:owner', { id: 'one', role: 'user', text: 'Coffee秘密偏好' })
  assert.equal(
    await a.append('private:owner', { id: 'one', role: 'user', text: '重复事件' }),
    false,
  )
  assert.equal((await a.recent('private:owner')).length, 1)
  for (const chat of ['private:other', 'group:owner'])
    assert.equal((await a.recall(chat, 'Coffee', { recentMessages: [] })).text, '')
  const b = createConversationArchive({ store, directory, namespace: 'b' })
  assert.equal((await b.recall('private:owner', 'Coffee', { recentMessages: [] })).text, '')
})

test('旧人格档案按时间接续，去重并排除其他登录账号，重启不重复导入', async (t) => {
  const db = await testDatabase(t)
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-history-'))
  const legacy = await openEvidenceStore(db, directory)
  const room = 'private:friend#qq/work'
  for (const [scope, id, at, speakerId] of [
    ['fish', 'a', 1, 'bot'],
    ['star', 'b', 2, 'bot'],
    ['fish', 'c', 3, 'bot'],
    ['star', 'a', 4, 'bot'],
    ['deleted', 'd', 5, 'previous-bot'],
  ]) {
    await legacy.append(scope, room, {
      role: 'assistant',
      id,
      at,
      contextAt: at,
      speakerId,
      text: id,
    })
  }
  const read = async (login) => {
    const evidence = await openEvidenceStore(db, directory, () => ['fish', 'star'])
    const archive = createConversationArchive({
      store: async () => evidence,
      directory,
      namespace: 'account:' + login,
    })
    return (await archive.recent(room)).map((m) => [m.id, m.personaId])
  }
  const merged = [
    ['a', 'fish'],
    ['b', 'star'],
    ['c', 'fish'],
  ]
  assert.deepEqual(await read('bot'), merged)
  assert.deepEqual(await read('bot'), merged)
  assert.deepEqual(await read('previous-bot'), [['d', 'deleted']])
  assert.equal(await legacy.length('fish', room), 2)
})

test('旧流水和新流水统一按机器人读取、按账号清理，不影响另一台机器人', async (t) => {
  const { messageLogOf, accountJournal } = await import('../../src/core/store/messages.ts')
  const { createChatLog } = await import('../../packages/modules/chat/store/chatlog.ts')
  const db = await testDatabase(t)
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-journal-'))
  const day = '2026-01-01'
  const primary = await messageLogOf(db, '', directory)
  const legacy = await messageLogOf(db, 'deleted', join(directory, 'deleted'))
  const room = 'private:friend#qq/work'
  await primary.append(day, { t: 2, chatId: room, text: '新消息' })
  await legacy.append(day, { t: 1, chatId: room, text: '旧消息' })
  await legacy.append(day, { t: 3, chatId: 'private:friend#qq/other', text: '另一个账号' })
  const log = createChatLog({
    openLog: async () => accountJournal(db),
    snapshot: () => accountJournal(db),
    chatMemoryCutoff: () => 0,
  })
  const account = { platform: 'qq', botId: 'work' }
  assert.deepEqual(
    log.chatLogOf(day, account).map((m) => m.text),
    ['旧消息', '新消息'],
  )
  await log.deleteChatLog(day, account)
  assert.deepEqual(log.chatLogDays(account), [])
  assert.deepEqual(
    (await log.readChatLog(day)).map((m) => m.text),
    ['另一个账号'],
  )
})

test('机器人生成的经历保持assistant来源，不会转换成用户事实', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-attribution-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  const archive = createConversationArchive({ store, directory })
  await archive.append('private:owner', { role: 'assistant', text: '我去过Coffee星球' })
  const found = await archive.recall('private:owner', 'Coffee星球', { recentMessages: [] })
  assert.equal(found.selected[0].context[0].role, 'assistant')
  assert.equal(found.selected[0].source, 'new_conversation')
})

test('大段粘贴不会让旁边的小事实一起超过检索预算，原始长消息仍完整保存', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-paste-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  const archive = createConversationArchive({ store, directory })
  const chat = 'private:owner',
    pasted = '无关资料'.repeat(4000)
  await archive.append(chat, { id: 'paste', role: 'user', text: pasted })
  await archive.append(chat, { id: 'fact', role: 'user', text: 'Coffee温控约定用八十八度' })
  await archive.append(chat, { id: 'reply', role: 'assistant', text: '行' })
  for (let i = 0; i < 40; i++)
    await archive.append(chat, {
      id: 'filler-' + i,
      role: 'user',
      text: '讨论盆栽浇水第' + i + '次',
    })
  const recalled = await archive.recall(chat, 'Coffee温控约定', { maxCharacters: 900 })
  assert.match(recalled.text, /八十八度/)
  assert.ok(recalled.characters <= 900)
  assert.ok(
    recalled.selected.some((e) => e.context.some((m) => m.id === 'fact' && m.role === 'user')),
  )
  assert.equal((await archive.recent(chat, 100)).find((m) => m.id === 'paste').text, pasted)
})

test('追加消息后切块做增量：结果与全新重建一致，且不重扫旧消息', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-archive-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  const chat = 'group:fixture'
  const archive = createConversationArchive({ store, directory, namespace: 'paperboat' })
  for (let i = 0; i < 60; i++) {
    await archive.append(chat, {
      role: i % 3 ? 'user' : 'assistant',
      id: 'm' + i,
      at: 1700000000000 + i * 2000,
      text: '第' + i + '条 ' + 'x'.repeat(40),
    })
  }
  const first = (await archive.episodes(chat, { maxCharacters: 600 })).map((e) =>
    e.evidence_ids.join(','),
  )
  assert.ok(first.length > 1, '这一段够切成多块')

  for (let i = 60; i < 66; i++) {
    await archive.append(chat, {
      role: 'user',
      id: 'm' + i,
      at: 1700000000000 + i * 2000,
      text: '第' + i + '条 ' + 'x'.repeat(40),
    })
  }
  const again = (await archive.episodes(chat, { maxCharacters: 600 })).map((e) =>
    e.evidence_ids.join(','),
  )

  const fresh = createConversationArchive({ store, directory, namespace: 'paperboat' })
  const rebuilt = (await fresh.episodes(chat, { maxCharacters: 600 })).map((e) =>
    e.evidence_ids.join(','),
  )
  assert.deepEqual(again, rebuilt)
  assert.deepEqual(
    again.slice(0, first.length - 1),
    first.slice(0, first.length - 1),
    '已封闭的旧块不动',
  )
})

test('忘了某人之后切块缓存要整份重建', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-archive-'))
  const evidence = await openEvidenceStore(await testDatabase(t), directory)
  const store = () => Promise.resolve(evidence)
  const chat = 'group:forget'
  const rules = []
  const archive = createConversationArchive({
    store,
    directory,
    namespace: 'paperboat',
    visible: (id, m) => !rules.some((r) => r.qq === m.speakerId),
    visibleKey: () => rules.length,
  })
  await archive.append(chat, {
    role: 'user',
    id: 'a1',
    speakerId: '111',
    at: 1700000000000,
    text: '小明说周末去吃火锅',
  })
  await archive.append(chat, {
    role: 'user',
    id: 'a2',
    speakerId: '222',
    at: 1700000001000,
    text: '阿花说想去爬山',
  })

  for (let i = 0; i < 40; i++)
    await archive.append(chat, {
      role: 'user',
      id: 'p' + i,
      speakerId: '333',
      at: 1700000010000 + i * 1000,
      text: '闲聊第' + i + '句',
    })
  assert.equal((await archive.recall(chat, '火锅')).text.includes('火锅'), true)
  rules.push({ qq: '111' })
  assert.equal(
    (await archive.recall(chat, '火锅')).text.includes('火锅'),
    false,
    '忘了的人的原话不该再被召回',
  )
  assert.equal((await archive.recall(chat, '爬山')).text.includes('爬山'), true, '别人的话还在')
})

test('摘要归档只接续可核实的同登录同人格历史，切换中回滚，已标记的旧库可修复', async t => {
  const db = await testDatabase(t)
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-migrate-'))
  const room = 'private:friend#qq/work'
  const scope = 'account:' + 'a'.repeat(64)
  const identity = { selfId: 'bot', personaId: 'fish' }
  let remaining = 0
  const store = await openEvidenceStore(db, dir, () => ['fish'], key =>
    key === scope && remaining-- > 0 ? identity : undefined)
  for (const [source, id, speakerId, personaId] of [
    ['fish', 'a', 'bot', 'fish'],
    ['account:bot', 'a', 'bot', 'fish'],
    ['account:bot', 'b', 'bot', 'fish'],
    ['account:bot', 'c', 'bot', 'star'],
    ['account:other', 'd', 'other', 'fish'],
    ['account:other', 'b', 'other', 'fish'],
    ['unknown', 'e', 'friend', 'fish'],
    ['mixed', 'f', 'bot', 'fish'],
    ['mixed', 'g', 'other', 'fish'],
  ]) await store.append(source, room, {
    id, text: id, speakerId, personaId, role: speakerId === 'friend' ? 'user' : 'assistant',
    at: id.charCodeAt(0), contextAt: 1,
  })
  await db.create('chat_imported_room', { scope, room })
  await store.migrate(scope, room)
  assert.equal(await store.length(scope, room), 0)
  remaining = 2
  await assert.rejects(store.migrate(scope, room), /迁移期间/)
  assert.equal(await store.length(scope, room), 0)
  remaining = Infinity
  await store.migrate(scope, room)
  await store.migrate(scope, room)
  assert.deepEqual((await store.range(scope, room, 0, 20)).map(row => row.id), ['a', 'b'])
})
