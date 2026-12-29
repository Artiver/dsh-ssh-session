/**
 * Unit tests of the editor's browser half (client.js): its registration, the
 * copy it keeps of a host file, and the states it goes through. What the panel
 * shows is decided without React, so it is checked here without a browser; the
 * page draws it.
 * @module dsh-ssh-session/test/client
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { tableProblems } from '../lib/web/host-editor.js'
import { CLIENT_SCRIPT, loadClient } from './client-loader.mjs'

/**
 * React is not reached by the form's arithmetic; the browser supplies the real
 * one. Of it, `apply` only needs the three members that name a chunk's component.
 */
const { plugin, chunk, scripts } = await loadClient({
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  lazy: (load) => ({ load }),
  Suspense: 'Suspense',
})
const { call } = chunk('client.shared.js')
const { saveAs } = chunk('client.hosts-page.js')
const { messageOf, noticeOf, reduce, viewOf, INITIAL } = chunk('client.hosts-model.js')
const {
  draftOf, entryOf, payloadOf, fingerprintOf, exportTextOf, keyProblems, localProblemsOf, expandedOf, summaryOfDraft, copyName,
  importedOf,
} = chunk('client.hosts-form.js')

const ENTRY = { host: '10.0.0.5', port: 2222, username: 'ubuntu', password: 'login-secret', rootPassword: 'root-secret' }
const VALID = { host: '10.0.0.5', username: 'root', password: 'login-secret' }

/** A host as the form keeps it. @param original - the entry as the file holds it. @param alias - its name. @param key - the form's own key for it. */
const draft = (original, alias = 'nas', key = 'host-0') => ({ ...draftOf(original), alias, key })

/** A snapshot of a file the form can show. @param hosts - the entries of the file. */
const snapshotOf = (hosts, extra = {}) => ({ path: 'hosts.json', revision: 'a', exists: true, text: '{}', hosts, problems: [], error: null, ...extra })

/** The state that shows a file. @param hosts - the entries of the file. @param extra - further fields of the snapshot. */
const showing = (hosts, extra) => reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(hosts, extra) })

/** A plugin context that records what is registered on it. */
function context() {
  const ctx = { dictionaries: [], injected: [], entries: [], sources: [] }
  ctx.effect = (setup) => {
    const dispose = setup()
    assert.equal(typeof dispose, 'function')
    return dispose
  }
  ctx.locale = {
    register: (namespace, dictionaries) => { ctx.dictionaries.push({ namespace, dictionaries }); return () => {} },
    // Reads the Chinese dictionary of the namespace at call time, the way the real binding does.
    bind: (namespace) => (key, params) => {
      const text = ctx.dictionaries.find((entry) => entry.namespace === namespace)?.dictionaries?.zh?.[key] ?? key
      return params === undefined ? text : text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    },
  }
  ctx.slots = {
    inject: (name, callback) => {
      ctx.injected.push(name)
      return callback()
    },
    register: (options, component) => {
      ctx.entries.push({ options, component })
      return () => {}
    },
  }
  ctx.inputTriggers = {
    registerSource: (source) => {
      ctx.sources.push(source)
      return () => {}
    },
  }
  return ctx
}

/** Both dictionaries, as the panel registers them. */
const registered = context()
plugin.apply(registered)
const dictionaries = registered.dictionaries[0].dictionaries

test('the browser half registers under the package name and waits for the slots, the locale and the input-trigger service', () => {
  // The entry and every chunk register under the package name; a chunk names itself and the chunks it requires.
  assert.deepEqual(scripts.map(({ chunk, deps }) => [chunk ?? 'client.js', deps ?? []]).sort(), [
    ['client.js', []],
    ['client.hosts-card.js', ['./client.shared.js', './client.hosts-form.js']],
    ['client.hosts-form.js', ['./client.shared.js']],
    ['client.hosts-model.js', ['./client.shared.js', './client.hosts-form.js']],
    ['client.hosts-page.js', ['./client.shared.js', './client.hosts-form.js', './client.hosts-model.js', './client.hosts-card.js']],
    ['client.settings.js', ['./client.shared.js']],
    ['client.shared.js', []],
  ].sort())
  assert.ok(scripts.every(({ id }) => id === 'dsh-ssh-session'))
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'inputTriggers'])
  assert.equal(typeof plugin.apply, 'function')
})

test('applying registers a dictionary for both languages, the editor page and its sidebar entry', () => {
  const ctx = context()
  plugin.apply(ctx)
  assert.deepEqual(ctx.dictionaries.map(({ namespace }) => namespace), ['sshSession'])
  const { dictionaries: { zh, en } } = ctx.dictionaries[0]
  assert.deepEqual(Object.keys({ zh, en }).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const text of [...Object.values(zh), ...Object.values(en)]) {
    assert.equal(typeof text, 'string')
    assert.notEqual(text.trim(), '')
  }
  // Each placeholder of a sentence is kept by its translation.
  for (const [key, text] of Object.entries(zh)) {
    const placeholders = (value) => Object.keys(value.match(/\{(\w+)\}/g) ?? {}).sort()
    assert.deepEqual(placeholders(text), placeholders(en[key]), key)
  }
  // The editor is a global panel in the central column, and the sidebar entry selects it by the same id.
  assert.deepEqual(ctx.injected, ['conversation.input.reference.icon', 'main', 'sidebar.panellist'])
  assert.equal(ctx.entries.length, 3)
  const icon = ctx.entries.find(({ options }) => options.name === 'conversation.input.reference.icon')
  const page = ctx.entries.find(({ options }) => options.name === 'main')
  const entry = ctx.entries.find(({ options }) => options.name === 'sidebar.panellist')
  assert.equal(icon.options.key, 'ssh')
  assert.equal(typeof icon.component, 'function')
  assert.equal(page.options.name, 'main')
  assert.equal(page.options.key, 'ssh-hosts')
  assert.equal(page.options.locale, 'sshSession')
  assert.equal(typeof page.component, 'function')
  assert.equal(entry.options.name, 'sidebar.panellist')
  assert.equal(entry.options.id, 'ssh-hosts')
  assert.equal(entry.options.order, 20)
  assert.equal(entry.options.locale, 'sshSession')
  // The row's label is projected in the reader's language, and the glyph is drawn at the size the row asks for.
  assert.equal(typeof entry.options.label, 'function')
  assert.equal(entry.options.label(), zh.title)
  assert.equal(typeof entry.component, 'function')
  // The editor reaches the Host only through the face it is given.
  const face = page.options.inject()
  assert.deepEqual(Object.keys(face).sort(), ['load', 'save', 'saveText', 'template', 'test', 'trust'])
  for (const operation of Object.values(face)) assert.equal(typeof operation, 'function')
  // The data cleanup now lives in the Settings tab's bundle config card, not in the header actions.
  assert.equal(ctx.injected.includes('plugins.detail.actions'), false)
})

test('the editor page and the Settings tab are drawn from chunks, fetched when they are first shown', async () => {
  const ctx = context()
  ctx.configForms = { get: () => ({ set: () => Promise.resolve(true) }) }
  ctx.inject = (services, callback) => callback({ configForms: ctx.configForms, slots: ctx.slots, effect: ctx.effect })
  plugin.apply(ctx)
  for (const [name, file, component] of [['main', 'client.hosts-page.js', 'HostsEditor'], ['plugins.bundle.config', 'client.settings.js', 'PluginSettings']]) {
    const entry = ctx.entries.find(({ options }) => options.name === name)
    const drawn = entry.component({ t: (key) => key })
    // Nothing is drawn before the chunk has arrived; then its component takes the props over.
    assert.equal(drawn.type, 'Suspense')
    assert.equal(drawn.props.fallback, null)
    const [pending] = drawn.props.children
    assert.equal(pending.props.t('x'), 'x')
    assert.equal((await pending.type.load()).default, chunk(file)[component])
  }
})

test('the plugin Settings tab edits live fields through the config form', async () => {
  const ctx = context()
  const writes = []
  const form = {
    set: (field, value) => {
      writes.push([field, value])
      return Promise.resolve(true)
    },
  }
  ctx.configForms = {
    get: (namespace) => {
      assert.equal(namespace, 'ssh-session-backend')
      return form
    },
  }
  ctx.inject = (services, callback) => {
    assert.deepEqual(services, ['configForms'])
    callback({ configForms: ctx.configForms, slots: ctx.slots, effect: ctx.effect })
  }
  plugin.apply(ctx)
  const entry = ctx.entries.find(({ options }) => options.name === 'plugins.bundle.config')
  assert.ok(entry)
  assert.equal(entry.options.key, 'dsh-ssh-session')
  assert.equal(entry.options.locale, 'sshSession')
  const face = entry.options.inject()
  assert.equal(face.hooks.autoTrust, form)
  assert.equal(await face.setSetting('maxReadBytes', 32_768), true)
  assert.equal(await face.setAutoTrust(true), true)
  assert.deepEqual(writes, [['maxReadBytes', 32_768], ['autoTrustHostKey', true]])
})

