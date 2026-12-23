import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, GID } from '../helpers/chat-impression.js'
import { parseGlimpse, stripGlimpses } from '../../src/chat/reply/format/glimpse.ts'
import { recentGlimpses } from '../../packages/modules/memory/engine/chat-impression.ts'

const answer = '<message>好啊</message>'
const tag = '<glimpse kind="friend" text="和小河解开了灯谜"/>'
const uid = '30000001'

test('只解析模型正式回复后的单条见闻，不接收正文、复述、敏感信息和多条标签', () => {
  assert.deepEqual(parseGlimpse(answer + tag), { kind: 'friend', text: '和小河解开了灯谜' })
  for (const raw of [tag, answer, '<message>' + tag + '</message>', answer + tag + tag,
    answer + '转述' + tag, answer + tag.replace('灯谜', '密码 abc123'), answer + tag.replace('灯谜', 'a'.repeat(81))])
    assert.equal(parseGlimpse(raw), undefined)
  assert.equal(stripGlimpses(answer + tag + '<end-dialogue/>'), answer + '<end-dialogue/>')
})

test('短期见闻去重、按类型限频、到期、清空，整个过程不另调模型', t => {
  const s = setup(t)
  const mem = s.make()
  const record = (xml = tag) => mem.recordGlimpse(GID, answer + xml, [uid])
  assert.equal(record(''), false)
  assert.equal(record(), true)
  assert.equal(record(), false)
  assert.equal(record(tag.replace('小河', '小白')), false)
  assert.equal(record('<glimpse kind="topic" text="新版本推迟发布"/>'), true)
  const chat = mem.chats().find(c => c.chatId === GID)
  assert.equal(chat.glimpses.length, 2)
  assert.equal(chat.glimpses[0].speakers, undefined)
  assert.equal(recentGlimpses(chat, chat.updatedAt + 86400_000).length, 0)
  mem.saveChat(GID, { clearAll: true })
  assert.deepEqual(mem.chats().find(c => c.chatId === GID).glimpses, [])
  mem.saveChat(GID, { autoUpdate: false })
  assert.equal(record(), false)
  assert.deepEqual(s.requests, [])
})

test('停记后清理本人参与的短期见闻，阻止继续写入', async t => {
  const mem = setup(t).make()
  assert.equal(mem.recordGlimpse(GID, answer + tag, [uid]), true)
  await mem.setNoMemory(uid, true)
  assert.deepEqual(mem.chats().find(c => c.chatId === GID).glimpses, [])
  assert.equal(mem.recordGlimpse(GID, answer + tag, [uid]), false)
})

test('代码块保留见闻标签，未结束的示例不落库', () => {
  const sample = '~~~xml\n' + answer + tag
  assert.equal(parseGlimpse(sample), undefined)
  const code = sample + '\n~~~\n'
  assert.equal(stripGlimpses(code + answer + tag), code + answer)
})

test('普通遗忘清理相关群见闻，拦截在途写回，不阻塞其他人', async t => {
  const mem = setup(t).make()
  const chat = { kind: 'private', userId: uid, chatId: 'private:' + uid + '#qq/adapter-onebot' }
  const before = Date.now() - 1
  assert.equal(mem.recordGlimpse(GID, answer + tag, [uid]), true)
  const topic = '<glimpse kind="topic" text="发布计划推迟"/>'
  assert.equal(mem.recordGlimpse(GID, answer + topic, [uid]), true)
  const result = await mem.handleCommand(chat, '忘掉解开了灯谜')
  assert.equal(result.forgotten, 1)
  assert.deepEqual(mem.chats().find(c => c.chatId === GID).glimpses.map(g => g.kind), ['topic'])
  assert.equal(mem.recordGlimpse(GID, answer + tag, [uid], before), false)
  assert.equal(mem.recordGlimpse(GID, answer + tag, ['30000002'], before), true)
})
