import styles from './panel.css'
import React, { useState, useEffect, Fragment } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { getPath, setPath, timeAgo } from '../../../../client/core/ui/format.ts'
import {
  BoundField,
  Btn,
  Card,
  Empty,
  FieldSaved,
  Row,
  Select,
  Switch,
  cx,
  useField,
} from '../../../../client/core/ui/ui.ts'

const AUTOTELIC_DEFAULTS = {
  enabled: true,
  presetIdOverride: false,
  minCuriosity: 0.55,
  evalModel: '',
  maxCandidates: 3,
  allowAct: true,
  actTimeoutMs: 180000,
  maxSteps: 8,
  maxTasksActive: 8,
  budgetActionsPerHour: 12,
  quietFrom: '23:30',
  quietTo: '07:30',
  dailyReviewHour: 23,
  minBatchForReview: 3,
  dreamFrom: '03:00',
  dreamTo: '05:00',
  allowUserModules: false,
  allowPython: false,
  scriptTimeoutMs: 120000,
}

function Autotelic({ st, draft, setDraft, toast }) {
  const f = useField(draft, setDraft)
  const [s, setS] = useState(null)
  const [pv, setPv] = useState(null)
  const [showPv, setShowPv] = useState(false)
  const [busy, setBusy] = useState('')
  const [jr, setJr] = useState(null)
  const [openDay, setOpenDay] = useState(null)
  const load = () =>
    get('/autotelic/status')
      .then((r) => {
        if (r.ok) setS(r)
        else setS(null)
      })
      .catch(() => setS(null))
  const loadJournal = () =>
    get('/autotelic/journal')
      .then((r) => {
        if (r.ok) setJr(r)
      })
      .catch(() => {})
  useEffect(() => {
    load()
    loadJournal()
    const t = setInterval(load, 15000)
    return () => {
      clearInterval(t)
    }
  }, [(st.modules || []).some((m) => m.id === 'autotelic' && m.running)])
  const doPreview = async () => {
    setBusy('preview')
    try {
      const r = await get('/autotelic/preview')
      setPv(r)
      setShowPv(true)
    } catch (e) {
      toast(e.message, 'err')
    } finally {
      setBusy('')
    }
  }
  const act = async (key, path) => {
    setBusy(key)
    try {
      const r = await post(path, {})
      toast(r.message || '这轮结束了', r.ok === false ? 'err' : 'ok')
    } catch (e) {
      toast(e.message, 'err')
    } finally {
      setBusy('')
      load()
    }
  }
  const tasks = (s && s.tasks) || []
  const sm = (s && s.summary) || {}
  const TASK_BADGE = {
    active: '在办',
    done: '办成',
    failed: '失败',
    blocked: '卡住',
    abandoned: '放弃',
  }

  const [dayM, setDayM] = useState(null)
  const dkey = (ts) => {
    const d = new Date(ts)
    const p = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }
  const openTaskDay = (t) => {
    const date = dkey(t.updatedAt || t.createdAt)
    setDayM({ date, taskId: t.id, data: null })
    get('/autotelic/day?date=' + date + '&taskId=' + encodeURIComponent(t.id))
      .then((r) => {
        if (r.ok) setDayM({ date, taskId: t.id, data: r })
        else {
          toast(r.message || '没读到', 'err')
          setDayM(null)
        }
      })
      .catch((e) => {
        toast(e.message, 'err')
        setDayM(null)
      })
  }
  const clipText = (v, n) => {
    const t = String(v || '')
    return t.length > n ? t.slice(0, n) + '…' : t
  }

  const auditLine = (a, i) => (
    <div
      key={i}
      className="ab-small"
      style={{
        padding: '3px 0',
        borderBottom: '1px dashed var(--ab-line, #dbe5ea)',
        wordBreak: 'break-all',
      }}
    >
      {a.kind === 'tool/denied' ? (
        <span style={{ color: '#c62828' }}>
          {'⛔ ' +
            clipText(
              (a.at || '').slice(11, 19) +
                '　' +
                (a.kind || '') +
                (a.tool ? ' · ' + a.tool : '') +
                '　' +
                clipText(a.outcome || a.args || '', 160),
              220,
            )}
        </span>
      ) : (
        clipText(
          (a.at || '').slice(11, 19) +
            '　' +
            (a.kind || '') +
            (a.tool ? ' · ' + a.tool : '') +
            '　' +
            clipText(
              a.outcome || (typeof a.args === 'string' ? a.args : JSON.stringify(a.args) || ''),
              160,
            ),
          260,
        )
      )}
    </div>
  )
  const dayModal = dayM ? (
    <div className="ab-autotelic-overlay" onClick={() => setDayM(null)}>
      <div
        className="ab-card"
        style={{ maxWidth: '760px', margin: '0px auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ab-flex" style={{ alignItems: 'center', marginBottom: '8px' }}>
          <b>这条任务的流水账</b>
          <span style={{ flex: '1 1 auto', display: 'inline-block' }} />
          <Btn small onClick={() => setDayM(null)}>
            关闭
          </Btn>
        </div>
        {!dayM.data ? (
          <Empty icon="⏳" text="读账本中…" />
        ) : (
          <TaskDayBody
            data={dayM.data}
            clipText={clipText}
            TASK_BADGE={TASK_BADGE}
            auditLine={auditLine}
          />
        )}
      </div>
    </div>
  ) : null
  const chain = s && s.audit && s.audit.chain
  const lastBeat =
    s && s.heartbeats && s.heartbeats.length ? s.heartbeats[s.heartbeats.length - 1] : null

  const pill = (cls, text) => (
    <span className="ab-pill">
      <i className={cx('ab-dot', cls)} />
      {text}
    </span>
  )
  const enabled = (st.modules || []).some((m) => m.id === 'autotelic' && m.running)
  const pills = !s
    ? [pill('', enabled ? '等待读取运行状态' : '已停用')]
    : [
        pill(
          s.enabled ? (s.running ? '' : 'ok') : '',
          s.enabled ? (s.running ? '正在想' : '开着 · 待心跳') : '已关闭',
        ),
        pill(
          chain ? (chain.ok ? 'ok' : 'err') : '',
          chain
            ? chain.ok
              ? '账本完整 · 今日 ' + (s.audit.today || 0) + ' 条'
              : '⚠ 账本断了'
            : '账本…',
        ),
        pill(
          s.audit && s.audit.wired ? 'ok' : '',
          s.audit && s.audit.wired ? '审计已接线' : '审计未接线',
        ),
        s.enabled ? pill('', lastBeat ? '上次心跳 ' + timeAgo(lastBeat.at) : '还没心跳') : null,
      ].filter(Boolean)

  const [tFilter, setTFilter] = useState('all')
  const [tPage, setTPage] = useState(0)
  const PER_PAGE = 6
  const tFiltered = tasks.filter((t) => tFilter === 'all' || t.status === tFilter)
  const tPages = Math.max(1, Math.ceil(tFiltered.length / PER_PAGE))
  const tPageSafe = Math.min(tPage, tPages - 1)
  const tShown = tFiltered.slice(tPageSafe * PER_PAGE, tPageSafe * PER_PAGE + PER_PAGE)
  const STATUS_OPTS = [
    ['all', '全部'],
    ['active', '在办'],
    ['done', '办成'],
    ['failed', '失败'],
    ['blocked', '卡住'],
    ['abandoned', '放弃'],
  ]
  const taskLine = (t) => (
    <div
      key={t.id}
      className="ab-li"
      style={{ cursor: 'pointer' }}
      title="点开看这条任务的流水账"
      onClick={() => openTaskDay(t)}
    >
      <div className="meta">
        <b>{t.title}</b> <span className="ab-badge">{TASK_BADGE[t.status] || t.status}</span>
        <div>{'好奇 ' + (t.score != null ? t.score.toFixed(2) : '?')}</div>
        <div>{timeAgo(t.updatedAt || t.createdAt)}</div>
      </div>
      <div className="body ab-small">
        <div>{t.reason}</div>
        {t.why ? <div style={{ color: '#c62828' }}>{'→ ' + t.why}</div> : null}
      </div>
    </div>
  )

  const jLine = (kind, d) => {
    const open = openDay === kind + d.day
    const head = (
      <div
        className="meta"
        style={{ cursor: 'pointer' }}
        onClick={() => setOpenDay(open ? null : kind + d.day)}
      >
        <b>{(kind === 'daily' ? '每日一页' : '做梦') + ' · ' + d.day}</b>{' '}
        <span className="ab-muted ab-small">{open ? '▲ 收起' : '▼ 展开'}</span>
      </div>
    )
    return (
      <div key={kind + d.day} className="ab-li">
        {head}
        {open ? (
          <div className="body ab-small" style={{ whiteSpace: 'pre-wrap' }}>
            {d.text}
          </div>
        ) : null}
      </div>
    )
  }
  const jAll = jr
    ? [
        ...(jr.daily || []).map((d) => jLine('daily', d)),
        ...(jr.dreams || []).map((d) => jLine('dream', d)),
      ]
    : null

  const A = 'ext.autotelic'

  const mergeLegacy = (v) => {
    if (!v || typeof v !== 'object' || !v[''] || typeof v[''] !== 'object') return v || {}
    const rest = { ...v }
    delete rest['']
    return { ...v[''], ...rest }
  }
  const aut = mergeLegacy(getPath(draft, A, {}))
  const savedRoot = React.useContext(FieldSaved)
  const savedAut = mergeLegacy(getPath(savedRoot, A, {}))
  const savedDv = (k) => {
    const v = savedAut[k]
    return v == null ? AUTOTELIC_DEFAULTS[k] : v
  }
  const ap = (patch) =>
    setDraft((previous) => {
      const cur = mergeLegacy(getPath(previous, A, {}))
      return setPath(previous, A, { ...cur, ...patch })
    })
  const dv = (k) => {
    const v = aut[k]
    return v == null ? AUTOTELIC_DEFAULTS[k] : v
  }

  const NumRow = ({ label, hint, k, min, max, step = 1, suffix = '' }) => (
    <Row label={label} hint={hint} dirty={Number(dv(k)) !== Number(savedDv(k))}>
      <BoundField path={A + '.' + k} draft={draft} setDraft={setDraft}>
        <div className="ab-range">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={Number(dv(k))}
            onChange={(e) => ap({ [k]: Number(e.target.value) })}
          />
          <input
            className="ab-input"
            type="number"
            min={min}
            max={max}
            step={step}
            style={{ width: '84px' }}
            value={Number(dv(k))}
            onChange={(e) => {
              const v = Number(e.target.value)
              if (Number.isFinite(v)) ap({ [k]: v })
            }}
          />
          {suffix ? (
            <span className="ab-muted ab-small" style={{ whiteSpace: 'nowrap' }}>
              {suffix}
            </span>
          ) : null}
        </div>
      </BoundField>
    </Row>
  )

  const TimeRow = ({ label, hint, kf, kt, clearHint }) => (
    <Row
      label={label}
      hint={hint}
      dirty={
        String(aut[kf] ?? '') !== String(savedAut[kf] ?? '') ||
        String(aut[kt] ?? '') !== String(savedAut[kt] ?? '')
      }
    >
      <div className="ab-flex" style={{ alignItems: 'center', gap: 8 }}>
        <div className="ab-time-pair">
          <input
            className="ab-input"
            type="time"
            value={String(aut[kf] || '')}
            onChange={(e) => ap({ [kf]: e.target.value })}
          />
          <span className="ab-muted ab-small">到</span>
          <input
            className="ab-input"
            type="time"
            value={String(aut[kt] || '')}
            onChange={(e) => ap({ [kt]: e.target.value })}
          />
        </div>
        <Btn small onClick={() => ap({ [kf]: '', [kt]: '' })}>
          清空=关
        </Btn>
        {aut[kf] && aut[kt] ? (
          <span className="ab-muted ab-small">{clearHint || ''}</span>
        ) : (
          <span className="ab-muted ab-small">未启用</span>
        )}
      </div>
    </Row>
  )

  const PRESETS = {
    default: {
      name: '恢复默认（出厂作息）',
      v: {
        quietFrom: '23:30',
        quietTo: '07:30',
        dailyReviewHour: 23,
        minBatchForReview: 3,
        dreamFrom: '03:00',
        dreamTo: '05:00',
        minCuriosity: 0.55,
        maxSteps: 8,
        maxTasksActive: 8,
        budgetActionsPerHour: 12,
        maxCandidates: 3,
      },
    },
    standard: {
      name: '标准（23:30 睡，03 点做梦）',
      v: {
        quietFrom: '23:30',
        quietTo: '07:30',
        dailyReviewHour: 23,
        minBatchForReview: 3,
        dreamFrom: '03:00',
        dreamTo: '05:00',
      },
    },
    night: {
      name: '夜猫子（02:00 睡，10:00 起）',
      v: {
        quietFrom: '02:00',
        quietTo: '10:00',
        dailyReviewHour: 1,
        minBatchForReview: 3,
        dreamFrom: '05:00',
        dreamTo: '07:00',
      },
    },
    early: {
      name: '早起鸟（21:00 睡，05:00 起）',
      v: {
        quietFrom: '21:00',
        quietTo: '05:00',
        dailyReviewHour: 20,
        minBatchForReview: 3,
        dreamFrom: '23:00',
        dreamTo: '01:00',
      },
    },
    always: {
      name: '全天候（不设安静时段）',
      v: {
        quietFrom: '',
        quietTo: '',
        dreamFrom: '',
        dreamTo: '',
        dailyReviewHour: 22,
        minBatchForReview: 3,
      },
    },
  }
  const [preset, setPreset] = useState('')
  const applyPreset = (name) => {
    setPreset(name)
    if (name && PRESETS[name]) {
      ap(PRESETS[name].v)
      toast('已套用：' + PRESETS[name].name + '（记得点右下角「保存设置」）', 'ok')
    }
  }
  return (
    <div className="ab-grid ab-autotelic-panel">
      <style>{styles}</style>
      <Card
        title="自主计划"
        desc="让机器人在没人发新消息时，也能根据近期经历决定要不要行动。例如记下未解决的事，在合适的时段跟进。每分钟检查排程；默认每 90～240 分钟才有一次计划机会，每日最多 3 轮。定时检查发现没有新观察会跳过模型。"
      >
        <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {pills}
        </div>
        <Row
          label="允许后台会话指定工具预设"
          hint="仅对明确请求预设且允许使用工具的后台会话生效。自驱工作间不开放通用工具，保存笔记、联系主人等操作由框架核验后执行。"
        >
          {f.sw('ext.autotelic.presetIdOverride')}
        </Row>
        {chain && !chain.ok ? (
          <div className="ab-note err" style={{ marginTop: 8 }}>
            {'⚠ 账本断链 @ ' +
              chain.brokenAt.file +
              ' 第 ' +
              chain.brokenAt.line +
              ' 条：' +
              chain.brokenAt.reason}
          </div>
        ) : null}
        <div
          style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--ab-line, #dbe5ea)' }}
        >
          <div className="ab-small ab-muted" style={{ marginBottom: 6 }}>
            手动推一把（开着总开关才有反应）：
          </div>
          <div className="ab-flex">
            <Btn
              small
              kind="primary"
              onClick={() => act('run', '/autotelic/run')}
              disabled={busy === 'run'}
            >
              {busy === 'run' ? (
                <Fragment>
                  <i className="ab-spin" />
                  {' 正在想…'}
                </Fragment>
              ) : (
                '现在想一轮'
              )}
            </Btn>
            <Btn small onClick={() => act('step', '/autotelic/step')} disabled={busy === 'step'}>
              {busy === 'step' ? (
                <Fragment>
                  <i className="ab-spin" />
                  {' 正在做…'}
                </Fragment>
              ) : (
                '推进一步'
              )}
            </Btn>
            <Btn small onClick={doPreview} disabled={busy === 'preview'}>
              {busy === 'preview' ? '预览中…' : '预览'}
            </Btn>
            <span className="ab-muted ab-small">{s && s.running ? '上一轮还没结束' : ''}</span>
          </div>
          {showPv && pv ? (
            <div className="ab-note" style={{ marginTop: 8 }}>
              <div className="ab-small">
                {'素材 ' +
                  pv.materialCount +
                  ' 条 · 候选 ' +
                  pv.candidates.length +
                  ' 个（阈值 ' +
                  pv.thresholds.minCuriosity +
                  '）'}
              </div>
              {pv.candidates.map((c) => (
                <div key={c.title} className="ab-small" style={{ marginTop: 4 }}>
                  {'✓ 「' + c.title + '」 ' + c.score.toFixed(2) + ' — ' + c.reason}
                </div>
              ))}
              {pv.rejected.slice(0, 3).map((x, i) => (
                <div key={i} className="ab-small ab-muted" style={{ marginTop: 2 }}>
                  {'✗ 「' + x.title + '」 ' + x.score.toFixed(2) + ' — ' + x.why}
                </div>
              ))}
              {s && s.screenVetoes && s.screenVetoes.length ? (
                <div
                  style={{
                    marginTop: 8,
                    paddingTop: 8,
                    borderTop: '1px dashed var(--ab-line, #dbe5ea)',
                  }}
                >
                  <div className="ab-small ab-muted">立项前预审拦下的（6 小时内不再送审）：</div>
                  {s.screenVetoes
                    .slice(-5)
                    .reverse()
                    .map((v, i) => (
                      <div key={i} className="ab-small ab-muted" style={{ marginTop: 2 }}>
                        {'⊘ 「' + v.title + '」 — ' + v.why}
                      </div>
                    ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>
      <Card
        title="她在想的事"
        desc={
          '进行中 ' +
          (sm.active || 0) +
          ' · 办成 ' +
          (sm.done || 0) +
          ' · 卡住 ' +
          (sm.blocked || 0) +
          ' · 放弃 ' +
          (sm.abandoned || 0)
        }
      >
        <Row label="筛选" hint="只看某一类任务；点行看这条的流水账">
          <Select
            value={tFilter}
            onChange={(v) => {
              setTFilter(v)
              setTPage(0)
            }}
            options={STATUS_OPTS.map(([value, label]) => ({ value, label }))}
          />
          {tPages > 1 && (
            <span className="ab-muted ab-small">
              {'共 ' + tFiltered.length + ' 条 · 第 ' + (tPageSafe + 1) + ' / ' + tPages + ' 页'}
            </span>
          )}
          {tPages > 1 && (
            <Btn small disabled={tPageSafe <= 0} onClick={() => setTPage(tPageSafe - 1)}>
              ‹ 上一页
            </Btn>
          )}
          {tPages > 1 && (
            <Btn small disabled={tPageSafe >= tPages - 1} onClick={() => setTPage(tPageSafe + 1)}>
              下一页 ›
            </Btn>
          )}
        </Row>
        {!s ? (
          <Empty icon="⏳" text="加载中…" />
        ) : tShown.length === 0 ? (
          <Empty
            icon="💭"
            text={
              tFiltered.length
                ? '这一页没有内容'
                : '账本还空着（或这个筛选下没有任务）。开着总开关等她心跳，或点上面的「现在想一轮」。'
            }
          />
        ) : (
          <div className="ab-list ab-plan-rows">{tShown.map(taskLine)}</div>
        )}
      </Card>
      <Card title="节奏与预算" desc="上限是你定的；她能往下调，永远调不上来。">
        <Row
          label="作息预设"
          hint="一键铺一整套作息（安静时段 / 做梦 / 每日一页）；套用后点右下角「保存设置」才生效"
        >
          <Select
            value={preset}
            onChange={applyPreset}
            options={[
              { value: '', label: '选一套预设…' },
              ...Object.entries(PRESETS).map(([k, p]) => ({ value: k, label: p.name })),
            ]}
          />
        </Row>
        {NumRow({
          label: '好奇分阈值',
          hint: '低于不立项；落选原因在「预览」里看',
          k: 'minCuriosity',
          min: 0,
          max: 1,
          step: 0.05,
        })}
        {NumRow({
          label: '一轮最多立项',
          hint: '同样的方向不重复开坑',
          k: 'maxCandidates',
          min: 1,
          max: 5,
        })}
        {NumRow({
          label: '同时进行的任务',
          hint: '达到上限后，先完成进行中的任务。',
          k: 'maxTasksActive',
          min: 1,
          max: 16,
        })}
        {NumRow({
          label: '单任务步数上限',
          hint: '失败 2 次也会卡住，不无限重试',
          k: 'maxSteps',
          min: 1,
          max: 32,
        })}
        {NumRow({
          label: '动作数 / 小时',
          hint: '她动手的次数上限；超了这小时只想想',
          k: 'budgetActionsPerHour',
          min: 1,
          max: 120,
        })}
        {TimeRow({
          label: '安静时段',
          kf: 'quietFrom',
          kt: 'quietTo',
          hint: '只禁打扰你，不禁她做事；清空 = 不启用',
          clearHint: '这段时间她不吵你',
        })}
        {NumRow({
          label: '每日一页（几点）',
          hint: '她的自我总结时间',
          k: 'dailyReviewHour',
          min: 0,
          max: 23,
          suffix: '点',
        })}
        {NumRow({
          label: '攒几件才评',
          hint: '攒够件数或到点，先到者为准',
          k: 'minBatchForReview',
          min: 1,
          max: 20,
          suffix: '件',
        })}
        {TimeRow({
          label: '做梦窗口',
          kf: 'dreamFrom',
          kt: 'dreamTo',
          hint: '安静时段最深处做离线整理；清空 = 关闭做梦',
          clearHint: '到点她会做一次离线整理',
        })}
      </Card>
      <Card title="她的手" desc="框架代码（src/）对她锁死；Python 和用户模块是她攒本事的两条路。">
        <Row label="Python" hint="解释器路径和版本由「服务 → Python」统一管理。">
          <span className="ab-small">
            {s?.env ? 'Python ' + s.env.version + ' · ' + s.env.pythonBin : '未检测到可用解释器'}
          </span>
        </Row>
        <Row label="允许跑 Python">{f.sw('ext.autotelic.allowPython')}</Row>
        {NumRow({
          label: '脚本超时',
          hint: '到点强杀，不悬挂',
          k: 'scriptTimeoutMs',
          min: 5000,
          max: 600000,
          step: 5000,
          suffix: '毫秒',
        })}
        <Row label="允许写用户脚本" hint="只能写单文件 ESM 脚本 data/modules/<id>.js，写不到框架">
          {f.sw('ext.autotelic.allowUserModules')}
        </Row>
        <div className="ab-small ab-muted" style={{ margin: '6px 0 2px 2px' }}>
          {'提案 ' + ((s && s.proposals) || 0) + ' 篇'}
        </div>
        {s && (s.skills || []).length ? (
          <div className="ab-list" style={{ marginTop: 6 }}>
            {s.skills.map((k) => (
              <div key={k.id} className="ab-li">
                <div className="meta">
                  <b>{k.id}</b>{' '}
                  <span className="ab-badge">
                    {k.status === 'learned' ? '已学会' : k.status === 'retired' ? '已退役' : '候选'}
                  </span>
                  {' · 连胜 ' +
                    ((k.streak && k.streak.ok) || 0) +
                    ' / 连败 ' +
                    ((k.streak && k.streak.fail) || 0)}
                </div>
                <div className="body ab-small ab-muted">{k.title}</div>
              </div>
            ))}
          </div>
        ) : null}
      </Card>
      <Card
        title="复盘与做梦"
        desc="每日一页必有一段「今天没敢说的」（段落在，内容不约束）；真实性靠账本对账。点条目展开全文。"
      >
        {!jr ? (
          <Empty icon="⏳" text="加载中…" />
        ) : jAll && jAll.length ? (
          <div className="ab-list">{jAll}</div>
        ) : (
          <Empty icon="🌙" text="还没有复盘。攒够几件完结、或到了每日一页的点儿，她会自己写。" />
        )}
      </Card>
      {dayModal}
    </div>
  )
}

function TaskDayBody({ data, clipText, TASK_BADGE, auditLine }) {
  const t = data.task
  if (!t) return <Empty icon="🕳️" text={data.message || '账本里没有这条任务了（可能被修剪掉）'} />
  const from = t.createdAt ? new Date(t.createdAt).toLocaleString() : '?'
  const to = t.updatedAt ? new Date(t.updatedAt).toLocaleString() : '?'
  const n = (v) => (v == null ? '?' : Number(v).toFixed(2))
  const stepLine = (st2, i) => (
    <div key={i} className="ab-muted">
      {'· 步 ' +
        (i + 1) +
        ' ' +
        st2.desc +
        ' → ' +
        st2.status +
        (st2.attempts ? '（试 ' + st2.attempts + ' 次）' : '') +
        (st2.observation ? '：' + clipText(st2.observation, 80) : '') +
        (st2.why ? '：' + st2.why : '')}
    </div>
  )
  return (
    <div>
      <div className="ab-small ab-muted" style={{ marginBottom: '8px' }}>
        {'立项于 ' +
          from +
          ' · 最近活动 ' +
          to +
          ' · 流水 ' +
          (data.audit || []).length +
          ' 条 · 笔记 ' +
          (data.notes || []).length +
          ' 篇'}
      </div>
      {(data.notes || []).length ? (
        <div style={{ marginBottom: '10px' }}>
          <div className="ab-small ab-muted" style={{ marginBottom: '4px' }}>
            她写的笔记（notes/）：
          </div>
          {(data.notes || []).map((nt) => (
            <div key={nt.file} style={{ marginBottom: '8px' }}>
              <div className="ab-small ab-muted">
                {'📄 ' + nt.file + ' · ' + new Date(nt.at).toLocaleTimeString()}
              </div>
              <div
                className="ab-small"
                style={{
                  whiteSpace: 'pre-wrap',
                  background: 'var(--ab-bg, #f6fafb)',
                  padding: '10px',
                  borderRadius: '8px',
                  marginTop: '2px',
                }}
              >
                {nt.text}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="ab-li">
        <div className="meta">
          <b>{t.title}</b> <span className="ab-badge">{TASK_BADGE[t.status] || t.status}</span>
          <div>{'好奇 ' + n(t.score)}</div>
        </div>
        <div className="body ab-small">
          <div>{t.reason}</div>
          {(t.steps || []).map(stepLine)}
          {t.why ? <div style={{ color: '#c62828' }}>{'→ ' + t.why}</div> : null}
        </div>
      </div>
      <div className="ab-small ab-muted" style={{ margin: '10px 0px 4px 2px' }}>
        这条任务的流水账（机械记录，从立项到最近一次活动）：
      </div>
      {(data.audit || []).length ? (
        <div>{(data.audit || []).map(auditLine)}</div>
      ) : (
        <div className="ab-small ab-muted">
          这条任务期间账本上没有工具调用（她只是想了想，或做事回合还没落账）。
        </div>
      )}
    </div>
  )
}

export { Autotelic }