test('typing /ssh offers the configured hosts as /ssh-<alias> rows and picking inserts a mention', async () => {
  const ctx = context()
  plugin.apply(ctx)
  assert.equal(ctx.sources.length, 1)
  const source = ctx.sources[0]
  assert.equal(source.trigger, '/')
  assert.equal(source.name, 'ssh')
  assert.equal(source.order, 10)
  assert.equal(source.showGroupTitle, false)
  assert.equal(typeof source.candidates, 'function')
  assert.equal(typeof source.onPick, 'function')

  const original = globalThis.fetch
  let requests = 0
  globalThis.fetch = async (route) => {
    requests += 1
    assert.equal(route, 'api/ssh-session.hosts')
    return new Response(JSON.stringify({
      hosts: [
        { alias: 'nas', entry: { host: '10.0.0.5' } },
        { alias: 'Router', entry: { host: 'router.lan', port: 2222 } },
        { alias: 'broken', entry: { host: '10.0.0.9' } },
      ],
      problems: [{ index: 2, field: 'host', rule: 'required' }],
    }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    const signal = new AbortController().signal
    const rows = await source.candidates({ sessionId: 's' }, { query: 'ssh', signal })
    assert.deepEqual(rows.map((row) => row.name), ['ssh-nas', 'ssh-Router'])
    // A host the Host rejects for a problem is not offered.
    assert.deepEqual((await source.candidates({ sessionId: 's' }, { query: 'ssh-broken', signal })).map((row) => row.name), [])
    assert.equal(rows[0].section, dictionaries.zh.slashSection)
    assert.equal(rows[0].description, '10.0.0.5')
    assert.equal(rows[1].description, 'router.lan:2222')
    // The prefix after /ssh- filters aliases case-insensitively.
    assert.deepEqual((await source.candidates({ sessionId: 's' }, { query: 'ssh-r', signal })).map((row) => row.name), ['ssh-Router'])
    assert.deepEqual((await source.candidates({ sessionId: 's' }, { query: 'ssh-', signal })).map((row) => row.name), ['ssh-nas', 'ssh-Router'])
    // Queries outside the /ssh prefix and unmatched prefixes do not offer rows; only matching queries fetch.
    assert.deepEqual(await source.candidates({ sessionId: 's' }, { query: 'compact', signal }), [])
    assert.deepEqual(await source.candidates({ sessionId: 's' }, { query: '', signal }), [])
    assert.deepEqual(await source.candidates({ sessionId: 's' }, { query: 'ssh-x', signal }), [])
    assert.equal(requests, 5)
    // Picking inserts a reference chip instead of plain text.
    assert.deepEqual(source.onPick({ candidate: rows[0] }), {
      insert: { source: 'ssh', ref: 'ssh/nas', label: 'ssh-nas', appearance: 'session', clipboardText: '/ssh-nas' },
    })
    assert.deepEqual(source.onPick({ candidate: rows[1] }), {
      insert: { source: 'ssh', ref: 'ssh/Router', label: 'ssh-Router', appearance: 'session', clipboardText: '/ssh-Router' },
    })
    assert.equal(source.onPick({ candidate: { value: undefined } }), undefined)
    // The chip serializes to the host type the model opens and copies as the slash spelling.
    assert.equal(await source.codec.serialize('ssh/nas', signal), 'ssh/nas')
    assert.equal(source.codec.clipboardText('ssh/nas'), '/ssh-nas')
    // A failed or unreadable host answer offers no rows instead of failing the menu.
    globalThis.fetch = async () => new Response('offline', { status: 500 })
    assert.deepEqual(await source.candidates({ sessionId: 's' }, { query: 'ssh', signal }), [])
  } finally {
    globalThis.fetch = original
  }
})

test('the template the panel offers is fetched from the Host route', async () => {
  const ctx = context()
  plugin.apply(ctx)
  const page = ctx.entries.find(({ options }) => options.name === 'main')
  const face = page.options.inject()
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (route, init) => {
    requests.push({ route, init })
    return new Response(JSON.stringify({ filename: 'ssh-hosts.example.json', text: '{"hosts":{}}' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    assert.deepEqual(await face.template(), { ok: true, value: { filename: 'ssh-hosts.example.json', text: '{"hosts":{}}' } })
    assert.equal(requests[0].route, 'api/ssh-session.hosts.template')
    assert.equal(requests[0].init.method, 'GET')
    assert.equal(requests[0].init.credentials, 'same-origin')
    // The Test button posts the draft entry to the host-test route with a longer deadline.
    globalThis.fetch = async (route, init) => {
      requests.push({ route, init })
      return Response.json({ output: 'uid=0(root) gid=0(root)' })
    }
    assert.deepEqual(await face.test({ entry: VALID }), { ok: true, value: { output: 'uid=0(root) gid=0(root)' } })
    assert.equal(requests[1].route, 'api/ssh-session.hosts.test')
    assert.equal(requests[1].init.method, 'POST')
    assert.equal(requests[1].init.headers['content-type'], 'application/json')
    assert.equal(requests[1].init.body, JSON.stringify({ entry: VALID }))
    // Trusting a reviewed host key posts the fingerprints exactly as the Test result reported them.
    globalThis.fetch = async (route, init) => {
      requests.push({ route, init })
      return Response.json({ fingerprint: 'SHA256:new' })
    }
    const confirmation = { entry: VALID, hostKey: { previous: 'SHA256:old', presented: 'SHA256:new' } }
    assert.deepEqual(await face.trust(confirmation), { ok: true, value: { fingerprint: 'SHA256:new' } })
    assert.equal(requests[2].route, 'api/ssh-session.hosts.trust')
    assert.equal(requests[2].init.method, 'POST')
    assert.equal(requests[2].init.headers['content-type'], 'application/json')
    assert.equal(requests[2].init.body, JSON.stringify(confirmation))
  } finally {
    globalThis.fetch = original
  }
})

test('the template is written where the system save dialog says, and a cancel writes nothing', async () => {
  const written = []
  globalThis.window.showSaveFilePicker = async ({ suggestedName }) => {
    assert.equal(suggestedName, 'ssh-hosts.example.json')
    return {
      name: 'my-hosts.json',
      async createWritable() {
        return {
          async write(text) { written.push(['write', text]) },
          async close() { written.push(['close']) },
          async abort() { written.push(['abort']) },
        }
      },
    }
  }
  // The dialog is asked for the template's own name, and the file is written and closed there.
  assert.deepEqual(await saveAs('ssh-hosts.example.json', '{"hosts":{}}'), { status: 'saved', name: 'my-hosts.json' })
  assert.deepEqual(written, [['write', '{"hosts":{}}'], ['close']])
  // A handle without a name still reports the suggested one.
  globalThis.window.showSaveFilePicker = async () => ({
    name: '',
    async createWritable() { return { async write() {}, async close() {}, async abort() {} } },
  })
  assert.deepEqual(await saveAs('ssh-hosts.example.json', 'x'), { status: 'saved', name: 'ssh-hosts.example.json' })
  // Closing the dialog is a decision, not a failure.
  globalThis.window.showSaveFilePicker = async () => {
    throw Object.assign(new Error('closed'), { name: 'AbortError' })
  }
  assert.deepEqual(await saveAs('ssh-hosts.example.json', 'x'), { status: 'cancelled' })
  // A refused write discards the file and reaches the caller, which reports it.
  const aborted = []
  globalThis.window.showSaveFilePicker = async () => ({
    name: 'my-hosts.json',
    async createWritable() {
      return {
        async write() { throw Object.assign(new Error('disk full'), { name: 'QuotaExceededError' }) },
        async close() {},
        async abort() { aborted.push('abort') },
      }
    },
  })
  await assert.rejects(saveAs('ssh-hosts.example.json', 'x'), { name: 'QuotaExceededError' })
  assert.deepEqual(aborted, ['abort'])
  delete globalThis.window.showSaveFilePicker
})

test('every rule the Host reports and every field it names has a sentence in both languages', () => {
  const rules = ['required', 'port', 'account', 'regex', 'alias', 'duplicate', 'rootPassword', 'object', 'transfer', 'proxyObject', 'proxyType', 'proxyUsername', 'proxyPassword']
  const fields = ['alias', 'host', 'port', 'username', 'password', 'rootUsername', 'rootPassword', 'suPromptPattern', 'entry', 'fileTransfer', 'proxy', 'proxyHost', 'proxyPort', 'proxyUsername', 'proxyPassword']
  // The rules are collected from the Host's own check of a table that breaks every rule but the form's own,
  // so a rule the Host spells differently from its sentence cannot slip by.
  const entry = (extra) => ({ host: '10.0.0.5', username: 'u', password: 'p', ...extra })
  const broken = tableProblems([
    { alias: 'bad name', entry: entry({}) },
    { alias: 'ok', entry: entry({}) },
    { alias: 'ok', entry: entry({}) },
    { alias: 'missing', entry: { host: '', username: 'u', password: 'p', port: 70000, rootUsername: '1; rm', suPromptPattern: '(' } },
    { alias: 'text', entry: 'not an object' },
    { alias: 'transfer', entry: entry({ fileTransfer: 'ftp' }) },
    { alias: 'proxy-object', entry: entry({ proxy: 'socks5://127.0.0.1:1080' }) },
    { alias: 'proxy-type', entry: entry({ proxy: { type: 'http', host: 'proxy' } }) },
    { alias: 'proxy-user', entry: entry({ proxy: { host: 'proxy', password: 'secret' } }) },
    { alias: 'proxy-pass', entry: entry({ proxy: { host: 'proxy', username: 'u', password: 5 } }) },
  ])
  assert.deepEqual([...new Set(broken.map(({ rule }) => rule))].sort(), rules.filter((rule) => rule !== 'rootPassword').sort())
  for (const dictionary of Object.values(dictionaries)) {
    for (const rule of rules) assert.ok(`problem.${rule}` in dictionary, `problem.${rule}`)
    for (const field of fields) assert.ok(`field.${field}` in dictionary, `field.${field}`)
  }
})

test('every message the panel can show is a sentence of both languages', async () => {
  const messages = [
    messageOf(noticeOf('saved')), messageOf(noticeOf('copied', { name: 'nas-2' })), messageOf(noticeOf('invalid', { count: 2 })), messageOf(noticeOf('changed')),
    messageOf(noticeOf('tested', { output: 'uid=0(root)' })), messageOf(noticeOf('testFailed', { detail: 'cannot connect' })),
    messageOf(noticeOf('writeFailed', { detail: 'EPERM' })), messageOf(noticeOf('network')), messageOf(noticeOf('http', { status: 401 })),
    messageOf(noticeOf('saveNotJson')), messageOf(noticeOf('saveNoHosts')), messageOf(noticeOf('confirmReload')), messageOf(noticeOf('unreadable')),
    messageOf(noticeOf('removed', { name: 'nas' })), messageOf(noticeOf('removed', { name: '' })),
    messageOf(noticeOf('templateSaved', { name: 'ssh-hosts.example.json' })),
    messageOf(noticeOf('imported', { count: 2 })), messageOf(noticeOf('importedReplaced', { count: 3, replaced: 1 })),
    messageOf(noticeOf('importNotJson')), messageOf(noticeOf('importNoHosts')), messageOf(noticeOf('importNotObject', { name: 'nas' })),
    messageOf(noticeOf('importEmpty')), messageOf(noticeOf('importTooLarge')), messageOf(noticeOf('importUnreadable')),
    messageOf(noticeOf('exported', { count: 2, name: 'ssh-hosts.json' })), messageOf(noticeOf('exportInvalid')),
    messageOf(noticeOf('exportSaveFailed', { detail: 'QuotaExceededError' })),
    messageOf({ code: 'read-failed', detail: 'EACCES' }), messageOf({ code: 'template-failed', detail: 'ENOENT' }),
    messageOf(noticeOf('templateFailed', { detail: 'ENOENT' })), messageOf(noticeOf('templateSaveFailed', { detail: 'QuotaExceededError' })),
    messageOf({ code: 'network' }), messageOf({ code: 'http', status: 404 }),
  ]
  const keys = messages.map((message) => message.key)
  assert.deepEqual([...new Set(keys)].sort(), [
    'changed', 'confirmReload', 'copied', 'exportInvalid', 'exportSaveFailed', 'exported', 'http', 'importEmpty', 'importNoHosts', 'importNotJson', 'importNotObject', 'importTooLarge', 'importUnreadable',
    'imported', 'importedReplaced', 'invalid', 'loadFailed', 'network', 'removed', 'removedUntitled', 'saveNoHosts', 'saveNotJson', 'saved',
    'templateFailed', 'templateSaveFailed', 'templateSaved', 'testFailed', 'tested', 'unreadable', 'writeFailed',
  ])
  assert.deepEqual(messageOf(noticeOf('tested', { output: 'uid=0(root)' })), { key: 'tested', params: { output: 'uid=0(root)' } })
  assert.deepEqual(messageOf(noticeOf('testFailed', { detail: 'cannot connect' })), { key: 'testFailed', params: { detail: 'cannot connect' } })
  assert.deepEqual(messageOf(noticeOf('invalid', { count: 2 })), { key: 'invalid', params: { n: 2 } })
  assert.deepEqual(messageOf(noticeOf('imported', { count: 2 })), { key: 'imported', params: { n: 2 } })
  assert.deepEqual(messageOf(noticeOf('importedReplaced', { count: 3, replaced: 1 })), { key: 'importedReplaced', params: { n: 3, m: 1 } })
  assert.deepEqual(messageOf(noticeOf('exported', { count: 2, name: 'ssh-hosts.json' })), { key: 'exported', params: { n: 2, name: 'ssh-hosts.json' } })
  assert.deepEqual(messageOf(noticeOf('exportInvalid')), { key: 'exportInvalid', params: {} })
  assert.deepEqual(messageOf(noticeOf('exportSaveFailed', { detail: 'QuotaExceededError' })), { key: 'exportSaveFailed', params: { detail: 'QuotaExceededError' } })
  assert.deepEqual(messageOf({ code: 'template-failed', detail: 'ENOENT' }), { key: 'templateFailed', params: { detail: 'ENOENT' } })
  assert.deepEqual(messageOf(noticeOf('templateFailed', { detail: 'ENOENT' })), { key: 'templateFailed', params: { detail: 'ENOENT' } })
  assert.deepEqual(messageOf(noticeOf('templateSaveFailed', { detail: 'QuotaExceededError' })), { key: 'templateSaveFailed', params: { detail: 'QuotaExceededError' } })
  assert.deepEqual(messageOf({ code: 'read-failed', detail: 'EACCES' }), { key: 'loadFailed', params: { code: 'EACCES' } })
  // A refusal that carries no system code still has a sentence.
  assert.deepEqual(messageOf({ code: 'read-failed' }), { key: 'loadFailed', params: { code: 'read error' } })
  for (const dictionary of Object.values(dictionaries)) {
    for (const key of [...keys, 'count', 'countOne', 'dirty', 'loading', 'notJson', 'noHostsRecord', 'entryNotObject', 'file', 'fileMissing', 'suNote', 'title', 'retry', 'undo', 'reload', 'add', 'save', 'saveText', 'saving', 'template', 'import', 'export', 'keepEditing', 'discardReload', 'su', 'show', 'hide']) {
      assert.ok(key in dictionary, key)
    }
  }
  // Every key the panel names in its code is in both dictionaries, and every key of a dictionary is named somewhere.
  const directory = new URL('../', import.meta.url)
  const sources = await Promise.all((await readdir(directory)).filter((name) => CLIENT_SCRIPT.test(name)).map((name) => readFile(new URL(name, directory), 'utf8')))
  const source = sources.join('\n')
  const named = [...source.matchAll(/\bt\('([A-Za-z.]+)'/g)].map((match) => match[1])
  assert.ok(named.length > 20)
  for (const key of named) assert.ok(key in dictionaries.zh && key in dictionaries.en, key)
  for (const key of Object.keys(dictionaries.zh)) assert.ok(source.includes(`'${key}'`), `unused key ${key}`)
})

test('the form keeps an entry as text, and su is on only when the file has both root values', () => {
  assert.deepEqual(draftOf(ENTRY), {
    original: ENTRY, host: '10.0.0.5', port: '2222', username: 'ubuntu', password: 'login-secret',
    rootUsername: '', rootPassword: 'root-secret', su: true, suPromptPattern: '',
    fileTransfer: 'scp',
    proxyEnabled: false, proxyHost: '', proxyPort: '', proxyUsername: '', proxyPassword: '',
  })
  // Without a root password the session keeps the login account, exactly as the Host decides it.
  assert.equal(draftOf(VALID).su, false)
  assert.equal(draftOf({ ...VALID, rootPassword: ' ' }).su, false)
  assert.equal(draftOf({ ...VALID, rootUsername: '', rootPassword: 'root-secret' }).su, false)
  // A value the file writes another way is still shown, and the password is kept as written.
  assert.equal(draftOf({ host: 5, username: 'u', password: ' spaced ' }).host, '5')
  assert.equal(draftOf({ ...VALID, password: ' spaced ' }).password, ' spaced ')
  // An entry that is not an object gives an empty form rather than an error.
  assert.equal(draftOf('text').host, '')
  // The file transfer protocol defaults to scp; an explicit or invalid value is kept for the form and Host to see.
  assert.equal(draftOf({ ...ENTRY, fileTransfer: 'sftp' }).fileTransfer, 'sftp')
  assert.equal(draftOf({ ...ENTRY, fileTransfer: 'ftp' }).fileTransfer, 'ftp')
  assert.equal(draftOf({ ...ENTRY, fileTransfer: undefined }).fileTransfer, 'scp')
})

test('the entry written back keeps what the form does not edit in place, and leaves blank settings out', () => {
  // An entry as the example file writes it is written back unchanged.
  assert.deepEqual(entryOf(draft(ENTRY)), ENTRY)
  assert.deepEqual(entryOf(draft(VALID)), VALID)
  // Unknown keys keep their value and their place, and a setting the form clears is left out.
  const custom = { note: 'kept', host: '10.0.0.5', username: 'ubuntu', password: 'secret', extra: 1, rootPassword: 'root-secret', suPromptPattern: 'Password:' }
  const edited = draft(custom)
  Object.assign(edited, { port: '22', rootUsername: 'admin', suPromptPattern: '  ' })
  assert.deepEqual(entryOf(edited), { note: 'kept', host: '10.0.0.5', username: 'ubuntu', password: 'secret', extra: 1, rootPassword: 'root-secret', port: 22, rootUsername: 'admin' })
  // Turning su off drops both root settings; a blank root user keeps the default one.
  assert.deepEqual(entryOf({ ...edited, su: false }), { note: 'kept', host: '10.0.0.5', port: 22, username: 'ubuntu', password: 'secret', extra: 1 })
  const blankUser = { ...edited, rootUsername: '  ' }
  assert.equal(entryOf(blankUser).rootUsername, undefined)
  assert.equal(entryOf(blankUser).rootPassword, 'root-secret')
  // A port that is not a whole number is sent as typed, for the Host to report.
  assert.equal(entryOf({ ...edited, port: '22.5' }).port, '22.5')
  // scp is the default and is left out; sftp and any other value are written for the Host to use or refuse.
  assert.equal(entryOf({ ...draft(ENTRY), fileTransfer: 'scp' }).fileTransfer, undefined)
  assert.equal(entryOf({ ...draft(ENTRY), fileTransfer: 'sftp' }).fileTransfer, 'sftp')
  assert.equal(entryOf({ ...draft(ENTRY), fileTransfer: 'ftp' }).fileTransfer, 'ftp')
  // A key the form does not edit is preserved while the transfer protocol is changed.
  assert.deepEqual(entryOf({ ...draft({ ...ENTRY, note: 'kept' }), fileTransfer: 'sftp' }), { ...ENTRY, note: 'kept', fileTransfer: 'sftp' })
  assert.deepEqual(payloadOf([draft(VALID), draft(ENTRY, 'nas-2', 'host-1')]), { entries: [{ alias: 'nas', entry: VALID }, { alias: 'nas-2', entry: ENTRY }] })
  // Keys named like members of every object are copied as the file holds them.
  const tricky = draft(JSON.parse('{"host":"h","username":"u","password":"p","constructor":"x","toString":"y","__proto__":{"a":1}}'))
  const kept = entryOf(tricky)
  assert.deepEqual(Object.keys(kept), ['host', 'username', 'password', 'constructor', 'toString', '__proto__'])
  assert.equal(Object.hasOwn(kept, '__proto__'), true)
  assert.equal(Object.getPrototypeOf(kept), Object.prototype)
  assert.deepEqual(JSON.parse(JSON.stringify(payloadOf([tricky]).entries))[0].entry.__proto__, { a: 1 })
})

test('the form carries a SOCKS5 proxy and leaves the connection direct when it is turned off', () => {
  const t = (key) => key
  const proxied = { ...ENTRY, proxy: { type: 'socks5', host: '127.0.0.1', port: 7890, username: 'proxy-user', password: 'proxy-secret' } }
  const loaded = draft(proxied)
  assert.equal(loaded.proxyEnabled, true)
  assert.equal(loaded.proxyHost, '127.0.0.1')
  assert.equal(loaded.proxyPort, '7890')
  assert.equal(loaded.proxyUsername, 'proxy-user')
  assert.equal(loaded.proxyPassword, 'proxy-secret')
  assert.deepEqual(entryOf(loaded), proxied)
  // Turning the proxy off drops the whole setting, including a proxy the form could not show.
  assert.deepEqual(entryOf({ ...loaded, proxyEnabled: false }), ENTRY)
  // A proxy whose address is still blank is written, so the Host reports it instead of a direct connection.
  assert.deepEqual(entryOf({ ...loaded, proxyHost: '' }).proxy, {
    type: 'socks5', host: '', port: 7890, username: 'proxy-user', password: 'proxy-secret',
  })
  // A password without an account is still written, for the Host to refuse.
  assert.deepEqual(entryOf({ ...loaded, proxyUsername: '' }).proxy, {
    type: 'socks5', host: '127.0.0.1', port: 7890, password: 'proxy-secret',
  })
  // A key of the proxy the form does not show stays with the proxy.
  const custom = { ...proxied, proxy: { ...proxied.proxy, note: 'kept' } }
  assert.deepEqual(entryOf(draft(custom)).proxy, custom.proxy)
  // A blank port means the Host's default; a port that is not a whole number is sent as typed.
  assert.equal(entryOf({ ...loaded, proxyPort: '' }).proxy.port, undefined)
  assert.equal(entryOf({ ...loaded, proxyPort: '1080.5' }).proxy.port, '1080.5')
  // A proxy written by hand as something other than an object still opens the form, with empty fields.
  const malformed = draft({ ...VALID, proxy: 'socks5://127.0.0.1:1080' })
  assert.equal(malformed.proxyEnabled, true)
  assert.equal(malformed.proxyHost, '')
  // The summary names the hop but never the proxy or its account.
  assert.equal(summaryOfDraft(loaded, t), 'ubuntu@10.0.0.5:2222 · summaryScp · summaryProxy · summarySu')
  assert.equal(summaryOfDraft({ ...draft(VALID), proxyEnabled: true }, t), 'root@10.0.0.5 · summaryScp · summaryProxy')
  assert.equal(summaryOfDraft({ ...draft(VALID), fileTransfer: 'sftp' }, t), 'root@10.0.0.5 · summarySftp')
  assert.equal(summaryOfDraft({ ...draft(VALID), fileTransfer: 'bogus' }, t), 'root@10.0.0.5')
  // Turning the proxy off also drops the problems of fields that are no longer drawn.
  const shown = showing([{ alias: 'nas', entry: { ...VALID, proxy: { host: '' } } }])
  const wrong = { ...shown, problems: [{ key: 'host-0', field: 'proxyHost', rule: 'required' }, { key: 'host-0', field: 'host', rule: 'required' }] }
  assert.deepEqual(reduce(wrong, { type: 'edit', key: 'host-0', field: 'proxyEnabled', value: false }).problems, [{ key: 'host-0', field: 'host', rule: 'required' }])
})

test('the form knows whether it still shows the file', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }])
  assert.equal(loaded.status, 'ready')
  assert.equal(fingerprintOf(loaded.drafts), loaded.baseline)
  assert.equal(viewOf(loaded).dirty, false)
  // The form does not depend on how the file spells a value that means the same.
  assert.equal(viewOf(showing([{ alias: 'nas', entry: { ...VALID, rootPassword: '' } }])).dirty, false)
  const edited = reduce(loaded, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.6' })
  assert.equal(viewOf(edited).dirty, true)
  assert.equal(viewOf(reduce(edited, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.5' })).dirty, false)
  // A file the form cannot show is offered as text, with the reason and nothing to compare.
  for (const [error, key] of [[{ code: 'not-json' }, 'notJson'], [{ code: 'no-hosts-record' }, 'noHostsRecord'], [{ code: 'entry-not-object', alias: 'nas' }, 'entryNotObject']]) {
    const raw = viewOf(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error }) }))
    assert.equal(raw.raw, true)
    assert.equal(raw.reason.key, key)
    assert.equal(raw.canSaveText, false)
    assert.equal(raw.dirty, false)
  }
  const typed = reduce(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error: 'not-json' }) }), { type: 'text', text: '{"hosts":{}}' })
  assert.equal(viewOf(typed).canSaveText, true)
  // Text that was typed is an unsaved change, as much as a field that was edited.
  assert.equal(viewOf(typed).dirty, true)
  assert.deepEqual(viewOf(typed).dirtyMessage, { key: 'dirty', params: {} })
  assert.equal(viewOf(typed).canSave, false)
  assert.equal(viewOf(typed).undo, false)
  // A file that cannot be shown and has no text to edit is not offered for writing.
  assert.equal(viewOf(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: null, error: 'not-json' }) })).canSaveText, false)
})

