import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { normalize } from '../../src/core/config/index.ts'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { find, findAll } from '../helpers/panel-render.js'

const CLIENT = () =>
  injectExports(clientBundleText(), '{ panelTest: { AurabotPage, TABS, nativePages, UsageBreakdown, distribution, usageSources } }')

function makeReact() {
  let slots = []
  let cursor = 0
  let runningEffects = false
  const rootSlots = []
  const slot = (initial) => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial()
    return i
  }
  const effect = (fn, deps) => {
    const i = slot(() => undefined)
    if (runningEffects && (!deps || !slots[i] || deps.some((v, n) => !Object.is(v, slots[i][n])))) {
      slots[i] = deps
      fn()
    }
  }
  return {
    frame(root) {
      slots = root ? rootSlots : []
      cursor = 0
      runningEffects = root
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    createContext(value) {
      const context = { value }
      context.Provider = { context }
      return context
    },
    useContext: (context) => context.value,
    Fragment: 'fragment',
    Component: class {
      constructor(props) {
        this.props = props
      }
    },
    useState(initial) {
      const values = slots
      const i = slot(() => (typeof initial === 'function' ? initial() : initial))
      return [
        values[i],
        (value) => {
          values[i] = typeof value === 'function' ? value(values[i]) : value
        },
      ]
    },
    useEffect: effect,
    useLayoutEffect: effect,
    useId: () => 'field-' + slot(() => null),
    useRef: (value) => slots[slot(() => ({ current: value }))],
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

function loadPanel(tab = 'overview', archived = [], failures = []) {
  const source = CLIENT()
  const script = new PanelScript(source, { filename: 'dist/client.js' })
  const store = new Map([['aurabot.tab', tab]])
  store.set('aurabot.nav-archived', JSON.stringify(archived))
  const calls = []
  const intervals = []
  const timeouts = []
  const React = makeReact()
  const env = {
    URL,
    URLSearchParams,
    location: { search: '', href: 'http://localhost/' },
    sessionStorage: { getItem: () => null },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url, opts = {}) => {
      calls.push({
        url,
        method: opts.method || 'GET',
        body: opts.body ? JSON.parse(opts.body) : null,
      })
      const path = url.replace('/aurabot/api', '')
      if (failures[0]?.path === path) {
        const { status } = failures.shift()
        return { ok: false, status, json: async () => null }
      }
      const payload = {
        '/panel/bootstrap': minimalBoot,
        '/panel/state': minimalSt,
        '/panel/config': { ok: true, config: minimalSt.config },
      }[path]
      return { ok: true, status: 200, json: async () => payload || { ok: true } }
    },
    window: {
      location: new URL('http://localhost/'),
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      __ModuleLoader__: {
        load(value) {
          env.loader = value
        },
      },
    },
    document: {
      getElementById: () => null,
      head: { appendChild() {} },
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
      body: { appendChild() {} },
    },
    AbortController: class {
      constructor() {
        this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} }
      }
      abort() {
        this.signal.aborted = true
      }
    },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms })
      return intervals.length
    },
    clearInterval: () => {},
    setTimeout: (fn) => {
      timeouts.push(fn)
      return timeouts.length
    },
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
  }
  script.runInNewContext(env)
  assert.ok(env.loader, 'client.js 没有走 ModuleLoader.load')
  const { panelTest } = env.loader.factory(() => React)

  const expand = (node, depth = 0) => {
    if (node == null || typeof node !== 'object' || depth > 24) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth))
    if (node.type?.context) {
      const context = node.type.context
      const previous = context.value
      context.value = node.props.value
      try {
        return expand(node.children, depth + 1)
      } finally {
        context.value = previous
      }
    }
    if (typeof node.type === 'function') {
      React.frame(false)
      const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
      const merged = Object.assign(
        {},
        node.props,
        kids.length || !node.props.children
          ? { children: kids.length ? kids : node.props.children }
          : {},
      )
      return expand(
        node.type.prototype?.render ? new node.type(merged).render() : node.type(merged),
        depth + 1,
      )
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth) }
  }
  const render = (comp, props) => {
    React.frame(true)
    const raw = comp ? panelTest[comp](props || {}) : panelTest.AurabotPage()
    return { raw, tree: expand(raw) }
  }
  return { panelTest, render, calls, timeouts }
}

const text = (node) =>
  node == null || node === false || node === true
    ? ''
    : typeof node !== 'object'
      ? String(node)
      : Array.isArray(node)
        ? node.map(text).join('')
        : text(node.children)

