import * as React from 'react'
import { useState } from 'react'
import styles from './panel.css'
import {
  chatSettingsKey,
  roomSettings,
  roomSettingsDiff,
} from '../../../../src/chat/policy/room-settings.ts'
import { useConversations } from '../../../../client/core/ui/use-conversations.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Row, Seg, Select, useField } from '../../../../client/core/ui/ui.ts'

function Group({ draft, setDraft, st }) {
  const [section, setSection] = useState('all')
  const platforms = [
    ...new Set<string>([
      'sandbox',
      ...(st.connections || []).map((row) => row.platform).filter(Boolean),
    ]),
  ]
  const [platform, setPlatform] = useState('sandbox')
  const [channel, setChannel] = useState('')
  const [editing, setEditing] = useState('')
  const directory = useConversations(section === 'single' ? platform : '')
  const options = directory.rows.map(row => ({
    value: chatSettingsKey({ platform, type: row.kind, id: row.id }),
    label: row.name || row.id,
    desc: (row.kind === 'private' ? '私聊' : row.kind === 'channel' ? '频道' : '群聊') + ' · ' + row.id,
  }))
  const key = options.some(o => o.value === channel) ? channel : ''
  const profiles = draft.chatRooms || {}
  const label = (key) => {
    const option = options.find(o => o.value === key)
    return option ? platform + ' / ' + option.label + ' · ' + option.desc : JSON.parse(key).join(' / ')
  }
  const update = (next) =>
    setDraft({
      ...draft,
      chatRooms: { ...profiles, [editing]: roomSettingsDiff(draft, next) },
    })
  const remove = (key: string) => {
    const remaining = { ...profiles }
    delete remaining[key]
    setDraft({ ...draft, chatRooms: remaining })
    setEditing('')
  }
  if (editing) {
    const [, kind, id] = JSON.parse(editing)
    const group = draft.group
    const mode = group.disabledGroups?.includes(id) ? '不响应'
      : group.moduleOnlyGroups?.includes(id) ? '仅模块' : '允许 AI 聊天'
    return (
      <div className="ab-grid ab-chat-settings">
        <style>{styles}</style>
        <div className="ab-flex">
          <Btn small onClick={() => setEditing('')}>
            返回会话列表
          </Btn>
          <strong>{label(editing)}</strong>
          <div className="ab-spacer" />
          <Btn small disabled={!profiles[editing]} kind="danger" onClick={() => remove(editing)}>
            删除独立配置
          </Btn>
        </div>
        {kind !== 'private' && (
          <div className="ab-note">
            群响应模式：{mode}。{mode !== '允许 AI 聊天' && '本页的 AI 设置暂不生效。'}
            平台准入和群响应模式请在「会话限制」中调整。
            {Object.keys(group.overrides?.[id] || {}).length > 0 &&
              '此群另有旧版设置，删除独立配置后旧值仍生效，可在「会话限制 → 群聊」清除。'}
          </div>
        )}
        <ChatSettingsForm perRoom draft={roomSettings(draft, editing)} setDraft={update} />
      </div>
    )
  }
  return (
    <div className="ab-grid ab-chat-settings">
      <style>{styles}</style>
      <Seg
        value={section}
        onChange={setSection}
        options={[
          { value: 'all', label: '共用设置' },
          { value: 'single', label: '单个会话' },
        ]}
      />
      {section === 'all' ? (
        <ChatSettingsForm draft={draft} setDraft={setDraft} />
      ) : (
        <Card
          title="单独配置会话"
          desc="选择平台和群聊、频道或私聊。未改动的配置跟随共用设置。"
        >
          <form
            className="ab-binding-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!key) return
              if (!Object.hasOwn(profiles, key))
                setDraft({ ...draft, chatRooms: { ...profiles, [key]: {} } })
              setEditing(key)
              setChannel('')
            }}
          >
            <div className="ab-conversation-field">
              平台
              <Select ariaLabel="平台" value={platform}
                options={platforms.map(id => ({ value: id, label: id === 'sandbox' ? '沙盒' : id }))}
                onChange={id => { setPlatform(id); setChannel('') }} />
            </div>
            <div className="ab-conversation-field">
              会话
              <Select ariaLabel="选择会话" value={key} options={options} onChange={setChannel}
                width="100%" disabled={!options.length}
                placeholder={directory.loading ? '正在读取…' : options.length ? '选择群聊、频道或私聊' : '暂无可用会话'} />
            </div>
            <Btn small disabled={directory.loading} onClick={directory.refresh}>刷新</Btn>
            <button type="submit" className="ab-btn primary" disabled={!key}>
              {key && Object.hasOwn(profiles, key) ? '编辑会话' : '添加会话'}
            </button>
          </form>
          {directory.message && <small role="alert">{directory.message}</small>}
          {Object.keys(profiles).length > 0 && <p className="ab-muted ab-small">删除后请保存设置。该会话将恢复共用设置，聊天记录会保留。</p>}
          {Object.keys(profiles).map((key) => (
            <Row key={key} label={label(key)}>
              <Btn small kind="danger" onClick={() => remove(key)}>删除</Btn>
              <Btn small onClick={() => setEditing(key)}>
                配置
              </Btn>
            </Row>
          ))}
        </Card>
      )}
    </div>
  )
}