test('a file that exists but cannot be read is a failure to read, not an empty editor', () => {
  const failed = reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: null, error: { code: 'read-failed', detail: 'EACCES' } }) })
  assert.equal(failed.status, 'failed')
  assert.deepEqual(viewOf(failed).failure, { key: 'loadFailed', params: { code: 'EACCES' } })
  assert.equal(viewOf(failed).raw, false)
})

test('what the panel shows follows from the state in every state it can be in', () => {
  const { zh } = dictionaries
  const say = (message) => zh[message.key].replace(/\{(\w+)\}/g, (_match, name) => String(message.params[name]))
  const loaded = showing([{ alias: 'nas', entry: VALID }, { alias: 'nas-2', entry: ENTRY }])
  const states = {
    reading: reduce(INITIAL, { type: 'reading' }),
    failed: reduce(INITIAL, { type: 'failed', failure: { ok: false, code: 'network' } }),
    empty: showing([]),
    missing: showing([], { exists: false }),
    loaded,
    edited: reduce(loaded, { type: 'edit', key: 'host-0', field: 'host', value: 'x' }),
    busy: reduce(loaded, { type: 'busy', busy: true }),
    added: reduce(loaded, { type: 'add' }),
    raw: reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error: 'not-json' }) }),
    ...Object.fromEntries(['saved', 'changed', 'invalid', 'removed', 'confirmReload', 'writeFailed', 'network', 'http', 'saveNotJson', 'saveNoHosts']
      .map((code) => [code, reduce(loaded, { type: 'notice', notice: noticeOf(code, { count: 1, name: 'nas', detail: 'EACCES', status: 500 }) })])),
  }
  for (const [name, state] of Object.entries(states)) {
    const view = viewOf(state)
    for (const message of [view.reason, view.failure, view.loading, view.dirtyMessage, view.notice?.message ?? null]) {
      if (message !== null && message !== undefined) assert.equal(typeof say(message), 'string', name)
    }
    if (view.count) assert.equal(typeof say(view.count), 'string')
  }
  assert.deepEqual(viewOf(states.reading), {
    status: 'loading', raw: false, dirty: false, canTemplate: false, canImport: false, canExport: false, canAdd: false, canCopy: false, canTest: false, canReload: false, canSave: false, canSaveText: false,
    file: null, reason: null, loading: { key: 'loading', params: {} }, failure: null, notice: null, undo: false, undoMessage: null, count: null, dirtyMessage: null,
  })
  // Reading again after a failure is possible only once something was shown.
  assert.equal(viewOf(states.failed).failure.key, 'network')
  assert.equal(viewOf(states.failed).canReload, false)
  assert.deepEqual(viewOf(states.empty).file, { path: 'hosts.json', missing: false })
  assert.deepEqual(viewOf(states.missing).file, { path: 'hosts.json', missing: true })
  assert.equal(viewOf(states.empty).count.key, 'count')
  assert.equal(viewOf(showing([{ alias: 'nas', entry: VALID }])).count.key, 'countOne')
  // Saving needs a change, and no problem the form can see; the Host checks the rest when the table arrives.
  assert.equal(viewOf(states.loaded).canSave, false)
  assert.equal(viewOf(states.edited).canSave, true)
  assert.equal(viewOf(states.busy).canSave, false)
  assert.equal(viewOf(states.busy).canAdd, false)
  // The template is offered whenever the page is not busy, even after the file itself could not be read.
  assert.equal(viewOf(states.loaded).canTemplate, true)
  assert.equal(viewOf(states.failed).canTemplate, true)
  assert.equal(viewOf(states.reading).canTemplate, false)
  assert.equal(viewOf(states.busy).canTemplate, false)
  // Importing needs the form; the raw editor has nowhere to put a host.
  assert.equal(viewOf(states.loaded).canImport, true)
  assert.equal(viewOf(states.raw).canImport, false)
  assert.equal(viewOf(states.busy).canImport, false)
  // Exporting writes the hosts the form shows; an empty form has nothing to export.
  assert.equal(viewOf(states.loaded).canExport, true)
  assert.equal(viewOf(states.empty).canExport, false)
  assert.equal(viewOf(states.raw).canExport, false)
  assert.equal(viewOf(states.busy).canExport, false)
  assert.equal(viewOf(states.failed).canExport, false)
  // Testing needs a host in the form, and is disabled for raw text or while busy.
  assert.equal(viewOf(states.loaded).canTest, true)
  assert.equal(viewOf(states.empty).canTest, true)
  assert.equal(viewOf(states.raw).canTest, false)
  assert.equal(viewOf(states.busy).canTest, false)
  assert.equal(viewOf(states.failed).canTest, false)
  assert.equal(viewOf(states.added).canSave, false)
  const resolved = reduce(states.added, { type: 'edit', key: 'new-0', field: 'rootPassword', value: 'secret' })
  assert.equal(viewOf(resolved).canSave, true)
  assert.equal(viewOf(reduce(resolved, { type: 'add' })).canSave, false)
})

