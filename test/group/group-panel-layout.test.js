import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { readClientSource } from '../helpers/client-source.js'
import { normalize } from '../../src/core/config/index.ts'

const source = clientBundleText()

const srcText = readClientSource()
const G = '30000003',
  H = '40000004',
  P = '50000005'
function panel() {
  let loader,
    cursor = 0,
    slots = [],
    draft = normalize({
      allow: { groups: [G, H] },
      group: { overrides: { [G]: { proactiveEnabled: false } } },
      memory: { passiveGroups: [P] },
    })
  const React = {
    Component: class {},
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      return [
        slots[i],
        (v) => {
          slots[i] = typeof v === 'function' ? v(slots[i]) : v
        },
      ]
    },
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    useRef: (v) => ({ current: v }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (fn) => (typeof fn === 'function' ? fn() : fn),
    useCallback: (fn) => fn,
    Fragment: 'fragment',
  }
  new PanelScript(injectExports(source, '{ GroupOverrides, Group }')).runInNewContext({
    structuredClone,
    URLSearchParams,
    window: {
      __ModuleLoader__: {
        load: (v) => {
          loader = v
        },
      },
    },
  })
  const { GroupOverrides, Group } = loader.factory(() => React)
  return {
    get draft() {
      return draft
    },
    render(component = GroupOverrides) {
      cursor = 0
      return component({
        draft,
        setDraft: (v) => {
          draft = JSON.parse(JSON.stringify(v))
        },
        setSection() {},
        st: { modules: [] },
        go() {},
      })
    },
    Group,
  }
}
function nodes(root, stopAt = null) {
  const expand = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 24) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth + 1))
    if (node.type?.name === stopAt) return node
    if (typeof node.type === 'function') {
      try {
        const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
        const merged = Object.assign(
          {},
          node.props,
          kids.length || !node.props.children
            ? { children: kids.length ? kids : node.props.children }
            : {},
        )
        return expand(node.type(merged), depth + 1)
      } catch {
        return { type: node.type, props: node.props, children: [] }
      }
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth + 1) }
  }
  const collect = (node) => [
    node,
    ...(Array.isArray(node?.children) ? node.children : [])
      .flat(Infinity)
      .filter((v) => v && typeof v === 'object')
      .flatMap(collect),
  ]
  return collect(expand(root))
}
const find = (tree, predicate) => {
  const n = nodes(tree).find(predicate)
  assert.ok(n, 'control exists')
  return n
}
const text = (node) =>
  typeof node === 'string' ? node : (node?.children || []).flat(Infinity).map(text).join('')

test('按群设置包含仅旁听的群，添加和切换选中项不会开放聊天', () => {
  const p = panel(),
    before = structuredClone(p.draft)
  let tree = p.render()
  find(tree, (n) => n.type === 'button' && text(n).startsWith(P)).props.onClick()
  tree = p.render()
  assert.equal(
    find(tree, (n) => n.props['aria-label'] === `群 ${P} 响应模式`).props.value,
    undefined,
  )
  find(p.render(), (n) => n.props['aria-label'] === '查找或添加群 ID').props.onChange({
    target: { value: '60000006' },
  })
  tree = p.render()
  find(tree, (n) => text(n) === '添加群' && n.props.onClick).props.onClick()
  assert.deepEqual(p.draft.allow, before.allow)
  assert.deepEqual(p.draft.memory, before.memory)
  assert.deepEqual(p.draft.group.overrides['60000006'], {})
  assert.ok(find(p.render(), (n) => n.props['aria-label'] === '群 60000006 响应模式'))
})

test('只有不响应可切换旁听，经过 AI 和仅模块后仍记住原选择', () => {
  const p = panel(),
    before = structuredClone(p.draft)
  const toggle = (n) => n.props.title === `群 ${G} 不响应时仍旁听`
  const mode = (n) => n.props['aria-label'] === `群 ${G} 响应模式`
  const choose = (label) => {
    find(p.render(), mode).props.onClick()
    find(p.render(), (n) => n.props.role === 'option' && text(n).includes(label)).props.onClick()
  }
  assert.equal(nodes(p.render()).some(toggle), false)
  choose('不响应群消息')
  find(p.render(), toggle).props.onClick()
  for (const label of ['仅模块', '允许 AI 聊天']) {
    choose(label)
    assert.equal(nodes(p.render()).some(toggle), false)
    assert.deepEqual(p.draft.memory.passiveGroups, [P, G])
  }
  choose('不响应群消息')
  assert.equal(find(p.render(), toggle).props['aria-checked'], true)
  find(p.render(), toggle).props.onClick()
  assert.deepEqual(p.draft.memory.passiveGroups, [P])
  assert.deepEqual(p.draft.group.overrides, before.group.overrides)
})

