import { bindProfile } from '../../../../src/core/service/profile-scope.ts'
import { acceptInput } from './principals.ts'
import { taskStep } from '../subagent/round.ts'
import { inputRejected } from '../session/rejection.ts'
import { transientProviderError } from './provider-retry.ts'
import { acceptSupplement } from './options.ts'
import { stripImageNotes } from '../media/image-notes.ts'
import { recordSessionUsage } from '../../../../src/core/llm/usage/usage.ts'
import { withChatSettings } from '../context/settings.ts'
import { isSharedRoom } from '../../../../src/core/bot/room.ts'
import { sessionKey, assistantReplyText, SOURCE_KIND } from '../context/context.ts'
import { personaScope } from '../../../../src/persona/personas.ts'
import {
  reasoningOf,
  everyStepMode as everyStepOn,
  adoptInterim,
  mergeStepText,
  similarText,
  takeInterim,
} from './steps.ts'
import {
  markerApplies,
  extractMarkedReply,
} from '../../../../src/chat/reply/context/reply-marker.ts'
import { randomUUID } from 'node:crypto'
import { redact } from '../../../../src/core/support/log/redact.ts'
import { isSilence } from '../../../../src/chat/reply/format/sanitize.ts'

// 宿主把上下文和审批结果也作为 user/message 发送，它们不代表新的发言人。
const hostNotices = new Set([
  'agent-instructions', 'chess-context', 'compact-basic', 'compact-checkpoint',
  'model-selection', 'plan-mode', 'ptc-mode', 'repeat-tool-reminder', 'runtime-context',
  'skill-catalog', 'time-context', 'tmux-context', 'user-approval',
])
const backgroundSources = new Set(['timer', 'job', 'cron', 'automation', 'schedule', 'scheduled-task'])

function replySenders(state) {
  return [...new Set([...(state.senders || []), ...(state.authoritySenders || [])])]
}

function replyAuthor(state): string | undefined {
  return (
    state.directRequester?.uid ||
    (state.senders?.size === 1 ? state.senders.values().next().value : undefined)
  )
}

function replySnapshot(token, state) {
  if (!token) return token
  const version = token.version
  return {
    ...token,
    answeredIds: (state.answeredIds ??= new Set<string>()),
    get superseded() {
      return (
        token.superseded ||
        token.blocked ||
        token.version !== version ||
        Boolean(!token.sent && token.expires && Date.now() >= token.expires)
      )
    },
    set sending(value) {
      token.sending = value
    },
    get sending() {
      return token.sending
    },
    get sent() {
      return token.sent
    },
    set sent(value) {
      token.sent = value
    },
  }
}