function ChatSettingsForm({ draft, setDraft, perRoom = false }) {
  const f = useField(draft, setDraft)

  const more = (title, items) =>
    items.length ? (
      <Card
        title={(title || '更多设置') + '（' + items.length + ' 项）'}
        collapsible
        className="ab-fold-sub"
      >
        {items}
      </Card>
    ) : null
  return (
    <div className="ab-grid">
      <Card
        title={perRoom ? '本会话的接话设置' : '群聊通用设置'}
        desc="允许 AI 聊天的群默认按这些规则接话；单个群另有设置的项目优先。"
      >
        <div className="ab-grp-row">
          <Row label="没人叫时主动插话" hint="没人叫它、也没在聊天时，偶尔加入话题。">
            {f.sw('group.proactiveEnabled', {
              on: draft.group.proactiveEnabled !== false,
              title: '没人叫时主动插话',
            })}
          </Row>
          <Row label="聊起来后继续回应" hint="根据参与者、引用和当前对话续接；等某人发图或回答时也会留意。">
            {f.sw('group.engagedEnabled', {
              on:
                typeof draft.group.engagedEnabled === 'boolean'
                  ? draft.group.engagedEnabled
                  : draft.group.interjectChance > 0,
              title: '聊起来后继续回应',
            })}
          </Row>
          <Row label="旁听查看概率" hint="群里出现新的公开话题时，按此概率交给主模型决定是否参与。">
            {f.percent('group.interjectChance')}
          </Row>
          <Row
            label="最多连续接话几次"
            hint="聊起来后，没有人再次叫它时，最多继续回应几次。0 表示不继续接话。"
          >
            {f.range('group.engagedMax', 0, 10, 1, (v) => v + ' 次')}
          </Row>
        </div>
        {draft.group.interjectChance === 0 ? (
          <div className="ab-note warn">
            概率为 0，不会主动插话；想继续接话，可以单独打开「聊起来后继续回应」。
          </div>
        ) : null}
      </Card>
      <Card
        title="哪些消息会触发 AI 回复"
        desc="只在允许聊天的会话生效。关闭戳一戳后，适配器仍可接收通知。"
      >
        <div className="ab-grp-row">
          {[
            ['private', '私聊消息'],
            ['mention', '群里 @ 机器人'],
            ['quote', '群里引用机器人'],
            [
              'name',
              '群里叫人格卡唤醒词',
              '使用当前会话绑定人格卡里配置的唤醒词；未配置唤醒词时不按名字触发。',
            ],
            ['poke', '戳一戳机器人'],
          ].map(([key, label, hint]) => (
            <Row key={key} label={label} hint={hint}>
              {f.sw('chat.triggers.' + key, {
                on: draft.chat?.triggers?.[key] ?? true,
                title: label,
              })}
            </Row>
          ))}
          <Row label="@ 了别人时忽略名字唤醒" hint="同时提到唤醒词并 @ 别人时，按普通群消息处理。">
            {f.sw('group.ignoreAtOthers')}
          </Row>
          <Row
            label="每小时必回上限"
            hint="一个群里一小时内因被 @、引用、叫名字而必回的次数最多这么多，超过就不回（主人说话不受限，也不计入）；小时一过自动恢复。0 = 不限"
          >
            {f.range('group.mustMaxPerHour', 0, 100, 5, (v) => (v === 0 ? '不限' : v + ' 次'))}
          </Row>
          <Row label="免打扰" hint="开启时段内，群里只有主人的消息能触发回复。">
            <div className="ab-quiet-period">
              <div className="ab-time-pair">
                <input
                  className="ab-input"
                  type="time"
                  aria-label="免打扰开始时间"
                  value={draft.group.guestQuietFrom || ''}
                  data-empty={!draft.group.guestQuietFrom || undefined}
                  onChange={(e) => setDraft(setPath(draft, 'group.guestQuietFrom', e.target.value))}
                />
                <span className="ab-muted ab-small">至</span>
                <input
                  className="ab-input"
                  type="time"
                  aria-label="免打扰结束时间"
                  value={draft.group.guestQuietTo || ''}
                  data-empty={!draft.group.guestQuietTo || undefined}
                  onChange={(e) => setDraft(setPath(draft, 'group.guestQuietTo', e.target.value))}
                />
              </div>
              <div className="ab-quiet-status">
                <span className="ab-muted ab-small">
                  {draft.group.guestQuietFrom && draft.group.guestQuietTo ? '已启用' : '未启用'}
                </span>
                <Btn
                  small
                  disabled={!draft.group.guestQuietFrom && !draft.group.guestQuietTo}
                  onClick={() =>
                    setDraft(
                      setPath(setPath(draft, 'group.guestQuietFrom', ''), 'group.guestQuietTo', ''),
                    )
                  }
                >
                  清空时段
                </Btn>
              </div>
            </div>
          </Row>
        </div>
      </Card>
      <Card
        title="一条消息怎么变成回复"
        desc="群聊优先参考发言人的连发节奏，样本不足时参考本群。以下私聊设置不影响群聊。"
      >
        <div className="ab-grp-row">
          <Row label="私聊回复前等待" hint="默认跟随语速，从基础停顿开始，按对方近期连发间隔逐渐调整。选择立即提交会跳过等待和完整度判断。">
            {f.select('chat.inputWait.mode', [
              { value: 'adaptive', label: '跟随语速' },
              { value: 'fixed', label: '固定等待' },
              { value: 'off', label: '立即提交' },
            ])}
          </Row>
          {draft.chat?.inputWait?.mode !== 'off' && <>
            <Row label="基础停顿" hint="默认 5 秒。跟随语速时在 1～15 秒内调整。">
              {f.range('chat.inputWait.quietSec', 1, 15, 0.5, (v) => v + ' 秒')}
            </Row>
            <Row label="话没说完时等待" hint="从最后一条消息算起，不与基础停顿叠加。低于基础停顿时按基础停顿计算。">
              {f.range('chat.inputWait.incompleteSec', 1, 30, 0.5, (v) => v + ' 秒')}
            </Row>
            <Row label="完整度阈值" hint="低于此分数时多等一会儿。引子、连续短句和缺少说明的转发也会多等。">
              {f.num('chat.inputWait.threshold', { min: 0, max: 1, step: 0.05 })}
            </Row>
          </>}
          <Row label="整轮合并最长等待" hint="群聊和私聊共用的上限。从本轮第一条消息开始计时，连续补充也不会超过这个上限。">
            {f.range('chat.maxInputWaitSec', 30, 90, 1, (v) => v + ' 秒')}
          </Row>
          <Row
            label="多步骤回复"
            hint="选择何时发送各生成步骤的正文。每个 <message> 仍是单独一条消息，<br/> 在消息内换行。显式标记的工具前回复会先发。"
          >
            {f.select('chat.everyStep', [
              { value: false, label: '结束时一起发' },
              { value: 'auto', label: '自动（工具步骤合并）' },
              { value: true, label: '按步骤发送' },
            ])}
          </Row>
          <Row
            label="相邻步骤去重阈值"
            hint="按步骤发送时比较前后两步正文的字面相似度。达到阈值就保留后一步。默认 0.45，越高越少合并，设为 1 仅去掉完全重复的内容。"
          >
            {f.num('chat.dupSimilarity', { min: 0, max: 1, step: 0.05 })}
          </Row>
        </div>
      </Card>
      {more('接话节奏与时段', [
        <Row key="cd" label="两次主动插话的间隔">
          {f.range('group.cooldownSec', 0, 600, 10, (v) => v + ' 秒')}
        </Row>,
        <Row key="mph" label="每小时最多主动插话">
          {f.range('group.maxPerHour', 0, 30, 1, (v) => v + ' 次')}
        </Row>,
        <Row
          key="qh"
          className="ab-field-pair"
          label="不主动说话的时段"
          hint="暂停主动插话和继续接话；被 @ 等仍按规则回复，模块不受影响。起止相同表示不限制。"
        >
          <input
            className="ab-input sm"
            aria-label="不主动说话的开始小时"
            type="number"
            min={0}
            max={23}
            value={draft.group.quietHours[0]}
            onChange={(e) =>
              setDraft(
                setPath(draft, 'group.quietHours', [
                  Number(e.target.value),
                  draft.group.quietHours[1],
                ]),
              )
            }
          />
          <span className="ab-muted">点 到</span>
          <input
            className="ab-input sm"
            aria-label="恢复主动说话的小时"
            type="number"
            min={0}
            max={23}
            value={draft.group.quietHours[1]}
            onChange={(e) =>
              setDraft(
                setPath(draft, 'group.quietHours', [
                  draft.group.quietHours[0],
                  Number(e.target.value),
                ]),
              )
            }
          />
          <span className="ab-muted">点</span>
        </Row>,
        <Row key="bm" label="短时间内最多回复">
          {f.range('group.burstMax', 1, 20, 1, (v) => v + ' 次')}
        </Row>,
        <Row key="bw" label="回复次数统计时长">
          {f.range('group.burstWindowSec', 30, 600, 30, (v) => Math.round(v / 6) / 10 + ' 分钟')}
        </Row>,
      ])}
      {more('回复与发送明细', [
        <Row
          key="sh"
          label="新会话先补看聊天记录"
          hint="新会话第一次回复前，先读取这个聊天的近期记录。默认开启。"
        >
          {f.sw('chat.seedHistory')}
        </Row>,
        <Row
          key="rt"
          label="只有思考时重新请求正文"
          hint="普通对话只有思考、没有正文且未调用工具时，再请求一次回复，可能额外消耗 Token。不会发送思考内容。"
        >
          {f.sw('chat.retryEmptyReply')}
        </Row>,
        <Row
          key="tt"
          label="一轮最多等多久（分钟）"
          hint="模型或工具卡住时，超过这么多分钟就强制放开，后面的消息正常开新一轮；不然会一直哑着。填 0 不兜底。默认 30"
        >
          {f.num('chat.turnTimeoutMinutes', { min: 0, max: 180 })}
        </Row>,
      ])}
      {more(
        '群管理与本机工具',
        [
          <Row key="ot" label="群里的本机工具" hint="选择谁可以在本群聊天时使用工具。">
            {f.choices('group.ownerTools', [
              { value: 'off', label: '谁都不行' },
              { value: 'owner', label: '管理员及主人（权限 ≥ 4）' },
              {
                value: 'members',
                label: '任何人',
                desc: '群成员可读取本群上传的文件。管理员及主人可使用本机命令和文件工具。',
              },
            ])}
          </Row>,

          draft.group.ownerTools && draft.group.ownerTools !== 'off' ? (
            <Row
              key="og2"
              label="工具只在这些群生效"
              hint="一行一个群号；留空 = 白名单里所有群都生效"
            >
              {f.list('group.ownerToolsGroups', { placeholder: '100200300' })}
            </Row>
          ) : null,
        ].filter(Boolean),
      )}
      {more(
        '发文件',
        [
          <Row key="fe" label="允许发文件" hint="关了之后ta不能发任何本机文件。">
            {f.sw('files.enabled')}
          </Row>,
          <Row label="单条消息最多接收的图片数（张）">
            {f.num('media.maxImages', { min: 1, max: 16 })}
          </Row>,
          !perRoom && <Row key="cache" label="缓存平台媒体" hint="图片和语音保存到本机，沉默时也可稍后查看。关闭后停止新增和读取，原缓存到期清理。">{f.sw('media.cacheEnabled')}</Row>,
          !perRoom && <Row key="large" label="同时缓存视频和附件" hint="仍受单文件上限限制。">{f.sw('media.cacheLarge')}</Row>,
          !perRoom && <Row key="hours" label="媒体保留时间（小时）" hint="默认 12 小时，容量不足时可能提前清理。">{f.num('media.cacheHours', { min: 6, max: 720 })}</Row>,
          !perRoom && <Row key="gb" label="每个登录账号的缓存容量（GB）">{f.num('media.cacheGB', { min: 1, max: 1024 })}</Row>,
          !perRoom && (
            <Row
              key="d"
              label="单个文件大小上限（MB）"
              hint="发送与接收文件共用此上限，包括图片及插件通过框架下载的文件。"
            >
              {f.num('files.maxMB', { min: 1, max: 2048 })}
            </Row>
          ),
          <Row
            key="dir"
            label="额外允许的目录"
            hint="一行一个完整路径。聊天工作区里的文件一直允许，不用写；留空 = 只能发工作区里的"
          >
            {f.list('files.dirs', { placeholder: 'D:\\Aurabot\\要发的文件' })}
          </Row>,
        ].filter(Boolean),
      )}
    </div>
  )
}

export { Group }