test('会话限制不再重复编辑单个会话的接话开关和插话概率', () => {
  const p = panel()
  assert.ok(!nodes(p.render()).some(n => /插话概率|继续回应|主动插话/.test(n.props?.['aria-label'])))
  assert.deepEqual(p.draft.group.overrides[G], { proactiveEnabled: false })
})

test('页面默认展示共用设置，分区切换不修改配置，旧入口和搜索仍能找到', () => {
  const p = panel(),
    before = structuredClone(p.draft)
  let tree = p.render(p.Group)
  assert.equal(
    find(tree, (n) => n.type === 'button' && text(n) === '共用设置').props.className,
    'on',
  )
  for (const label of ['单个会话', '共用设置']) {
    find(tree, (n) => n.type === 'button' && text(n) === label).props.onClick()
    tree = p.render(p.Group)
  }
  assert.deepEqual(p.draft, before)
  assert.match(srcText, /打开聊天设置/)
  assert.match(srcText, /群聊 发言 白名单/)
})

test('共用配置直接展示会话行为，单个会话从平台的会话列表选择', () => {
  const p = panel()
  const tree = p.render(p.Group)
  const headings = nodes(tree)
    .filter((n) => n.type === 'h3')
    .map(text)
  for (const label of ['群聊通用设置', '哪些消息会触发 AI 回复', '一条消息怎么变成回复'])
    assert.ok(headings.includes(label))
  find(tree, (n) => n.type === 'button' && text(n) === '单个会话').props.onClick()
  const single = p.render(p.Group)
  assert.ok(find(single, (n) => n.type === 'button' && text(n) === '添加会话').props.disabled)
  const form = find(single, n => n.type === 'form')
  assert.ok(nodes(form).some(n => (n.props?.ariaLabel || n.props?.['aria-label']) === '选择会话'))
  assert.ok(!nodes(form).some(n => n.type === 'input' && n.props?.type !== 'search'))
})

test('单个会话的删除按钮紧邻配置左侧，保留其他会话和共用配置', () => {
  const p = panel()
  const key = JSON.stringify(['sandbox', 'group', 'sandbox-1'])
  const other = JSON.stringify(['qq', 'group', 'sandbox-1'])
  p.draft.chatRooms = { [key]: { group: { interjectChance: 0.1 } }, [other]: {} }
  const expected = structuredClone(p.draft)
  delete expected.chatRooms[key]
  find(p.render(p.Group), n => n.type === 'button' && text(n) === '单个会话').props.onClick()
  const actions = nodes(p.render(p.Group), 'Btn').filter(n => ['删除', '配置'].includes(text(n)) && n.props.onClick)
  assert.deepEqual(actions.map(text), ['删除', '配置', '删除', '配置'])
  actions[0].props.onClick()
  assert.deepEqual(p.draft, expected)
})

test('通用规则只改通用字段，不覆盖单群选择；回复页不再混入群叫醒规则', () => {
  assert.match(srcText, /f\.sw\('group\.proactiveEnabled'/, '通用区保留「没人叫时主动插话」开关')
  assert.match(srcText, /f\.sw\('group\.engagedEnabled'/, '通用区保留「聊起来后继续回应」开关')
  assert.match(srcText, /setPath\(draft, 'group\.quietHours'/, '通用区保留安静时段设置')
  assert.match(srcText, /f\.range\('chat\.maxInputWaitSec'/, '连发合并在自己的卡里')

  assert.doesNotMatch(source, /label: '用哪些称呼叫它'[\s\S]{0,400}merge\.enabled/)
})

test('清除旧设置只影响当前群，保留响应模式与旁听', () => {
  const p = panel()
  const expected = structuredClone(p.draft)
  find(p.render(), n => text(n) === '清除旧设置' && n.props.onClick).props.onClick()
  expected.group.overrides[G] = {}
  assert.deepEqual(p.draft, expected)
})