test('a problem stays under its host and leaves the field that was corrected', () => {
  const snapshot = { hosts: [{ alias: 'nas', entry: VALID }, { alias: 'box', entry: { ...VALID, host: '', note: 1 } }], problems: [{ index: 1, field: 'host', rule: 'required' }] }
  const loaded = reduce(INITIAL, { type: 'loaded', snapshot })
  assert.deepEqual(loaded.problems, [{ key: 'host-1', field: 'host', rule: 'required' }])
  assert.equal(viewOf(loaded).dirty, false)
  // A refused table lists every problem; they replace the ones shown before, and the first gets the focus.
  const refused = reduce(loaded, {
    type: 'refused',
    answer: { ok: false, code: 'invalid', problems: [{ index: 0, field: 'password', rule: 'required' }, { index: 7, field: 'host', rule: 'required' }, { index: 1, field: 'host' }] },
  })
  assert.deepEqual(refused.problems, [{ key: 'host-0', field: 'password', rule: 'required' }])
  assert.deepEqual(refused.notice, { code: 'invalid', level: 'alert', auto: true, clearOn: 'edit', count: 3, detail: undefined, status: undefined })
  // The focus is asked for the control of the first problem.
  assert.deepEqual(refused.focus, { id: 'dsh-ssh-host-0-password' })
  assert.equal(reduce(refused, { type: 'edit', key: 'host-0', field: 'host', value: 'x' }).problems.length, 1)
  const corrected = reduce(refused, { type: 'edit', key: 'host-0', field: 'password', value: 'secret' })
  assert.deepEqual(corrected.problems, [])
  assert.equal(corrected.notice, null)
  // An entry that is not an object sends the focus to its alias.
  assert.equal(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'invalid', problems: [{ index: 0, field: 'entry', rule: 'object' }] } }).focus.id, 'dsh-ssh-host-0-alias')
  // A refusal that is not about the table leaves the focus alone.
  assert.equal(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'changed', status: 409 } }).focus, null)
  // Removing a host takes its problems with it.
  const removed = reduce(loaded, { type: 'remove', key: 'host-1' })
  assert.deepEqual(removed.problems, [])
  assert.equal(removed.drafts.length, 1)
  // A problem that names no host of the form is not shown.
  assert.deepEqual(keyProblems([{ index: 0, field: 'host', rule: 'required' }], []), [])
})