const PERSONAS = [{ id: 'dafeiyu', name: '大肥鱼', tags: [] }]
const minimalSt = {
  ok: true,
  config: normalize({
    enabled: true,
    debug: false,
    safeMode: false,
    setupDone: true,
    persona: { current: 'dafeiyu' },
    personas: PERSONAS,
    allow: { private: [], groups: [] },
    voice: { enabled: true, engine: 'windows' },
    stickers: { enabled: true },
    imageGen: { enabled: false },
    memory: {},
    onebot: {},
    security: {},
    modules: {},
    song: {},
    diary: {},
    speakUp: {},
    group: {},
  }),
  connections: [
    {
      platform: 'qq',
      instanceId: 'adapter-onebot',
      id: '',
      selfId: '',
      enabled: true,
      stage: 'disconnected',
      status: 'error',
      reason: '',
    },
  ],
  personas: PERSONAS,
  persona: { current: 'dafeiyu', dataOwner: 'dafeiyu' },
  modules: [
    { id: 'logger', name: '日志', enabled: true, running: 'builtin', usage: '按 **级别** 筛选' },
    ...['persona', 'chat', 'llm'].map((id) => ({
      id,
      name: id,
      builtin: true,
      running: 'builtin',
      enabled: true,
    })),
    {
      id: 'memory',
      name: '记忆',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'voice',
      name: '语音',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'bili',
      name: 'B站',
      running: 'builtin',
      enabled: true,
      availability: 'ready',
      platforms: ['qq'],
    },
    {
      id: 'douyin',
      name: '抖音',
      description: '仅用于市场列表',
      usage:
        '输入 `hello`\n\n1. **保存**\n2. [帮助](https://example.com)\n\n<script>hello()</script>',
      running: 'user',
      enabled: true,
      availability: 'ready',
      platforms: [],
    },
    {
      id: 'heybox',
      name: '小黑盒',
      description: '仅用于市场列表',
      running: null,
      enabled: false,
      availability: 'disabled',
      platforms: [],
    },
  ],
  stickers: { count: 0 },
  voice: { edgeInstalled: false },
  mood: { label: '开心' },
  bridge: { http: false },
  backup: {},
  browser: {},
  usage: {},
  approvals: { list: [] },
  tasks: [],
  chats: [],
  channels: [],
  stats: {},
}
const minimalBoot = {
  ok: true,
  bootId: '00000000-0000-4000-8000-000000000000',
  version: 'test',
  configRevision: 1,
  navigationRevision: 1,
  setupDone: true,
  modulesReady: true,
  controls: { enabled: true, debug: false, safeMode: false },
  connections: [
    {
      platform: 'qq',
      instanceId: 'adapter-onebot',
      id: '',
      selfId: '',
      enabled: true,
      stage: 'disconnected',
      status: 'error',
      reason: '',
    },
  ],
  modules: minimalSt.modules,
}

test('AurabotPage 首帧（!ready 骨架）：不抛异常、返回元素树、渲染加载占位', () => {
  const p = loadPanel()
  const { tree } = p.render()
  assert.ok(tree && typeof tree === 'object' && tree.type, '首帧要返回元素树')
  assert.match(text(tree), /正在读取面板/, '骨架帧要有加载占位文案')
})

test('DSH 认证短暂失效后无需刷新即可自动进入面板', async () => {
  const panel = loadPanel('overview', [], [{ path: '/panel/bootstrap', status: 401 }])
  panel.render()
  await flush()
  panel.timeouts.at(-1)()
  await flush()
  assert.match(text(panel.render().tree), /机器人账号/)
})

test('DSH 持续拒绝时停止自动重试，显示状态码并可手动恢复', async () => {
  for (const [path, status] of [['/panel/bootstrap', 401], ['/panel/config', 403], ['/panel/state', 403]]) {
    const panel = loadPanel('overview', [], Array(3).fill({ path, status }))
    panel.render()
    await flush()
    for (let i = 0; i < 2; i++) {
      panel.timeouts.at(-1)()
      await flush()
    }
    const { tree } = panel.render()
    assert.ok(text(tree).includes(path + ' 返回 HTTP ' + status))
    assert.doesNotMatch(text(tree), /当前身份没有打开|正在读取面板/)
    find(tree, (n) => n.type === 'button' && text(n) === '重试').props.onClick()
    await flush()
    assert.match(text(panel.render().tree), /机器人账号/)
    assert.equal(panel.calls.filter(c => c.url.endsWith(path)).length, 4)
  }
})

