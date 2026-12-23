import { botAccountKey } from '../../../src/core/bot/account-key.ts'
import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { Btn, Card, Select } from '../../core/ui/ui.ts'
import { useModels } from '../../core/ui/ModelAvailability.tsx'
import { useConversations } from '../../core/ui/use-conversations.ts'
import styles from './runtime-profiles.css'
import { editBinding, profileKey, profileError, type RuntimeProfile } from '../../../src/core/config/runtime-profiles.ts'
import { supportsAdapterScope } from './bot-scope-state.ts'

const option = (value: string, label: string) => ({ value, label })
function choices(options, value: string) {
  return value && !options.some(item => item.value === value)
    ? [...options, option(value, value + '（不可用）')] : options
}

const accountKey = bot => JSON.stringify([bot.platform, bot.id])
const grid = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.3fr)', gap: 12, alignItems: 'center' }

export function RuntimeProfiles({ st, draft, setDraft, openSettings }) {
  const [account, choose] = useState('')
  const [group, setGroup] = useState('')
  const [adding, add] = useState(false)
  const [detail, show] = useState(null as string | null)
  const settings = useRef(null)
  useEffect(() => {
    if (detail !== null) settings.current?.scrollIntoView({ block: 'nearest' })
  }, [detail])
  const { list } = useModels()
  const profiles: RuntimeProfile[] = draft.runtimeProfiles || []
  const bots = (st.connections || []).filter(b => b.platform && b.id &&
    (b.status === 'online' || profiles.some(p => p.bindings.some(r => r.botId === b.id && r.platform === b.platform))))
  const bot = bots.find(b => accountKey(b) === account)
  const online = bot?.status === 'online'
  const directory = useConversations(online ? bot.platform : '', bot?.id, true)
  const header = <div className="ab-flex" style={{ justifyContent: 'space-between' }}>
    <strong>{bot ? bot.nickname || bot.selfId || bot.id : '选择机器人'}</strong>
    <div className="ab-flex">
      {bot && <Btn onClick={() => { choose(''); show(null); add(false); setGroup('') }}>切换机器人</Btn>}
    </div>
  </div>
  if (!bot) return <Card>
    {header}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginTop: 16 }}>
      {bots.map(b => <button key={accountKey(b)} type="button" className="ab-btn"
        style={{ height: 'auto', padding: 18, justifyContent: 'start', gap: 12, textAlign: 'left' }}
        onClick={() => choose(accountKey(b))}>
        {b.avatar && <img src={b.avatar} alt="" width="48" height="48" style={{ borderRadius: '50%', objectFit: 'cover' }} />}
        <span><strong>{b.nickname || b.selfId || b.id}</strong><br />
          <small>{b.platform} · {b.selfId || b.id} · {b.status === 'online' ? '在线' : '离线'}</small></span>
      </button>)}
    </div>
    {!bots.length && <p>暂无在线机器人，请先在「机器人」中连接账号。</p>}
  </Card>

  const here = row => row.botId === bot.id && row.platform === bot.platform
  const bindings = profiles.flatMap(profile => profile.bindings.filter(here).map(row => ({ ...row, profile })))
  const find = id => bindings.find(b => b.groupId === id)?.profile
  const base = find('')
  const current = detail === null ? undefined : find(detail)
  const groups = directory.rows
  const name = id => groups.find(g => g.id === id)?.name || id
  const label = id => (bot.nickname || bot.selfId || bot.id) + ' · ' + (id ? name(id) : '默认')
  const changeAt = (groupId, patch) => setDraft(prev => editBinding(prev,
    { platform: bot.platform, botId: bot.id, groupId }, patch, label(groupId)))
  const change = patch => changeAt(detail, patch)
  const edit = id => {
    if (!find(id) || find(id).bindings.length > 1) changeAt(id, {})
    show(id)
  }
  const unbind = id => {
    setDraft(prev => {
      const source = find(id)
      const runtimeProfiles = prev.runtimeProfiles.flatMap(p => {
        if (p.id !== source.id) return [p]
        const bindings = p.bindings.filter(b => !here(b) || b.groupId !== id)
        return bindings.length ? [{ ...p, bindings }] : []
      })
      const botOverrides = { ...prev.botOverrides }
      if (source.bindings.length === 1) {
        for (const [plugin, rows] of Object.entries<any>(botOverrides)) {
          if (!rows[profileKey(source.id)]) continue
          botOverrides[plugin] = { ...rows }
          delete botOverrides[plugin][profileKey(source.id)]
        }
      }
      return { ...prev, runtimeProfiles, botOverrides }
    })
    show(null)
  }
  const personas = st.personas || []
  const original = draft.persona?.bindings?.find(b => here(b) && !b.type && !b.id)?.persona || draft.persona?.current
  const role = id => {
    const value = find(id)?.persona || ''
    const inherited = (id && base?.persona) || original
    const title = personas.find(p => p.id === inherited)?.name
    return <div className="ab-flex" style={{ justifyContent: 'space-between' }}>
      <Select ariaLabel={id ? name(id) + ' 使用角色' : '默认角色'} value={value}
        options={choices([option('', '继承' + (title ? ' · ' + title : id ? '机器人默认' : '人格设置')),
          ...personas.map(p => option(p.id, p.name || p.id))], value)}
        onChange={persona => changeAt(id, { persona })} />
      <Btn title={id ? name(id) + ' · 独立设置' : '机器人默认设置'} onClick={() => edit(id)}>设置</Btn>
    </div>
  }
  const modules = st.modules || []
  const display = id => modules.find(m => m.id === id)?.name || id
  const services = st.profileServices || []
  const legacyModel = draft.chatModels?.bots?.[botAccountKey(bot)]
  const modelValue = current?.model || (!detail && legacyModel ? legacyModel.provider + '::' + legacyModel.model : '')
  const changeModel = model => {
    change({ model })
    if (legacyModel && !detail) setDraft(prev => {
      const bots = { ...prev.chatModels.bots }
      delete bots[botAccountKey(bot)]
      return { ...prev, chatModels: { ...prev.chatModels, bots } }
    })
  }
  const validation = profileError(profiles)
  const available = groups.filter(g => !find(g.id))
  return <>
    <style>{styles}</style>
    <Card>
      {header}
      <div style={{ ...grid, marginTop: 20 }}><strong>默认角色</strong>{role('')}</div>
      <p className="ab-muted">新群沿用机器人默认设置。未单独设置的项目跟随插件配置。</p>
    </Card>
    <Card title="群聊">
      <div className="ab-grid">
        <div style={grid}><strong>群聊</strong><strong>使用角色</strong></div>
        {bindings.filter(b => b.groupId).map(({ groupId }) => <div style={grid} key={groupId}>
          <span style={{ overflowWrap: 'anywhere' }}>{name(groupId)}</span>
          {role(groupId)}
        </div>)}
        {adding ? <>
          <div className="ab-flex">
            <Select ariaLabel="选择群聊" value={group} width="min(100%, 380px)"
              disabled={!available.length} placeholder={directory.loading ? '正在读取…' : available.length ? '选择群聊或频道' : '暂无可分配的群聊或频道'}
              options={available.map(g => ({ value: g.id, label: g.name || g.id, desc: g.id }))}
              onChange={setGroup} />
            <Btn small disabled={!online || directory.loading} onClick={directory.refresh}>刷新</Btn>
            <Btn disabled={!available.some(g => g.id === group)} onClick={() => {
              changeAt(group, {}); setGroup(''); add(false)
            }}>添加</Btn>
            <Btn onClick={() => { add(false); setGroup('') }}>取消</Btn>
          </div>
          {group.trim() && find(group.trim()) && <small>该群已分配角色。</small>}
          {directory.message && <small>{directory.message}</small>}
        </> : <div><Btn disabled={!online} onClick={() => add(true)}>＋ 分配角色</Btn></div>}
        {validation && <small role="alert">{validation}</small>}
      </div>
    </Card>
    {current && <div ref={settings}><Card title={detail ? name(detail) + ' · 独立设置' : '机器人默认设置'}>
      <div className="ab-profile-settings">
        <div className="ab-profile-row"><span>聊天模型</span><Select width="100%" ariaLabel="聊天模型" value={modelValue}
          options={choices([option('', '继承原模型设置'), ...(list || []).map(m => option(m.provider + '::' + m.model, m.model + ' · ' + m.provider))], modelValue)}
          onChange={changeModel} /></div>
        <label className="ab-profile-row"><span>内置 HTTP 代理</span><input className="ab-input" value={current.proxy} placeholder="留空继承，例如 http://127.0.0.1:7890"
          onChange={e => change({ proxy: e.target.value.trim() })} /></label>
        <small>社区 HTTP 服务请在对应插件中配置代理。只对通过框架 HTTP 服务发起的请求生效。</small>
        <details><summary>更换服务提供方</summary>
        <div className="ab-profile-providers">
        {[...new Set<string>([...services.map(s => s.name), ...Object.keys(current.services)])].map(name => {
          const service = services.find(s => s.name === name)
          const value = current.services[name] || ''
          const label = name === 'voice' ? '语音服务' : name === 'http' ? 'HTTP 服务' : name
          return <div key={name} className="ab-profile-row"><span>{label}</span>
            <Select width="100%" ariaLabel={label} value={value}
              options={choices([option('', '继承 · ' + display((detail && base?.services[name]) || service?.defaultProvider || '插件默认')),
                ...(service?.providers || []).map(id => option(id, display(id)))], value)}
              onChange={id => {
                const services = { ...current.services }
                if (id) services[name] = id
                else delete services[name]
                change({ services })
              }} />
          </div>
        })}
        </div></details>
        <details><summary>独立插件数据（{current.isolate.length}）</summary>
          <p>勾选后单独使用所选插件的缓存和目录。插件自行管理的数据库及文件仍由插件决定是否共享。</p>
          <div className="ab-profile-checks">{modules.filter(m => supportsAdapterScope(m)).map(m =>
            <label key={m.id}><input type="checkbox" checked={current.isolate.includes(m.id)}
              onChange={e => change({ isolate: e.target.checked ? [...current.isolate, m.id] : current.isolate.filter(id => id !== m.id) })}/>
              {m.name || m.id}</label>)}</div>
        </details>
        <details open><summary>音色与插件配置</summary>
          <div className="ab-flex" style={{ flexWrap: 'wrap', marginTop: 12 }}>
            {modules.filter(m => supportsAdapterScope(m) && (m.id === 'voice' || m.settings?.length || m.kind === 'service'))
              .map(m => <Btn key={m.id} onClick={() => openSettings(m.id, profileKey(current.id))}>
                {m.id === 'voice' ? '语音与音色' : display(m.id)}
              </Btn>)}
          </div>
        </details>
        <div className="ab-flex">
          <Btn onClick={() => show(null)}>完成</Btn>
          <Btn onClick={() => unbind(detail)}>{detail ? '恢复机器人默认' : '恢复插件默认'}</Btn>
        </div>
      </div>
    </Card></div>}
  </>
}