export function createTurnEvents({
  notifyFailure,
  recoverInput,
  refreshQueuedTools,
  closeGroupGate,
  isDisposed,
  sessionToChat,
  store,
  findSession,
  turnState,
  getConfig,
  log,
  chainSend,
  deliver,
  slowNoticeSent,
  clearSlowNotices,
  turnGuard,
  stopTyping,
  mounted,
  release,
  conversationArchive,
  sendChain,
  hooks,
}: any) {
  const { pnow, sessionPersona } = store
  const { clearRunning, markRunning } = turnGuard

  function textOf(message) {
    if (!message || !Array.isArray(message.content)) return ''
    return message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
  }

  function onSessionEvent(session, event) {
    if (isDisposed()) return
    const key = sessionKey(session && session.id)

    const found = sessionToChat.has(key) ? null : findSession(key)
    const chatId = sessionToChat.get(key) || found?.chatId
    if (!chatId || !event) return
    recordSessionUsage(key, chatId, event)
    const run = turnState.get(key)?.runProfile ?? bindProfile(getConfig(), chatId)
    return run(() => personaScope.run(sessionPersona.get(key) || pnow(), () =>
      withChatSettings(chatId, () => onPersonaSessionEvent(key, chatId, event)),
    ))
  }

  function onPersonaSessionEvent(key, chatId, event) {
    const st = turnState.get(key) || { lastTurn: -1, text: '', senders: new Set() }
    turnState.set(key, st)
    function recordReceipt(id: string) {
      const namespace = st.archiveNamespace
      const persona = st.archivePersona
      const contextAt = st.archiveContextAt
      const enabled =
        namespace &&
        !st.suppressDelivery &&
        !chatId.startsWith('system:') &&
        getConfig().conversationContext?.enabled === true
      const speakerId = enabled ? st.archiveSelf || '' : ''
      return async (receipt) => {
        if (enabled && receipt?.sent && getConfig().conversationContext?.enabled === true) {
          try {
            await conversationArchive(namespace).append(chatId, {
              role: 'assistant',
              personaId: persona?.id,
              personaName: persona?.name,
              text: receipt.sent,
              id: key + ':' + id,
              contextAt,
              speakerId,
            })
          } catch (error) {
            log.warn('对话记忆保存失败：', error.message)
          }
        }
        return receipt
      }
    }
    if (event.type === 'user/message') {
      const message = event.data?.message ?? event.data
      const source = event.data?.source ?? message?.source

      if (source?.kind === SOURCE_KIND) {
        if (!acceptInput(st, message.id)) {
          // A repair, restored history or an unrecognized host message confers no rights.
          if (!st.accepted) st.accepted = new Set()
          return
        }
        const token = st.turnToken
        if (token?.steerId && message.id === token.steerId) {
          token.steerId = undefined
          acceptSupplement(token, token.steerVersion)
          st.text = st.mergedText = st.interimText = st.rawReplyText = st.toolText = ''
          st.thinking = st.toolPreface = null
          st.missingReplyMarker = false
          st.unframedText = ''
          log.debug?.(chatId + '：模型已接收补充，丢弃上一版草稿')
        }
        refreshQueuedTools?.(key)
        return
      }
      const kind = source?.kind
      if (hostNotices.has(kind)) return
      const background = backgroundSources.has(kind)
      // 平台请求已提交但尚未回显。保留预挂的工具，执行权限仍由 acceptInput 确认。
      if (kind && kind !== 'user' && !background && !source.principal && st.stagedInputs?.size &&
          !st.accepted?.size && !st.directOwner) return

      if (!st.accepted?.size) st.taskSourceId = undefined
      const operator = kind === 'user' && !source.principal
      if (operator) {
        st.directOwner = true
        st.toolRound = Symbol()
        refreshQueuedTools?.(key)
        if (!st.senders.size) st.speakers = []
      }
      if (!operator && !st.system && (background || !st.accepted?.size)) {
        st.accepted = new Set()
        st.taskSourceId = undefined
        st.speakers = []
        st.directOwner = false
        st.senders = new Set()
        st.authoritySenders = undefined
        st.directRequester = null
        st.messageId = ''
        st.toolRound = undefined
        refreshQueuedTools?.(key)
      }
      const direct = textOf(message)
      if (direct) {
        if (st.lastText) st.prevText = st.lastText
        st.lastText = direct.slice(-600)
      }
      return
    }
    if (event.type === 'assistant/message') {
      const d = event.data || {}
      if (d.interrupted || st.turnToken?.superseded || st.turnToken?.blocked) return

      const hasToolCall = Boolean(
        d.message?.content?.some((b) => b && (b.type === 'tool-call' || b.type === 'tool_use')),
      )
      const internal = st.system || st.suppressDelivery || chatId.startsWith('system:')
      const requireMarker = !internal && markerApplies(getConfig(), chatId)
      const fullBody = textOf(d.message)
      st.thinking =
        !internal && !hasToolCall && !fullBody && reasoningOf(d.message) ? { turn: d.turn } : null
      if (st.imageReview && !internal && !hasToolCall) st.imageNoteRaw = fullBody
      const body = internal ? fullBody : stripImageNotes(fullBody)
      const raw = internal
        ? hasToolCall
          ? ''
          : body
        : stripImageNotes(assistantReplyText(d.message, requireMarker))
      if (!internal && !hasToolCall && body) st.rawReplyText = body
      // The model said something outside every <message> frame. Keep it only as a hint that the
      // turn had a visible reply which could not be delivered, so turn/end can ask for a rewrite.
      if (!internal)
        st.unframedText = hasToolCall
          ? ''
          : !raw && body.trim() !== '/' && !isSilence(body)
            ? body.trim()
            : ''
      if (requireMarker && body && !hasToolCall)
        st.missingReplyMarker = body.trim() !== '/' && !extractMarkedReply(body).found
      st.toolText = !internal && hasToolCall ? raw : ''

      if (hasToolCall) {
        st.sawToolCall = true
        if (st.taskRound?.closed) {
          st.toolText = ''
          taskStep(st, mounted?.get(key)?.agent, log)
          return
        }
        if (st.turnToken) st.turnToken.usedTool = true
      }

      const framedToolReply = hasToolCall && raw.startsWith('<message>')
      if (framedToolReply && !internal) {
        const calls = d.message.content.filter(
          (block) => block.type === 'tool-call' || block.type === 'tool_use',
        )
        const stepKey = JSON.stringify([d.turn, d.step, calls.map((call) => call.id), raw])
        if (st.toolPreface?.key === stepKey) return
        const text = mergeStepText(st.lastTurn === d.turn ? st.text : '', raw)
        const options = {
          sourceUserId: replyAuthor(st),
          sourceUserIds: replySenders(st),
          own: true,
          modelReply: true,
          interim: true,
          onDelivered: st.onDelivered,
          incomingReply: Boolean(st.turnToken),
          replyToken: replySnapshot(st.turnToken, st),
          quoteIds: st.quoteIds,
        }
        const delivery = chainSend(
          chatId,
          () => deliver(chatId, text, options),
          '工具前回复发送出错：',
        ).then(recordReceipt('preface:' + d.turn + ':' + d.step))
        st.toolPreface = {
          key: stepKey,
          turn: d.turn,
          delivery,
          text: mergeStepText(st.toolPreface?.turn === d.turn ? st.toolPreface.text : '', text),
        }
        st.lastTurn = d.turn
        st.text = st.mergedText = st.interimText = st.toolText = ''
        return
      }

      st.lastTurn = d.turn

      if (everyStepOn(getConfig().chat?.everyStep, st)) {
        st.text = raw || st.text
        st.mergedText = ''
      } else {
        const adopted = adoptInterim(st, { turn: d.turn, step: d.step })
        if (adopted) st.mergedText = mergeStepText(st.mergedText, adopted)
        if (raw) st.mergedText = mergeStepText(st.mergedText, raw)
        st.text = st.mergedText || st.text
      }

      if (raw && !internal && everyStepOn(getConfig().chat?.everyStep, st)) {
        const dupThreshold = Number(getConfig().chat?.dupSimilarity ?? 0.45)
        const prevSameTurn = st.interimTurn === d.turn ? String(st.interimText || '') : ''
        const repeated = Boolean(prevSameTurn) && similarText(prevSameTurn, raw) >= dupThreshold
        const prev = takeInterim(st, { turn: d.turn, step: d.step, text: raw })
        if (repeated && prev) {
          log.debug(`${chatId}：这一段和上一段重复（相似度 ≥ ${dupThreshold}），不再单发`)
        }
        if (prev && !repeated) {
          log.debug(`${chatId}：分条发出上一段（${prev.length} 字）`)
          const onDelivered = st.onDelivered
          const sourceUserId = replyAuthor(st)
          const sourceUserIds = replySenders(st)
          const replyToken = replySnapshot(st.turnToken, st)
          const incomingReply = Boolean(replyToken)
          const { quoteIds } = st
          chainSend(
            chatId,
            () =>
              deliver(chatId, prev, {
                own: true,
                modelReply: true,
                interim: true,
                onDelivered,
                replyToken,
                incomingReply,
                sourceUserId,
                sourceUserIds,
                quoteIds,
              }),
            '分条发送出错：',
          ).then(recordReceipt('step:' + d.turn + ':' + d.step))
        }
      }
      return
    }
    if (event.type === 'turn/end') {
      const usedTools = st.sawToolCall || st.turnToken?.usedTool
      st.sawToolCall = false
      st.turnNotes = []
      hooks?.clearTurnReminders?.(chatId)
      slowNoticeSent.delete(key)
      clearSlowNotices(key)
      const turnToken = st.turnToken
      const finish = () => release(chatId, turnToken ?? key)
      // Capture before pending turns overwrite the archive fields and delivery is queued.
      const impression = {
        contextAt: st.archiveContextAt,
        selfId: st.archiveSelf,
        persona: st.archivePersona?.id || sessionPersona.get(key) || pnow(),
      }
      if (turnToken?.blocked || turnToken?.superseded) {
        st.text = st.rawReplyText = ''
        st.thinking = null
        st.missingReplyMarker = false
        st.unframedText = ''
      }
      clearRunning(chatId, key)
      stopTyping(key)
      const d = event.data || {}
      const stopped = st.taskRound?.stopped && turnToken && !turnToken.superseded && !turnToken?.blocked &&
        !turnToken?.toolsBlocked && !turnToken?.review && !st.system && !st.suppressDelivery && !st.directOwner
        ? st.taskRound.reply : ''
      st.taskRound = undefined
      const completed = !!stopped || (d.reason && d.reason.kind === 'completed')
      if (
        completed &&
        !turnToken?.superseded &&
        st.lastTurn === d.turn &&
        st.imageReview &&
        st.imageNoteRaw
      ) {
        try {
          st.imageReview(st.imageNoteRaw)
        } catch (error) {
          log.debug?.('图片描述缓存写入失败', error.message)
        }
      }
      st.imageNoteRaw = ''
      let text = !turnToken?.superseded && st.lastTurn === d.turn ? st.text : ''
      if (stopped) {
        text = '<message>' + stopped + '</message>'
        st.rawReplyText = ''
        st.missingReplyMarker = false
      }
      st.mergedText = ''
      const preface = st.toolPreface?.turn === d.turn ? st.toolPreface : null
      st.toolPreface = null
      const emptyReply =
        st.thinking &&
        st.thinking.turn === d.turn &&
        !usedTools &&
        !preface &&
        !turnToken?.sent &&
        !turnToken?.blocked &&
        !st.system &&
        !st.suppressDelivery &&
        getConfig().chat?.retryEmptyReply !== false
      const marked = markerApplies(getConfig(), chatId)
      const unframed = Boolean(st.unframedText)
      if (
        !turnToken?.superseded &&
        !text &&
        completed &&
        (emptyReply || (st.missingReplyMarker && marked) || unframed)
      ) {
        st.thinking = null
        st.missingReplyMarker = false
        st.unframedText = ''
        if (!st.markerRetried) {
          st.markerRetried = true
          st.accepted = new Set()
          st.directOwner = false
          const rec = mounted.get(key)
          const agent = rec && rec.agent
          if (agent && typeof agent.followup === 'function') {
            log.info(
              unframed
                ? `${chatId}：模型回复没有用 <message> 包裹，要求重写一次`
                : `${chatId}：没有可发送的正文，要求重写一次`,
            )
            try {
              markRunning(chatId)
              const msg = {
                id: randomUUID(),
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: unframed
                      ? '（系统提醒，不是对方说的话）上一条回复的正文没有用 <message> 包裹，无法发送。不要重复执行操作或调用工具，不要展示思考；把你要说的话放进' +
                        (marked
                          ? '⟦REPLY⟧<message>正文</message>⟦/REPLY⟧'
                          : '<message>正文</message>') +
                        '重新输出。若无需回复只输出 /。'
                      : '（系统提醒，不是对方说的话）上一条没有可发送的正文。不要重复执行操作或调用工具，不要展示思考。若无需回复只输出 /，否则只输出' +
                        (marked
                          ? '⟦REPLY⟧<message>正文</message>⟦/REPLY⟧'
                          : '<message>正文</message>') +
                        '。',
                  },
                ],
                source: {
                  kind: SOURCE_KIND,
                  speaker: {
                    role: 'system',
                    chat: isSharedRoom(chatId) ? 'group' : 'private',
                  },
                },
              }

              agent.followup(msg).catch((error) => {
                st.markerRetried = false
                log.warn('重写请求失败：', error.message)
                finish()
              })
            } catch (error) {
              st.markerRetried = false
              log.warn('重写请求发不出去：', error.message)
              finish()
            }
          } else {
            st.markerRetried = false
            finish()
          }
          return
        } else {
          log.info(`${chatId}：重写后仍然没有正文，这轮不发`)
          text = ''
        }
      }
      st.thinking = null
      st.toolText = ''

      const recordFinal = recordReceipt('turn:' + d.turn)
      if (st.pendingArchiveNamespace) {
        st.archiveSelf = st.pendingArchiveSelf
        st.pendingArchiveSelf = undefined
        st.archiveNamespace = st.pendingArchiveNamespace
        st.archivePersona = st.pendingArchivePersona
        st.pendingArchivePersona = undefined
        st.pendingArchiveNamespace = ''
        st.archiveContextAt = st.pendingArchiveContextAt
        st.pendingArchiveContextAt = 0
      }
      const sys = st.system
      const wantVoice = Boolean(st.wantVoice)
      const quoteIds = st.quoteIds || []
      st.imageReview = st.pendingImageReview
      st.pendingImageReview = undefined
      st.quoteIds = st.pendingQuoteIds || []
      st.pendingQuoteIds = []
      st.messageId = st.pendingMessageId || ''
      st.pendingMessageId = ''
      st.taskSourceId = st.pendingTaskSourceId
      st.pendingTaskSourceId = undefined
      const sourceUserId = replyAuthor(st)
      const sourceUserIds = replySenders(st)
      const onDelivered = st.onDelivered
      st.onDelivered = st.pendingOnDelivered || null
      st.pendingOnDelivered = null
      const suppressDelivery = Boolean(st.suppressDelivery)
      st.suppressDelivery = st.pendingSuppressDelivery || false
      st.pendingSuppressDelivery = false
      const onTurnEnd = st.onTurnEnd
      st.onTurnEnd = st.pendingOnTurnEnd || null
      st.pendingOnTurnEnd = null
      st.text = ''
      st.markerRetried = false
      st.missingReplyMarker = false
      st.unframedText = ''

      st.accepted = undefined
      st.senders = st.pendingSenders || new Set()
      st.pendingSenders = new Set()
      st.authoritySenders = st.pendingAuthoritySenders
      st.pendingAuthoritySenders = undefined
      st.directRequester = st.pendingDirectRequester || null
      st.pendingDirectRequester = null
      st.directOwner = false
      st.system = null
      const batch = st.inputBatch
      st.inputBatch = st.pendingInputBatch
      st.pendingInputBatch = undefined
      st.turnToken = st.pendingTurnToken || null
      st.toolRound = st.senders.size ? Symbol() : undefined
      st.pendingTurnToken = null
      st.wantVoice = false

      if (st.senders.size) refreshQueuedTools?.(key)
      else if (!sys) closeGroupGate?.(key)
      if (sys) {
        if (completed) sys.resolve(text)
        else sys.reject(new Error('这一轮没正常结束：' + (d.reason?.kind || '?')))
        return
      }
      if (completed && batch) store.accepted?.(chatId, key)
      if (
        !completed &&
        !st.errorRetried &&
        !turnToken?.interrupted &&
        !turnToken?.blocked &&
        !turnToken?.superseded &&
        !turnToken?.sent &&
        !usedTools &&
        !sys &&
        !suppressDelivery &&
        !preface &&
        transientProviderError(d.reason)
      ) {
        const rec = mounted.get(key)
        const agent = rec && rec.agent
        if (agent && typeof agent.followup === 'function') {
          st.errorRetried = true
          st.accepted = new Set()
          st.directOwner = false
          st.thinking = null
          st.toolText = ''
          st.missingReplyMarker = false
          st.unframedText = ''
          log.info(`${chatId}：模型服务暂时不可用，自动重试一次`)
          try {
            markRunning(chatId)
            const msg = {
              id: randomUUID(),
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: '（系统提醒，不是对方说的话）上一轮模型请求因服务暂时不可用没有完成。请直接继续回复上一条消息；已经完成的操作不要重复执行。',
                },
              ],
              source: {
                kind: SOURCE_KIND,
                speaker: {
                  role: 'system',
                  chat: isSharedRoom(chatId) ? 'group' : 'private',
                },
              },
            }
            agent.followup(msg).catch((error) => {
              st.errorRetried = false
              log.warn('重试请求失败：', error.message)
              release(chatId)
            })
          } catch (error) {
            st.errorRetried = false
            log.warn('重试请求发不出去：', error.message)
            release(chatId)
          }
          return
        }
      }
      if (!completed && !turnToken?.interrupted) void notifyFailure?.(chatId, d.reason)
      if (!completed && batch && recoverInput && inputRejected(d.reason)) {
        try {
          recoverInput(chatId, key, batch)
          onTurnEnd?.({ ok: false, error: '本轮输入被模型服务拒绝' })
        } finally {
          finish()
        }
        return
      }
      if (!completed) {
        st.errorRetried = false
        const detail = String(d.reason?.error?.message || d.reason?.failure?.message || '')
          .replace(/\s+/g, ' ')
          .slice(0, 180)
        if (turnToken?.interrupted) {
          log.debug?.(`${chatId}：上一轮思考已被新消息打断`)
        } else {
          log.warn(
            `${chatId} 这一轮没正常结束（${d.reason?.kind || '?'}${detail ? '：' + redact(detail) : ''}），不发`,
          )
        }
        try {
          onTurnEnd?.({ ok: false, error: detail || String(d.reason?.kind || '这一轮没正常结束') })
        } catch (error) {
          log.debug('本轮失败回执出错：', error.message)
        }
        finish()
        return
      }
      st.errorRetried = false
      if (chatId.startsWith('system:')) return
      if (!text && preface) {
        return preface.delivery
          .then((result) => {
            onTurnEnd?.({
              ok: Boolean(result?.sent && !result.failed),
              silent: !result?.sent,
              result,
              error: result?.errors?.[0] || '',
            })
          })
          .catch((error) => log.warn('工具前回复回执出错：', error.message))
          .finally(finish)
      }
      if (!text) {
        try {
          onTurnEnd?.({ ok: true, silent: true, text: '' })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return finish()
      }

      if (suppressDelivery) {
        try {
          onTurnEnd?.({ ok: true, silent: false, text, result: null, suppressed: true })
        } catch (error) {
          log.debug('本轮结束回执出错：', error.message)
        }
        return finish()
      }

      const rawReply = st.rawReplyText || text
      st.rawReplyText = ''
      const replyToken = replySnapshot(turnToken, st)
      const sendLast = () =>
        deliver(chatId, text, {
          rawReply,
          impressionSource: !sys && sourceUserIds.length ? {
            ...impression, speakers: sourceUserIds,
          } : undefined,
          wantVoice,
          quoteIds,
          sourceUserId,
          sourceUserIds,
          userText: st.lastText || '',
          own: true,
          modelReply: true,
          onDelivered,
          incomingReply: Boolean(turnToken),
          replyToken,
        })
          .then(recordFinal)
          .then((result) => {
            try {
              onTurnEnd?.({
                ok: Boolean(result?.silent || (result && !result.failed && result.sent)),
                silent: Boolean(result?.silent),
                error: result?.errors?.[0] || '',
                result,
              })
            } catch (error) {
              log.debug('本轮投递回执出错：', error.message)
            }
          })
          .catch((error) => {
            log.warn('发送出错：', error.message)
            try {
              onTurnEnd?.({ ok: false, error: error.message })
            } catch (e) {
              log.debug('本轮失败回执出错：', e.message)
            }
          })
          .finally(finish)
      const pending = sendChain.get(chatId)
      if (pending) {
        const chained = pending.then(sendLast, sendLast)
        sendChain.set(chatId, chained)
        const done = () => {
          if (sendChain.get(chatId) === chained) sendChain.delete(chatId)
        }
        chained.then(done, done)
      } else {
        sendLast()
      }
    }
  }

  return { onSessionEvent }
}