test('a host that asks for su without a root password is a problem only the form can see', () => {
  const asking = { ...draft(VALID), su: true }
  assert.deepEqual(localProblemsOf([draft(VALID), asking]), [{ key: 'host-0', field: 'rootPassword', rule: 'rootPassword' }])
  assert.deepEqual(localProblemsOf([{ ...asking, su: false }]), [])
  assert.deepEqual(localProblemsOf([{ ...asking, rootPassword: 'secret' }]), [])
  // A new host asks for su, so its root password is entered or su is turned off; it is the host the focus goes to.
  const added = reduce(showing([]), { type: 'add' })
  assert.equal(added.drafts[0].su, true)
  assert.equal(added.drafts[0].alias, '')
  assert.equal(added.drafts[0].key, 'new-0')
  assert.deepEqual(added.focus, { id: 'dsh-ssh-new-0-alias' })
  assert.equal(reduce(added, { type: 'add' }).drafts[1].key, 'new-1')
  assert.equal(localProblemsOf(added.drafts).length, 1)
})

test('a removed host can be put back until the file is saved', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }, { alias: 'box', entry: ENTRY }, { alias: 'vps', entry: VALID }])
  const removed = reduce(loaded, { type: 'remove', key: 'host-1' })
  assert.deepEqual(removed.drafts.map((host) => host.alias), ['nas', 'vps'])
  assert.deepEqual(removed.notice, { code: 'removed', level: 'status', clearOn: 'action', name: 'box' })
  assert.equal(viewOf(removed).undo, true)
  // The sentence that says what the way back restores travels with it, whatever else is shown.
  assert.deepEqual(viewOf(removed).undoMessage, { key: 'removed', params: { name: 'box' } })
  assert.equal(viewOf(removed).notice, null)
  // A save that fails does not take the way back with it.
  assert.equal(viewOf(reduce(removed, { type: 'refused', answer: { ok: false, code: 'write-failed', status: 500, detail: 'EPERM' } })).undo, true)
  assert.equal(viewOf(reduce(reduce(removed, { type: 'busy', busy: true }), { type: 'refused', answer: { ok: false, code: 'network' } })).undo, true)
  assert.equal(viewOf(reduce(removed, { type: 'busy', busy: true })).undo, false)
  assert.equal(reduce(removed, { type: 'undo', key: 'none' }).removed, null)
  assert.equal(viewOf(removed).dirty, true)
  // Typing in another host keeps the way back; another removal replaces it.
  assert.equal(reduce(removed, { type: 'edit', key: 'host-0', field: 'host', value: 'x' }).notice.code, 'removed')
  assert.equal(reduce(removed, { type: 'remove', key: 'host-2' }).notice.name, 'vps')
  const undone = reduce(removed, { type: 'undo' })
  assert.deepEqual(undone.drafts.map((host) => host.alias), ['nas', 'box', 'vps'])
  // The card of the host is back, and its alias takes the focus the way back held.
  assert.deepEqual(undone.focus, { id: 'dsh-ssh-host-1-alias' })
  assert.equal(undone.notice, null)
  assert.equal(viewOf(undone).dirty, false)
  // Adding a host, or saving, ends the way back.
  assert.equal(reduce(removed, { type: 'add' }).removed, null)
  // The button that removed the host is gone with its card: the focus moves to the way back.
  assert.deepEqual(removed.focus, { id: 'dsh-ssh-undo' })
  // A host without an alias is named without one.
  assert.equal(reduce(loaded, { type: 'remove', key: 'host-0' }).notice.name, 'nas')
  const nameless = reduce(loaded, { type: 'edit', key: 'host-0', field: 'alias', value: ' ' })
  assert.equal(messageOf(reduce(nameless, { type: 'remove', key: 'host-0' }).notice).key, 'removedUntitled')
})

test('a host is a card that shows its form only while it is edited', () => {
  /** The Chinese dictionary's key, so the test reads what the page says. */
  const t = (key) => key
  const loaded = showing([{ alias: 'nas', entry: VALID }, { alias: 'box', entry: ENTRY }])
  // Every card starts closed: the page lists the hosts instead of all of their fields.
  assert.equal(expandedOf(loaded, loaded.drafts[0], []), false)
  assert.equal(expandedOf(loaded, loaded.drafts[1], []), false)
  // The line under a closed card's alias says how the session reaches the host.
  assert.equal(summaryOfDraft(loaded.drafts[0], t), 'root@10.0.0.5 · summaryScp')
  assert.equal(summaryOfDraft(loaded.drafts[1], t), 'ubuntu@10.0.0.5:2222 · summaryScp · summarySu')
  assert.equal(summaryOfDraft({ ...loaded.drafts[0], host: '', username: '', su: false, fileTransfer: 'bogus' }, t), 'summaryEmpty')
  // Opening a card shows its form, and closing it hides the form without losing what was typed.
  const opened = reduce(loaded, { type: 'expand', key: 'host-0', open: true })
  assert.equal(expandedOf(opened, opened.drafts[0], []), true)
  assert.equal(expandedOf(opened, opened.drafts[1], []), false)
  // The focus follows the form in, and the way back out.
  assert.deepEqual(opened.focus, { id: 'dsh-ssh-host-0-alias' })
  const closed = reduce(opened, { type: 'expand', key: 'host-0', open: false })
  assert.equal(expandedOf(closed, closed.drafts[0], []), false)
  assert.deepEqual(closed.focus, { id: 'dsh-ssh-host-0-edit' })
  assert.equal(closed.drafts[0].alias, 'nas')
  // A host that was added, copied, imported, or put back opens at once, so its alias can be typed.
  const added = reduce(loaded, { type: 'add' })
  assert.equal(expandedOf(added, added.drafts[2], []), true)
  const copied = reduce(loaded, { type: 'copy', key: 'host-0', now: 0 })
  assert.equal(expandedOf(copied, copied.drafts[1], []), true)
  const undone = reduce(reduce(loaded, { type: 'remove', key: 'host-1' }), { type: 'undo' })
  assert.equal(expandedOf(undone, undone.drafts[1], []), true)
  const imported = reduce(showing([]), { type: 'import', entries: [{ alias: 'nas', entry: VALID }] })
  assert.equal(expandedOf(imported, imported.drafts[0], []), true)
  // A card with a problem stays open, so the field to correct is shown; the way to close it is left out.
  const refused = reduce(loaded, { type: 'refused', answer: { ok: false, code: 'invalid', problems: [{ index: 1, field: 'host', rule: 'required' }] } })
  assert.equal(expandedOf(refused, refused.drafts[1], refused.problems.filter((problem) => problem.key === 'host-1')), true)
  // A problem only the form sees keeps its card open too.
  const asking = { ...draft(VALID), su: true }
  assert.equal(expandedOf(loaded, asking, localProblemsOf([asking])), true)
})