async function readyPanel(tab, archived = []) {
  const panel = loadPanel(tab, archived)
  panel.render()
  await flush()
  for (const endpoint of ['/panel/bootstrap', '/panel/state', '/panel/config']) {
    assert.ok(
      panel.calls.some((row) => row.url === '/aurabot/api' + endpoint),
      '启动时应读取 ' + endpoint,
    )
  }
  return panel.render().tree
}

test('AurabotPage 就绪后展示概览账号与总开关', async () => {
  const tree = await readyPanel('overview')
  const content = text(tree)
  assert.doesNotMatch(content, /正在读取面板/)
  assert.match(content, /机器人账号/)
  assert.match(content, /机器人总开关/)
})

test('侧栏收纳最后一个入口后隐藏空分组，移出后恢复原位置', async () => {
  const groups = (tree) => findAll(tree, (n) => n.props?.['data-group'])
  const names = (tree) => groups(tree).map((n) => n.props['data-group'])
  const original = await readyPanel('overview')
  const platform = groups(original).find((n) => n.props['data-group'] === '平台')
  const ids = findAll(platform, (n) => n.props?.['data-tab']).map((n) => n.props['data-tab'])
  assert.ok(ids.length > 0)
  const hidden = await readyPanel('overview', ids)
  assert.deepEqual(names(hidden), names(original).filter((name) => name !== '平台'))
  const count = find(hidden, (n) => n.props?.className === 'v2-archive-count')
  assert.equal(text(count), String(ids.length))
  assert.deepEqual(names(await readyPanel('overview', ids.slice(1))), names(original))
})

test('指令详情和旧指令链接共用控制台的管理功能入口，保留独立编辑页和两个管理标签', async () => {
  const name = '将此群添加至白名单'
  const panel = loadPanel('cmd:' + name)
  const entries = (tree) => findAll(tree, (n) => n.props?.['data-tab'])
  const ids = (tree) => entries(tree).map((n) => n.props['data-tab'])
  const current = (tree) =>
    entries(tree)
      .filter((n) => n.props['aria-current'] === 'page')
      .map((n) => n.props['data-tab'])
  assert.deepEqual(current(panel.render().tree), ['manage'])
  await flush()
  const detail = panel.render().tree
  const list = await readyPanel('commands')
  assert.ok(!ids(list).includes('commands'))
  assert.equal(ids(list).filter((id) => id === 'manage').length, 1)
  assert.deepEqual(current(list), ['manage'])
  assert.ok(find(list, (n) => n.props?.['data-page'] === 'manage'))
  assert.deepEqual(findAll(list, (n) => n.props?.role === 'tab').map(text), ['聊天命令', 'AI 工具'])
  assert.deepEqual(ids(detail), ids(list))
  assert.deepEqual(current(detail), ['manage'])
  const page = find(detail, (n) => n.props?.['data-page'] === 'cmd:' + name)
  assert.equal(page?.props['aria-label'], '指令管理 · ' + name)
  assert.match(text(page), /正在加载指令配置/)
  find(detail, (n) => n.props?.['data-tab'] === 'manage').props.onClick()
  assert.ok(find(panel.render().tree, (n) => n.props?.['data-page'] === 'manage'))
})

test('从管理功能或概览进入工具调试均选中管理功能，不在侧栏新增工具项', async () => {
  for (const origin of ['manage', 'overview']) {
    const route = 'tool-debug:' + origin + ':weather@copy:aura-tool-forecast'
    const tree = await readyPanel(route)
    const active = find(tree, (n) => n.props?.['data-tab'] && n.props['aria-current'] === 'page')
    assert.equal(active?.props['data-tab'], 'manage')
    assert.ok(!find(tree, (n) => n.props?.['data-tab'] === route))
    const page = find(tree, (n) => n.props?.['data-page'] === route)
    assert.equal(page?.props['aria-label'], '工具调试 · aura-tool-forecast')
  }
})

test('全局设置底部并列展示数据重置和版本回退，关于页不提供回退入口', async () => {
  const global = await readyPanel('global')
  const actions = find(global, (node) => node.props?.className === 'ab-maintenance')
  assert.ok(actions)
  assert.match(text(actions), /重置全部数据[\s\S]*回退到 V1 版本/)
  assert.match(text(actions), /V2 新增的记忆和设置不会同步到 V1/)
  assert.doesNotMatch(text(await readyPanel('about')), /回退到 V1 版本/)
})

