/**
 * Render tests of the browser half: the component tree of the editor, drawn
 * without a browser. The page's arithmetic is tested in `client.test.mjs`;
 * here the components are invoked with a minimal React, so a missing reference
 * or a wrong prop is caught before the page is opened.
 * @module dsh-ssh-session/test/render
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

/** The registrations the browser's module loader receives. */
const registrations = []
globalThis.window = { __ModuleLoader__: { load: (registration) => registrations.push(registration) } }
await import('../client.js')

/** The state the shimmed reducer returns; each test sets it before it draws. */
let state

/** A minimal React: components run, hooks are inert, elements keep their props. */
const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.flat(Infinity) } }),
  useReducer: () => [state, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useState: (initial) => [initial, () => {}],
}

const plugin = registrations[0].factory((name) => {
  assert.equal(name, 'react')
  return React
})
const { reduce, INITIAL } = plugin.hostsEditor

const SNAPSHOT = {
  path: 'hosts.json',
  revision: 'a',
  exists: true,
  text: '{}',
  problems: [],
  error: null,
  hosts: [
    { alias: 'nas', entry: { host: '10.0.0.5', username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' } },
    { alias: 'box', entry: { host: '10.0.0.6', username: 'ubuntu', password: 'login-secret' } },
  ],
}

/** A plugin context that records the components `apply` registers. */
function context() {
  const components = []
  const ctx = {
    components,
    effect: (setup) => setup(),
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        components.push({ options, component })
        return () => {}
      },
    },
  }
  return ctx
}

/** Draw a tree, invoking every function component. @param node - an element, an array or a value. @returns the drawn tree. */
function render(node) {
  if (Array.isArray(node)) return node.map(render)
  if (node === null || typeof node !== 'object') return node
  const { type, props } = node
  if (typeof type === 'function') return render(type(props))
  return { type, props: { ...props, children: (props.children ?? []).map(render) } }
}

/** @returns the editor component with the props the page passes it. */
function editor() {
  const ctx = context()
  plugin.apply(ctx)
  const page = ctx.components.find(({ options }) => options.name === 'main')
  assert.ok(page !== undefined)
  const props = { t: (key) => key, load: () => new Promise(() => {}), save: () => ({}), saveText: () => ({}), template: () => ({}) }
  return { component: page.component, props }
}

test('the editor draws the form for the hosts in the file', () => {
  state = reduce(INITIAL, { type: 'loaded', snapshot: SNAPSHOT })
  // One card is open, so the fields are drawn as well as the collapsed card.
  state = reduce(state, { type: 'expand', key: 'host-0', open: true })
  const { component, props } = editor()
  const tree = render(component(props))
  assert.equal(tree.props.className, 'dsh-ssh-page')
  const text = JSON.stringify(tree)
  assert.ok(text.includes('dsh-ssh-cardAlias'))
  assert.ok(text.includes('dsh-ssh-input'))
  assert.ok(text.includes('dsh-ssh-button'))
  assert.ok(text.includes('dsh-ssh-notice'))
  assert.ok(text.includes('title'))
})

test('the editor draws the raw file when the form cannot show it', () => {
  state = reduce(INITIAL, {
    type: 'loaded',
    snapshot: { ...SNAPSHOT, hosts: null, text: '{', error: { code: 'not-json' } },
  })
  const { component, props } = editor()
  const text = JSON.stringify(render(component(props)))
  assert.ok(text.includes('dsh-ssh-raw'))
  assert.ok(text.includes('notJson'))
})

test('the editor draws the failure and stays on the page', () => {
  state = reduce(INITIAL, { type: 'failed', failure: { ok: false, code: 'network' } })
  const { component, props } = editor()
  const text = JSON.stringify(render(component(props)))
  assert.ok(text.includes('dsh-ssh-page'))
  assert.ok(text.includes('network'))
  assert.ok(text.includes('dsh-ssh-retry'))
})