test('an expanded host groups its fields into sections and hides inactive proxy and su panels', () => {
  const proxied = { ...ENTRY, proxy: { type: 'socks5', host: '127.0.0.1', port: 1080 } }
  let prepared = showing([{ alias: 'nas', entry: VALID }, { alias: 'box', entry: proxied }])
  prepared = reduce(prepared, { type: 'expand', key: 'host-0', open: true })
  prepared = reduce(prepared, { type: 'expand', key: 'host-1', open: true })
  const fakeReact = {
    createElement: (type, props, ...children) => {
      const element = { type, props: { ...props, children } }
      return typeof type === 'function' ? type({ ...props, children }) : element
    },
    useState: (initial) => [initial, () => {}],
    useReducer: () => [prepared, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
  }
  const { HostsEditor } = chunk('client.hosts-page.js', fakeReact)
  const never = () => Promise.resolve()
  const tree = HostsEditor({ t: (key) => key, load: never, save: never, saveText: never, template: never, test: never, trust: never })
  const nodes = []
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node === null || typeof node !== 'object') return
    nodes.push(node)
    if (node.props?.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  const sections = nodes.filter((node) => node?.type === 'section' && node.props.className === 'dsh-ssh-section')
  assert.equal(sections.length, 8)
  assert.deepEqual(nodes.filter((node) => node?.type === 'h3').map((node) => node.props.children[0]), [
    'sectionConnection', 'fileTransfer', 'sectionConnection', 'fileTransfer',
  ])
  const inputs = new Map(nodes.filter((node) => node?.type === 'input' && node.props.id !== undefined).map((node) => [node.props.id, node]))
  for (const field of ['rootUsername', 'rootPassword', 'suPromptPattern', 'proxyHost', 'proxyPort', 'proxyUsername', 'proxyPassword']) {
    assert.equal(inputs.has(`dsh-ssh-host-0-${field}`), false, field)
  }
  for (const field of ['alias', 'host', 'port', 'username', 'password', 'proxy', 'su']) {
    assert.equal(inputs.has(`dsh-ssh-host-0-${field}`), true, field)
  }
  for (const field of ['proxyHost', 'proxyPort', 'proxyUsername', 'proxyPassword', 'rootUsername', 'rootPassword', 'suPromptPattern']) {
    assert.equal(inputs.has(`dsh-ssh-host-1-${field}`), true, field)
  }
})

test('a host is copied with every setting of its host and a name that no other host has', () => {
  const now = new Date(2026, 11, 10, 11, 33, 22).getTime()
  assert.equal(copyName('nas', now), 'nas-20261210-113322')
  // Without a name to go by the copy is called a host; a name that exists already gets a number.
  assert.equal(copyName('  ', now), 'host-20261210-113322')
  assert.equal(copyName('nas-', now), 'nas-20261210-113322')
  assert.equal(copyName('nas', now, ['nas-20261210-113322']), 'nas-20261210-113322-2')
  assert.equal(copyName('nas', now, ['nas-20261210-113322', 'nas-20261210-113322-2']), 'nas-20261210-113322-3')
  // A long name is cut to what a host entry may have, with the time kept and the base giving way; a copy
  // without a time is named after the moment.
  const long = 'n'.repeat(64)
  assert.equal(copyName(long, now), `${'n'.repeat(48)}-20261210-113322`)
  // The second copy of a long name is told apart without cutting the time, and without taking long.
  const first = copyName(long, now)
  assert.equal(copyName(long, now, [first, long]), `${'n'.repeat(46)}-20261210-113322-2`)
  assert.match(copyName('nas'), /^nas-\d{8}-\d{6}$/)
  // A copy of a copy takes the new time in the place of the old one; a name that merely ends in digits is kept.
  assert.equal(copyName('nas-20261210-113322', now + 39_000), 'nas-20261210-113401')
  assert.equal(copyName('nas-20260101', now), 'nas-20260101-20261210-113322')

  const loaded = showing([{ alias: 'nas', entry: ENTRY }, { alias: 'vps', entry: VALID }])
  const copied = reduce(loaded, { type: 'copy', key: 'host-0', now })
  // The copy follows its host, with the settings of that host.
  assert.deepEqual(copied.drafts.map((host) => host.alias), ['nas', 'nas-20261210-113322', 'vps'])
  const settingsOf = ({ key, alias, ...settings }) => settings
  assert.equal(copied.drafts[1].key, 'new-0')
  assert.deepEqual(settingsOf(copied.drafts[1]), settingsOf(copied.drafts[0]))
  assert.deepEqual(entryOf(copied.drafts[1]), ENTRY)
  assert.equal(viewOf(copied).dirty, true)
  assert.equal(viewOf(copied).canSave, true)
  // The copy is the host whose name is edited next, and the message says what it was called.
  assert.deepEqual(copied.focus, { id: 'dsh-ssh-new-0-alias' })
  assert.deepEqual(copied.notice, { code: 'copied', level: 'status', auto: true, clearOn: 'edit', name: 'nas-20261210-113322' })
  assert.deepEqual(viewOf(copied).notice.message, { key: 'copied', params: { name: 'nas-20261210-113322' } })
  // A copy of the copy, made in the same second, does not take the name of the first.
  const again = reduce(copied, { type: 'copy', key: 'new-0', now })
  assert.deepEqual(again.drafts.map((host) => host.alias), ['nas', 'nas-20261210-113322', 'nas-20261210-113322-2', 'vps'])
  assert.deepEqual(again.focus, { id: 'dsh-ssh-new-1-alias' })
  // A host that is not in the form is not copied.
  assert.equal(reduce(loaded, { type: 'copy', key: 'none', now }), loaded)
  // Copying ends the way back to a removed host, as adding does.
  const afterCopy = reduce(reduce(loaded, { type: 'remove', key: 'host-1' }), { type: 'copy', key: 'host-0', now })
  assert.equal(afterCopy.removed, null)
  assert.equal(afterCopy.notice.code, 'copied')
  assert.equal(viewOf(afterCopy).undo, false)
  assert.equal(viewOf(loaded).canCopy, true)
  assert.equal(viewOf(reduce(loaded, { type: 'busy', busy: true })).canCopy, false)
  // A host with the longest name there is can be copied twice. Each copy follows its host, so the second
  // comes between the host and the first, and both keep their time stamps.
  const once = reduce(showing([{ alias: 'n'.repeat(64), entry: VALID }]), { type: 'copy', key: 'host-0', now })
  assert.deepEqual(reduce(once, { type: 'copy', key: 'host-0', now }).drafts.map((host) => host.alias), [
    'n'.repeat(64), `${'n'.repeat(46)}-20261210-113322-2`, `${'n'.repeat(48)}-20261210-113322`,
  ])
})

test('a host file is read as the hosts to import, and a file that is not one says why', () => {
  const hosts = { nas: VALID, vps: ENTRY }
  const text = JSON.stringify({ _comment: 'not a host', hosts })
  assert.deepEqual(importedOf(text), { ok: true, entries: [{ alias: 'nas', entry: VALID }, { alias: 'vps', entry: ENTRY }] })
  // A byte order mark in front of the JSON is not part of it.
  assert.deepEqual(importedOf(`\uFEFF${text}`), importedOf(text))
  // A bare record is not a host file: the template shows the shape the Host reads.
  assert.deepEqual(importedOf(JSON.stringify(hosts)), { ok: false, code: 'importNoHosts' })
  for (const [bad, reason] of [
    ['{"hosts": [', { ok: false, code: 'importNotJson' }],
    ['[]', { ok: false, code: 'importNoHosts' }],
    ['{"hosts": []}', { ok: false, code: 'importNoHosts' }],
    ['{"hosts": {}}', { ok: false, code: 'importEmpty' }],
    ['{"hosts": {"nas": "10.0.0.5"}}', { ok: false, code: 'importNotObject', name: 'nas' }],
  ]) {
    assert.deepEqual(importedOf(bad), reason)
  }
  // A file the Host could not be asked to save is not imported; anything that is not text is unreadable.
  assert.deepEqual(importedOf('x'.repeat(1_048_577)), { ok: false, code: 'importTooLarge' })
  assert.deepEqual(importedOf(null), { ok: false, code: 'importUnreadable' })
})

test('the hosts the form shows are written as the host file, with the keys the form does not show', () => {
  const snapshot = { text: '{\n  "_comment": "kept",\n  "hosts": { "old": { "host": "10.0.0.1" } }\n}\n' }
  const drafts = [draft(VALID), { ...draft(ENTRY, 'box', 'host-1'), host: '10.0.0.9' }]
  const text = exportTextOf(snapshot, drafts)
  // The hosts the form shows replace the file's table; every other key of the file stays as it is.
  assert.deepEqual(JSON.parse(text), { _comment: 'kept', hosts: { nas: VALID, box: { ...ENTRY, host: '10.0.0.9' } } })
  // The text is the file's own format: two-space indentation and a final newline.
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`)
  // A file that does not exist yet, or a byte order mark in front of the JSON, starts a new document.
  assert.deepEqual(JSON.parse(exportTextOf({ text: null }, [draft(VALID)])), { hosts: { nas: VALID } })
  assert.deepEqual(JSON.parse(exportTextOf(undefined, [draft(ENTRY)])), { hosts: { nas: ENTRY } })
  assert.deepEqual(JSON.parse(exportTextOf({ text: '\uFEFF{"hosts":{}}' }, [draft(ENTRY)])), { hosts: { nas: ENTRY } })
  // Aliases are the keys of the file: a blank one, or a repeated one, cannot be written without losing a host.
  assert.equal(exportTextOf(snapshot, [draft(VALID), draft(ENTRY, 'nas', 'host-1')]), null)
  assert.equal(exportTextOf(snapshot, [{ ...draft(VALID), alias: ' ' }]), null)
  // A key named like a member of every object is written as an entry of its own, as the form keeps it.
  const tricky = draft(JSON.parse('{"host":"h","username":"u","password":"p","__proto__":{"a":1}}'))
  const written = JSON.parse(exportTextOf({ text: null }, [tricky]))
  assert.equal(Object.hasOwn(written.hosts.nas, '__proto__'), true)
  assert.deepEqual(written.hosts.nas.__proto__, { a: 1 })
})

test('an import adds hosts and replaces the ones with the same alias, and waits for save', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }, { alias: 'router', entry: ENTRY }])
  // Problems were found for the hosts the file held; the replaced host's problem is no longer about it.
  loaded.problems = [{ key: 'host-0', field: 'host', rule: 'required' }, { key: 'host-1', field: 'port', rule: 'port' }]
  const imported = reduce(loaded, { type: 'import', entries: [
    { alias: 'nas', entry: { ...VALID, host: '10.0.0.9' } },
    { alias: 'vps', entry: ENTRY },
  ] })
  assert.deepEqual(imported.drafts.map((host) => host.alias), ['nas', 'router', 'vps'])
  assert.deepEqual(entryOf(imported.drafts[0]), { ...VALID, host: '10.0.0.9' })
  // The imported hosts take fresh keys, so their controls are drawn anew and can take the focus.
  assert.deepEqual(imported.drafts.map((host) => host.key), ['new-0', 'host-1', 'new-1'])
  assert.equal(imported.fresh, 2)
  assert.deepEqual(imported.problems, [{ key: 'host-1', field: 'port', rule: 'port' }])
  assert.deepEqual(imported.notice, { code: 'importedReplaced', level: 'status', auto: true, clearOn: 'action', count: 2, replaced: 1 })
  assert.equal(viewOf(imported).dirty, true)
  assert.deepEqual(imported.focus, { id: 'dsh-ssh-new-0-alias' })
  assert.equal(imported.removed, null)
  // Hosts that the form did not hold are added, and an import that replaces nothing says so.
  const added = reduce(showing([]), { type: 'import', entries: [{ alias: 'nas', entry: VALID }] })
  assert.deepEqual(added.drafts.map((host) => host.alias), ['nas'])
  assert.deepEqual(added.notice, { code: 'imported', level: 'status', auto: true, clearOn: 'action', count: 1, replaced: 0 })
  // A setting the form does not edit is kept, as it is for a host read from the file.
  const custom = reduce(showing([]), { type: 'import', entries: [{ alias: 'nas', entry: { ...VALID, note: 'kept' } }] })
  assert.deepEqual(entryOf(custom.drafts[0]), { ...VALID, note: 'kept' })
  // The raw editor and a state with nothing to import stay as they were.
  const raw = reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error: 'not-json' }) })
  assert.equal(reduce(raw, { type: 'import', entries: [{ alias: 'nas', entry: VALID }] }), raw)
  assert.equal(reduce(loaded, { type: 'import', entries: [] }), loaded)
})

test('the form goes through reading, showing, saving and failing without keeping what it should not', () => {
  const loaded = showing([{ alias: 'nas', entry: ENTRY }])
  const shown = reduce(loaded, { type: 'show', id: 'dsh-ssh-host-0-password' })
  assert.equal(shown.shown['dsh-ssh-host-0-password'], true)
  assert.equal(reduce(shown, { type: 'show', id: 'dsh-ssh-host-0-password' }).shown['dsh-ssh-host-0-password'], false)
  // Saving shows the file as the Host wrote it and hides what was revealed to type it.
  const saving = reduce(shown, { type: 'busy', busy: true })
  assert.equal(saving.busy, true)
  const saved = reduce(saving, { type: 'saved', snapshot: snapshotOf([{ alias: 'nas', entry: ENTRY }], { revision: 'b' }) })
  assert.equal(saved.busy, false)
  assert.equal(saved.snapshot.revision, 'b')
  assert.equal(viewOf(saved).dirty, false)
  assert.equal(saved.shown['dsh-ssh-host-0-password'], undefined)
  assert.deepEqual(saved.notice, { code: 'saved', level: 'status', auto: true, clearOn: 'edit' })
  assert.equal(reduce(saved, { type: 'notice', notice: null }).notice, null)
  // Reading again starts over; a file that cannot be read is a failure with its reason.
  const reading = reduce(saved, { type: 'reading' })
  assert.equal(reading.status, 'loading')
  assert.deepEqual(reading.drafts, [])
  const failed = reduce(reading, { type: 'failed', failure: { ok: false, code: 'read-failed', detail: 'EACCES' } })
  assert.equal(failed.status, 'failed')
  assert.deepEqual(failed.failure, { ok: false, code: 'read-failed', detail: 'EACCES' })
  assert.deepEqual(viewOf(failed).failure, { key: 'loadFailed', params: { code: 'EACCES' } })
  assert.deepEqual(viewOf(reduce(reading, { type: 'failed', failure: { ok: false, code: 'http', status: 404 } })).failure, { key: 'http', params: { status: 404 } })
  // The raw editor keeps the text as typed.
  const raw = reduce(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error: 'not-json' }) }), { type: 'text', text: '{"hosts":{}}' })
  assert.equal(raw.rawText, '{"hosts":{}}')
})

test('a refusal explains itself, and one about the file stays until the next action', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }])
  const changed = reduce(loaded, { type: 'refused', answer: { ok: false, code: 'changed', status: 409 } })
  assert.deepEqual(changed.notice, { code: 'changed', level: 'alert', clearOn: 'action', count: 0, detail: undefined, status: 409 })
  assert.equal(changed.busy, false)
  assert.equal(viewOf(changed).notice.message.key, 'changed')
  // Typing does not explain the change away; saving again brings the same answer.
  assert.equal(reduce(changed, { type: 'edit', key: 'host-0', field: 'host', value: 'x' }).notice.code, 'changed')
  assert.equal(reduce(changed, { type: 'add' }).notice, null)
  const written = reduce(loaded, { type: 'refused', answer: { ok: false, code: 'write-failed', status: 500, detail: 'EPERM' } })
  assert.equal(viewOf(written).notice.message.key, 'writeFailed')
  assert.equal(viewOf(written).notice.message.params.detail, 'EPERM')
  assert.equal(viewOf(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'network' } })).notice.message.key, 'network')
  const refused = reduce(loaded, { type: 'refused', answer: { ok: false, code: 'http', status: 401 } })
  assert.deepEqual(viewOf(refused).notice.message, { key: 'http', params: { status: 401 } })
  // The raw editor's own refusals are told apart from the reason it is shown.
  assert.deepEqual(viewOf(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'not-json', status: 422 } })).notice.message, { key: 'saveNotJson', params: {} })
  assert.deepEqual(viewOf(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'no-hosts-record', status: 422 } })).notice.message, { key: 'saveNoHosts', params: {} })
  // A refused write that is not about the table keeps the problems already shown.
  assert.deepEqual(refused.problems, loaded.problems)
  // In the raw editor, typing keeps the message about the file, as it does in the form, but answers the
  // message about the text that was just replaced.
  const raw = reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { text: '{', error: 'not-json' }) })
  const typedOver = (answer) => reduce(reduce(raw, { type: 'refused', answer }), { type: 'text', text: '{"hosts":{}}' }).notice
  assert.equal(typedOver({ ok: false, code: 'changed', status: 409 }).code, 'changed')
  assert.equal(typedOver({ ok: false, code: 'not-json', status: 422 }), null)
  assert.equal(typedOver({ ok: false, code: 'no-hosts-record', status: 422 }), null)
  assert.equal(typedOver({ ok: false, code: 'unreadable' }).code, 'unreadable')
  // A refusal the panel does not know is reported as one from DSH.
  assert.deepEqual(viewOf(reduce(loaded, { type: 'refused', answer: { ok: false, code: 'too-large', status: 413 } })).notice.message, { key: 'http', params: { status: 413 } })
})

test('reloading a form with unsaved changes asks first', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }])
  const edited = reduce(loaded, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.6' })
  const asked = reduce(edited, { type: 'askReload' })
  assert.equal(viewOf(asked).notice.confirm, true)
  assert.equal(viewOf(asked).notice.message.key, 'confirmReload')
  // The question is answered by going back to the form, and is not asked outside a shown file.
  assert.equal(reduce(asked, { type: 'notice', notice: null }).notice, null)
  assert.equal(reduce(asked, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.7' }).notice, null)
  assert.equal(reduce(INITIAL, { type: 'askReload' }).status, 'loading')
  // The safe answer receives the focus when the question appears, and the control that asked gets it back.
  assert.deepEqual(asked.focus, { id: 'dsh-ssh-keep' })
  const resumed = reduce(asked, { type: 'resume' })
  assert.equal(resumed.notice, null)
  assert.equal(viewOf(resumed).dirty, true)
  assert.deepEqual(resumed.focus, { id: 'dsh-ssh-reload' })
  // A request is spent once it is carried out, so it cannot move the focus again later.
  assert.equal(reduce(resumed, { type: 'focused' }).focus, null)
  assert.equal(reduce(showing([]), { type: 'focused' }).focus, null)
  // After a reload the focus returns to the control that asked for it, or to the one that offers to try again.
  const focus = { ready: 'dsh-ssh-reload', failed: 'dsh-ssh-retry' }
  assert.equal(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf([]), focus }).focus.id, 'dsh-ssh-reload')
  assert.equal(reduce(INITIAL, { type: 'failed', failure: { ok: false, code: 'network' }, focus }).focus.id, 'dsh-ssh-retry')
  assert.equal(reduce(INITIAL, { type: 'loaded', snapshot: snapshotOf(null, { error: { code: 'read-failed' } }), focus }).focus.id, 'dsh-ssh-retry')
  // Reading the file when the panel opens takes the focus nowhere.
  assert.equal(showing([]).focus, null)
  assert.equal(reduce(INITIAL, { type: 'failed', failure: { ok: false, code: 'network' } }).focus, null)
  // A removed host is kept through the question.
  const removed = reduce(loaded, { type: 'remove', key: 'host-0' })
  assert.equal(reduce(reduce(removed, { type: 'askReload' }), { type: 'notice', notice: null }).removed.draft.alias, 'nas')
})

test('a Host route is called with the browser credential, and its refusals are told apart', async () => {
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async (route, init) => {
    requests.push({ route, init })
    return new Response(JSON.stringify(init.body === undefined ? { hosts: [] } : { error: 'invalid', problems: [{ index: 0, field: 'host', rule: 'required' }] }), {
      status: init.body === undefined ? 200 : 422, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    assert.deepEqual(await call('api/ssh-session.hosts'), { ok: true, value: { hosts: [] } })
    assert.deepEqual(await call('api/ssh-session.hosts', { entries: [] }), {
      ok: false, code: 'invalid', status: 422, detail: undefined, problems: [{ index: 0, field: 'host', rule: 'required' }],
    })
    assert.equal(requests[0].init.method, 'GET')
    assert.equal(requests[0].init.credentials, 'same-origin')
    assert.equal(requests[1].init.method, 'POST')
    assert.equal(requests[1].init.headers['content-type'], 'application/json')
    assert.equal(requests[1].init.body, '{"entries":[]}')
    // Every request gives up after a while, so the panel cannot wait forever.
    assert.ok(requests[1].init.signal instanceof AbortSignal)
    globalThis.fetch = async () => new Response('not json', { status: 500 })
    assert.deepEqual(await call('api/ssh-session.hosts'), { ok: false, code: 'http', status: 500, detail: undefined, problems: undefined })
    // An answer that is not the file is a failure, whatever its status.
    globalThis.fetch = async () => new Response('<html></html>', { status: 200 })
    assert.deepEqual(await call('api/ssh-session.hosts'), { ok: false, code: 'unreadable' })
    globalThis.fetch = async () => {
      throw new TypeError('offline')
    }
    assert.deepEqual(await call('api/ssh-session.hosts'), { ok: false, code: 'network' })
  } finally {
    globalThis.fetch = original
  }
})

test('the Test button reports the id line, the failure, or the fields the Host rejected', () => {
  const loaded = showing([{ alias: 'nas', entry: VALID }, { alias: 'box', entry: ENTRY }])
  const started = reduce(loaded, { type: 'testStart', key: 'host-0' })
  assert.equal(started.testing['host-0'], true)
  assert.equal(started.notice, null)
  // Only the tested card is marked; starting the other one keeps the first mark.
  assert.equal(reduce(started, { type: 'testStart', key: 'host-1' }).testing['host-0'], true)

  const passed = reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: true, value: { output: 'uid=0(root) gid=0(root)' } } })
  assert.deepEqual(passed.testing, {})
  assert.deepEqual(passed.notice, { code: 'tested', level: 'status', clearOn: 'edit', output: 'uid=0(root) gid=0(root)' })
  assert.deepEqual(viewOf(passed).notice, {
    level: 'status', auto: false, confirm: false,
    message: { key: 'tested', params: { output: 'uid=0(root) gid=0(root)' } },
  })
  // The report disappears on the next edit, and a new test clears it as well.
  assert.equal(reduce(passed, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.9' }).notice, null)
  assert.equal(reduce(passed, { type: 'testStart', key: 'host-0' }).notice, null)
  // An answer without an output line still reports an empty output rather than failing.
  assert.equal(reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: true, value: {} } }).notice.output, '')

  const failed = reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: false, code: 'test-failed', detail: 'the host rejected the login account or password' } })
  assert.deepEqual(failed.testing, {})
  assert.deepEqual(failed.notice, { code: 'testFailed', level: 'alert', clearOn: 'edit', detail: 'the host rejected the login account or password', status: undefined })
  assert.deepEqual(viewOf(failed).notice.message, { key: 'testFailed', params: { detail: 'the host rejected the login account or password' } })
  // A failure without a detail names its code, and the other route refusals keep their own wording.
  assert.equal(viewOf(reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: false, code: 'network' } })).notice.message.key, 'network')
  assert.deepEqual(viewOf(reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: false, code: 'http', status: 502 } })).notice.message, { key: 'http', params: { status: 502 } })
  assert.equal(viewOf(reduce(started, { type: 'testDone', key: 'host-0', answer: { ok: false, code: 'unreadable' } })).notice.message.key, 'unreadable')

  // An invalid draft keeps the Host's problems under the tested card's fields.
  const invalid = reduce(started, {
    type: 'testDone',
    key: 'host-0',
    answer: { ok: false, code: 'invalid', problems: [{ field: 'host', rule: 'required' }, { field: 'proxyPort', rule: 'port' }, { not: 'a problem' }] },
  })
  assert.deepEqual(invalid.testing, {})
  assert.deepEqual(invalid.problems, [
    { key: 'host-0', field: 'host', rule: 'required' },
    { key: 'host-0', field: 'proxyPort', rule: 'port' },
  ])
  assert.equal(invalid.notice.code, 'invalid')
  assert.equal(invalid.notice.count, 2)
  // A host removed while its test runs gets no notice; its testing mark is cleared.
  const removed = reduce(started, { type: 'remove', key: 'host-0' })
  const late = reduce(removed, { type: 'testDone', key: 'host-0', answer: { ok: true, value: { output: 'uid=0(root)' } } })
  assert.deepEqual(late.testing, {})
  assert.equal(late.notice, removed.notice)
})

test('a changed host key is reported with both fingerprints and trusting it is a separate confirmation', () => {
  const loaded = showing([{ alias: 'nas', entry: ENTRY }])
  const started = reduce(loaded, { type: 'testStart', key: 'host-0' })
  const entry = entryOf(loaded.drafts[0])
  const answer = {
    ok: false,
    code: 'host-key-changed',
    status: 422,
    detail: 'the host key is not trusted',
    hostKey: { previous: 'SHA256:old', presented: 'SHA256:new' },
  }
  const changed = reduce(started, { type: 'testDone', key: 'host-0', answer, entry })
  assert.deepEqual(changed.testing, {})
  assert.equal(changed.notice.code, 'hostKeyChanged')
  assert.deepEqual(changed.notice.hostKey, { previous: 'SHA256:old', presented: 'SHA256:new' })
  assert.deepEqual(changed.notice.entry, entry)
  assert.equal(viewOf(changed).notice.trust, true)
  assert.equal(viewOf(changed).notice.confirm, false)
  assert.deepEqual(viewOf(changed).notice.message, {
    key: 'hostKeyChanged', params: { previous: 'SHA256:old', presented: 'SHA256:new' },
  })
  // The confirmation prompt is cleared by any edit, like every other test report.
  assert.equal(reduce(changed, { type: 'edit', key: 'host-0', field: 'host', value: '10.0.0.6' }).notice, null)

  const trusting = reduce(changed, { type: 'trustStart' })
  assert.equal(trusting.trusting, true)
  assert.equal(trusting.notice.code, 'hostKeyChanged')
  const trusted = reduce(trusting, { type: 'trustDone', answer: { ok: true, value: { fingerprint: 'SHA256:new' } } })
  assert.equal(trusted.trusting, false)
  assert.equal(trusted.notice.code, 'hostKeyTrusted')
  assert.deepEqual(viewOf(trusted).notice.message, { key: 'hostKeyTrusted', params: { fingerprint: 'SHA256:new' } })
  const conflict = reduce(trusting, { type: 'trustDone', answer: { ok: false, code: 'host-key-conflict', status: 409 } })
  assert.equal(conflict.trusting, false)
  assert.equal(conflict.notice.code, 'hostKeyConflict')
  assert.equal(viewOf(conflict).notice.message.key, 'hostKeyConflict')
  const writeFailed = reduce(trusting, { type: 'trustDone', answer: { ok: false, code: 'write-failed', status: 500, detail: 'EACCES' } })
  assert.deepEqual(viewOf(writeFailed).notice.message, { key: 'hostKeyWriteFailed', params: { detail: 'EACCES' } })

  // A strict policy reports an unknown key with a null previous fingerprint and the same confirmation.
  const unknown = reduce(started, {
    type: 'testDone',
    key: 'host-0',
    answer: { ok: false, code: 'host-key-unknown', status: 422, detail: 'unknown', hostKey: { previous: null, presented: 'SHA256:new' } },
    entry,
  })
  assert.equal(viewOf(unknown).notice.trust, true)
  assert.deepEqual(viewOf(unknown).notice.message, { key: 'hostKeyUnknown', params: { presented: 'SHA256:new' } })
})

test('the data cleanup words the directory, its size and a refusal for the dialog', () => {
  const { formatBytes, summaryOf, failureText } = chunk('client.settings.js')
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(12 * 1024 * 1024), '12 MB')
  assert.equal(formatBytes(Number.NaN), '0 B')

  const said = []
  /** A translator that records the sentence it was asked for. */
  const t = (key, params) => {
    said.push([key, params])
    return key
  }
  assert.equal(summaryOf({ exists: false }, t), 'dataEmpty')
  assert.equal(summaryOf(undefined, t), 'dataEmpty')
  assert.equal(summaryOf({ exists: true, fileCount: 1, totalBytes: 2048 }, t), 'dataSummaryOne')
  assert.deepEqual(said.at(-1), ['dataSummaryOne', { n: 1, size: '2.0 KB' }])
  assert.equal(summaryOf({ exists: true, fileCount: 3, totalBytes: 10 }, t), 'dataSummary')
  assert.deepEqual(said.at(-1), ['dataSummary', { n: 3, size: '10 B' }])

  assert.equal(failureText({ code: 'network' }, t), 'dataNetwork')
  assert.equal(failureText({ code: 'unreadable' }, t), 'dataUnreadable')
  assert.equal(failureText({ code: 'not-a-directory' }, t), 'dataNotDirectory')
  assert.equal(failureText({ code: 'unsafe-directory' }, t), 'dataUnsafe')
  assert.equal(failureText({ code: 'confirmation-required' }, t), 'dataNotConfirmed')
  assert.equal(failureText({ code: 'delete-failed' }, t), 'dataFailed')
  assert.deepEqual(said.at(-1), ['dataFailed', { code: 'delete-failed' }])
})

test('the Settings tab contains the data cleanup control below the auto-trust switch', () => {
  const hooks = []
  const fakeReact = {
    createElement: (type, props, ...children) => {
      const element = { type, props: { ...props, children } }
      return typeof type === 'function' ? type({ ...props, children }) : element
    },
    useState: (initial) => [initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: (effect) => { hooks.push(effect) },
  }
  // Just enough React to call the component as the page would; the browser supplies the real one.
  const { PluginSettings } = chunk('client.settings.js', fakeReact)
  const useAutoTrust = (select) => select({ status: 'ready', value: { autoTrustHostKey: false }, writable: true })
  const tree = PluginSettings({ t: (key) => key, useAutoTrust, setAutoTrust: () => Promise.resolve(true) })
  const nodes = []
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node === null || typeof node !== 'object') return
    nodes.push(node)
    if (node.props?.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  const trigger = nodes.find((node) => node?.props?.className === 'dsh-ssh-dataTrigger')
  assert.ok(trigger)
  assert.equal(trigger.type, 'button')
  assert.deepEqual(trigger.props.children, ['dataAction'])
  assert.equal(trigger.props['aria-haspopup'], 'dialog')
  assert.equal(trigger.props.onClick instanceof Function, true)
  // No click has happened in this call, so the dialog stays closed; the effects are there for when one does.
  assert.equal(nodes.some((node) => node?.props?.className === 'dsh-ssh-dataBackdrop'), false)
  assert.equal(hooks.length, 3)
})

test('the Settings tab numeric fields convert between their displayed unit and the stored value', () => {
  const { scaledTextOf, scaledValueOf } = chunk('client.settings.js')
  assert.equal(scaledTextOf(196_608, 1024), '192')
  assert.equal(scaledTextOf(20_000, 1_000), '20')
  assert.equal(scaledTextOf(30_000, 1_000), '30')
  assert.equal(scaledTextOf(600_000, 1_000), '600')
  assert.equal(scaledTextOf(1_234, 1_000), '1.234')
  assert.equal(scaledValueOf('192', 1024), 196_608)
  assert.equal(scaledValueOf('20', 1_000), 20_000)
  assert.equal(scaledValueOf('0.5', 1_000), 500)
  assert.equal(scaledValueOf('1.5', 1_000), 1_500)
  assert.equal(scaledValueOf('0.0009765625', 1024), 1)
  assert.equal(scaledValueOf('160', 1), 160)
  assert.equal(scaledValueOf(String(Number.MAX_SAFE_INTEGER), 1), Number.MAX_SAFE_INTEGER)
  for (const text of ['', ' ', '0', '-1', 'abc', '1e3']) {
    assert.equal(scaledValueOf(text, 1_000), undefined, JSON.stringify(text))
  }
  for (const text of ['1.5', '0.5']) assert.equal(scaledValueOf(text, 1), undefined, text)
  assert.equal(scaledValueOf('0.0001', 1_000), undefined)
  assert.equal(scaledValueOf(String(Number.MAX_SAFE_INTEGER), 1_000), undefined)
})

test('the Settings tab shows the read-size, timeout and terminal-size fields with their live values', () => {
  const fakeReact = {
    createElement: (type, props, ...children) => {
      const element = { type, props: { ...props, children } }
      return typeof type === 'function' ? type({ ...props, children }) : element
    },
    useState: (initial) => [initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
  }
  const { PluginSettings } = chunk('client.settings.js', fakeReact)
  const formValue = {
    autoTrustHostKey: false,
    maxReadBytes: 196_608,
    connectTimeoutMs: 20_000,
    suPromptTimeoutMs: 30_000,
    transferTimeoutMs: 600_000,
    cols: 160,
    rows: 40,
  }
  const useAutoTrust = (select) => select({ status: 'ready', value: formValue, writable: true })
  const tree = PluginSettings({
    t: (key) => key,
    useAutoTrust,
    setAutoTrust: () => Promise.resolve(true),
    setSetting: () => Promise.resolve(true),
  })
  const nodes = []
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node === null || typeof node !== 'object') return
    nodes.push(node)
    if (node.props?.children !== undefined) walk(node.props.children)
  }
  walk(tree)
  const groupTitles = nodes.filter((node) => node?.props?.className === 'dsh-ssh-settingsGroupTitle')
  assert.deepEqual(groupTitles.map((node) => node.props.children[0]), ['settingsReadSize', 'settingsTime', 'settingsTerminal'])
  const inputs = nodes.filter((node) => node?.props?.className === 'dsh-ssh-settingsNumber')
  assert.deepEqual(inputs.map((node) => node.props.value), ['192', '20', '30', '600', '160', '40'])
  assert.deepEqual(inputs.map((node) => node.props.inputMode), ['decimal', 'decimal', 'decimal', 'decimal', 'numeric', 'numeric'])
  const units = nodes.filter((node) => node?.props?.className === 'dsh-ssh-settingsUnit')
  assert.deepEqual(units.map((node) => node.props.children[0]), [
    'settingsUnitKb', 'settingsUnitSeconds', 'settingsUnitSeconds', 'settingsUnitSeconds', 'settingsUnitColumns', 'settingsUnitRows',
  ])
  for (const input of inputs) {
    assert.equal(input.type, 'input')
    assert.equal(input.props.disabled, false)
    assert.equal(input.props.onChange instanceof Function, true)
    assert.equal(input.props.onBlur instanceof Function, true)
  }
})