test('关键页面在外壳内渲染各自的正文', async () => {
  for (const [tab, expected] of Object.entries({
    appearance: '实时预览',
    logs: '跟随最新',
    global: '重置全部数据',
    about: '鸣谢与许可',
    overview: '机器人账号',
    bots: '添加机器人',
    access: '平台权限',
    voice: '说话（文字转语音）',
    memory: '记忆条目',
    manage: '聊天命令',
    connect: '聊天会话放在哪',
    group: '群聊通用设置',
    character: '新建人格',
    model: '按聊天选模型 / 思考强度',
  })) {
    const tree = await readyPanel(tab)
    assert.ok(text(tree).includes(expected), tab + ' 应渲染 ' + expected)
  }
})

test('插件配置页顶部渲染 usage Markdown，未导出时隐藏说明', async () => {
  const tree = await readyPanel('ext:douyin')
  assert.doesNotMatch(text(tree), /仅用于市场列表/)
  assert.equal(text(tree).split('使用说明').length - 1, 1)
  function markup(node) {
    if (Array.isArray(node)) return node.map(markup).join('')
    return (
      node?.props?.dangerouslySetInnerHTML?.__html || (node?.children ? markup(node.children) : '')
    )
  }
  const html = markup(tree)
  assert.match(html, /<code>hello<\/code>/)
  assert.match(html, /<ol>/)
  assert.match(html, /<strong>保存<\/strong>/)
  assert.match(html, /href="https:\/\/example.com"/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(markup(await readyPanel('logs')), /<strong>级别<\/strong>/)
  assert.doesNotMatch(text(await readyPanel('ext:heybox')), /使用说明|仅用于市场列表/)
})

test('TABS 每个 id 都在 body 映射里有落点（防「映射到不存在组件」回归）', () => {
  const { TABS, nativePages } = loadPanel().panelTest
  for (const tab of TABS) {
    assert.equal(typeof nativePages[tab.id], 'function', tab.id + ' 应注册页面组件')
  }
})

test('概览用量图保留所有来源，扇区合并后占比守恒，空数据不产生无效坐标', () => {
  const p = loadPanel()
  const rows = Array.from({ length: 13 }, (_, i) => ({
    key: 'plugin-' + i, totalTokens: i ? 1 : 9988, runs: i + 1,
  }))
  const result = p.panelTest.distribution(rows.map(row => ({ ...row, value: row.totalTokens })))
  assert.equal(result.total, 10000)
  assert.equal(result.arcs.length, 2)
  assert.equal(result.arcs.at(-1).value, 12)
  const even = p.panelTest.distribution(rows.map(row => ({ ...row, value: 20 })))
  assert.equal(even.arcs.length, 8)
  assert.equal(even.arcs.at(-1).value, 120)
  assert.ok(Math.abs(result.arcs.reduce((n, a) => n + a.length, 0) - 100) < 1e-6)
  const { tree } = p.render('UsageBreakdown', {
    totals: { promptTokens: 9000, cachedTokens: 8000, completionTokens: 1000, runs: 91 },
    rows, hitRate: '88.9%',
  })
  assert.match(text(tree), /plugin-12/)
  assert.match(text(tree), /88.9%/)
  assert.match(text(tree), /91 次调用/)
  const empty = p.render('UsageBreakdown', { totals: {}, rows: [], hitRate: '—' })
  assert.match(text(empty.tree), /暂无记录/)
  assert.match(text(empty.tree), /0\s*暂无记录/)
  assert.doesNotMatch(JSON.stringify(empty.tree), /NaN|Infinity/)
})

test('用量来源使用插件显示名称并打开内置或社区配置，已卸载项不跳转', () => {
  const p = loadPanel()
  const id = 'shangxueink/bilibili-browse'
  const modules = [
    { id, name: '网上冲浪' },
    { id: 'autotelic', name: '自主计划' },
  ]
  const tabs = []
  const rows = p.panelTest.usageSources(
    ['chat', id, 'autotelic', 'removed'].map((moduleId) => ({ key: moduleId, moduleId })),
    { modules },
    (tab) => tabs.push(tab),
  )
  assert.equal(rows[1].label, '网上冲浪')
  assert.equal(rows[2].label, '自主计划')
  assert.equal(rows[3].open, undefined)
  for (const row of rows.slice(0, 3)) row.open()
  assert.deepEqual(tabs, ['group', 'ext:' + id, 'autotelic'])
})
