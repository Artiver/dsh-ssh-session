/**
 * The editor's form arithmetic, separate from React so it can be checked
 * without a browser: the copy the form keeps of a host entry, the entry it
 * writes back to the file, the hosts a file imports and the form exports, the
 * problems of a host, and the name a copy of a host gets. The state that is
 * built on it is `client.hosts-model.js`.
 * @module dsh-ssh-session/client.hosts-form
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.hosts-form.js',
  deps: ['./client.shared.js'],
  factory(require) {
    const { isRecord } = require('./client.shared.js')

    /** Keys of a host entry the form edits. Any other key of an entry is written back as the file holds it. */
    const EDITED = ['host', 'port', 'username', 'password', 'rootUsername', 'rootPassword', 'suPromptPattern', 'fileTransfer', 'proxy']
    /** The most one imported file may carry: what the Host accepts for a table, so it could be saved. */
    const MAX_IMPORT_BYTES = 1_048_576

    /** @param text - JSON text. @returns the parsed value, or undefined when the text is not JSON. */
    function parseJson(text) {
      try {
        // A byte order mark, which some Windows editors put in front of UTF-8, is not part of the JSON.
        return JSON.parse(text.replace(/^\uFEFF/, ''))
      } catch {
        return undefined
      }
    }

    /**
     * The form's copy of one host entry. Every field is text, and a blank field
     * means the entry leaves that setting out.
     * @param original - the entry as the file holds it, which is also where its other keys stay.
     * @returns the fields of the entry; `su` tells whether the session switches to root.
     */
    function draftOf(original) {
      const entry = isRecord(original) ? original : {}
      const proxy = isRecord(entry.proxy) ? entry.proxy : undefined
      const text = (name) => entry[name] === undefined || entry[name] === null ? '' : String(entry[name])
      const proxyText = (name) => proxy === undefined || proxy[name] === undefined || proxy[name] === null ? '' : String(proxy[name])
      // The root user is blank when the file leaves it out: the field shows the default, and a blank value is left out again.
      const rootUsername = entry.rootUsername === undefined ? '' : text('rootUsername')
      const rootPassword = text('rootPassword')
      return {
        original: entry,
        host: text('host'),
        port: text('port'),
        username: text('username'),
        password: text('password'),
        rootUsername,
        rootPassword,
        // The rule the Host opens a session under: su runs when the root password is present and the root
        // user is the default or given.
        su: (entry.rootUsername === undefined || rootUsername.trim() !== '') && rootPassword.trim() !== '',
        suPromptPattern: text('suPromptPattern'),
        // scp is the default when the file leaves the setting out.
        fileTransfer: entry.fileTransfer === undefined ? 'scp' : text('fileTransfer'),
        // A proxy written as anything but an object is still shown, so the problem is not hidden behind a closed card.
        proxyEnabled: entry.proxy !== undefined,
        proxyHost: proxyText('host'),
        proxyPort: proxyText('port'),
        proxyUsername: proxyText('username'),
        proxyPassword: proxyText('password'),
      }
    }

    /** A new host asks for su, so a root password is entered unless su is turned off. */
    const blankDraft = () => ({ ...draftOf({}), su: true })

    /**
     * The form's key for a host that has no place in the file yet.
     * @param state - the editor's state.
     * @param offset - how many hosts were added before this one in the same action.
     * @returns a key no other host of the form has.
     */
    const freshKey = (state, offset = 0) => `new-${state.fresh + offset}`

    /**
     * Read a file the person chose as the hosts to import into the form. The
     * file is a host file, the shape the Host writes and the template shows: an
     * object whose `hosts` record maps aliases to entries. Nothing is checked
     * beyond that shape here; the form and the Host check the entries, as they do
     * for a host typed in or read from the file.
     * @param text - the file's content.
     * @returns `{ ok: true, entries }` with each alias and its entry as written,
     *   or `{ ok: false, code, name? }` naming why nothing can be imported.
     */
    function importedOf(text) {
      if (typeof text !== 'string') return { ok: false, code: 'importUnreadable' }
      if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) return { ok: false, code: 'importTooLarge' }
      const parsed = parseJson(text)
      if (parsed === undefined) return { ok: false, code: 'importNotJson' }
      if (!isRecord(parsed) || !isRecord(parsed.hosts)) return { ok: false, code: 'importNoHosts' }
      const entries = []
      for (const [alias, entry] of Object.entries(parsed.hosts)) {
        if (!isRecord(entry)) return { ok: false, code: 'importNotObject', name: alias }
        entries.push({ alias, entry })
      }
      if (entries.length === 0) return { ok: false, code: 'importEmpty' }
      return { ok: true, entries }
    }

    /**
     * Give an object a key of its own, whatever the key is named. A key such as
     * `__proto__` assigned the usual way would change the object instead.
     * @param object - the object.
     * @param key - the key.
     * @param value - its value.
     */
    function setKey(object, key, value) {
      Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true })
    }

    /**
     * The entry to write for one host. The keys the form does not edit keep
     * their value and their place; an edited setting that is blank is left out.
     * @param draft - one host as the form holds it.
     * @returns the entry of the host file.
     */
    function entryOf(draft) {
      const port = draft.port.trim()
      const rootUsername = draft.rootUsername.trim()
      const pattern = draft.suPromptPattern.trim()
      const values = { host: draft.host, username: draft.username, password: draft.password }
      // A port that is not a whole number stays text, so the Host reports it instead of the form guessing.
      if (port !== '') values.port = Number.isInteger(Number(port)) ? Number(port) : port
      if (draft.su) {
        if (rootUsername !== '') values.rootUsername = draft.rootUsername
        values.rootPassword = draft.rootPassword
      }
      if (pattern !== '') values.suPromptPattern = draft.suPromptPattern
      // scp is the default and is left out of the file; any other value is written for the Host to check.
      if (draft.fileTransfer !== 'scp') values.fileTransfer = draft.fileTransfer
      if (draft.proxyEnabled) {
        // The proxy is written even while its address is blank: the Host then reports the field
        // instead of the form silently saving a direct connection.
        const proxy = {}
        const previous = isRecord(draft.original) && isRecord(draft.original.proxy) ? draft.original.proxy : {}
        // A key of the proxy that the form does not edit stays where and as the file holds it.
        for (const key of Object.keys(previous)) {
          if (!['type', 'host', 'port', 'username', 'password'].includes(key)) setKey(proxy, key, previous[key])
        }
        setKey(proxy, 'type', 'socks5')
        setKey(proxy, 'host', draft.proxyHost)
        const proxyPort = draft.proxyPort.trim()
        if (proxyPort !== '') setKey(proxy, 'port', Number.isInteger(Number(proxyPort)) ? Number(proxyPort) : proxyPort)
        if (draft.proxyUsername.trim() !== '' || draft.proxyPassword !== '') {
          if (draft.proxyUsername.trim() !== '') setKey(proxy, 'username', draft.proxyUsername)
          setKey(proxy, 'password', draft.proxyPassword)
        }
        values.proxy = proxy
      }
      const original = isRecord(draft.original) ? draft.original : {}
      const entry = {}
      for (const key of Object.keys(original)) {
        // Only the form's own settings are compared and replaced; every other key is copied as it is.
        if (Object.hasOwn(values, key)) setKey(entry, key, values[key])
        else if (!EDITED.includes(key)) setKey(entry, key, original[key])
      }
      for (const key of Object.keys(values)) if (!Object.hasOwn(entry, key)) setKey(entry, key, values[key])
      return entry
    }

    /** @param drafts - the hosts as the form holds them. @returns the table the form submits. */
    const payloadOf = (drafts) => ({ entries: drafts.map((draft) => ({ alias: draft.alias, entry: entryOf(draft) })) })

    /** @param drafts - the hosts as the form holds them. @returns what separates an edited form from the file it shows. */
    const fingerprintOf = (drafts) => JSON.stringify(payloadOf(drafts).entries)

    /**
     * The host file with the hosts the form shows, as the panel would write it:
     * the same text for each entry a save would write, with the keys the form
     * does not show kept as the file holds them.
     * @param snapshot - the file the form was read from; a file that does not exist yet has no text.
     * @param drafts - the hosts as the form holds them.
     * @returns the file's complete text, or null when two hosts share an alias,
     *   which one key of the file cannot hold.
     */
    function exportTextOf(snapshot, drafts) {
      const aliases = drafts.map((draft) => draft.alias.trim())
      if (aliases.some((alias) => alias === '') || new Set(aliases).size !== aliases.length) return null
      let document = {}
      // The form shows a file that is JSON; anything else is exported as a new document.
      const parsed = typeof snapshot?.text === 'string' ? parseJson(snapshot.text) : undefined
      if (isRecord(parsed)) document = parsed
      const hosts = {}
      drafts.forEach((draft, index) => setKey(hosts, aliases[index], entryOf(draft)))
      document.hosts = hosts
      return `${JSON.stringify(document, null, 2)}\n`
    }

    /**
     * Key the problems of a refused table to the hosts they belong to, so each
     * stays under its host while other hosts are removed or added.
     * @param problems - the Host's problems, each naming its entry by position.
     * @param drafts - the hosts the table was submitted from.
     * @returns the problems, each naming its host by the form's own key.
     */
    function keyProblems(problems, drafts) {
      return problems.flatMap((problem) => {
        const draft = drafts[problem.index]
        if (!isRecord(problem) || draft === undefined || typeof problem.field !== 'string' || typeof problem.rule !== 'string') return []
        return [{ key: draft.key, field: problem.field, rule: problem.rule }]
      })
    }

    /**
     * Problems the form sees by itself. A blank root password is a valid way to
     * leave su out of a file, so only the form knows that su was asked for.
     * @param drafts - the hosts as the form holds them.
     * @returns one problem for each host that asks for su without a root password.
     */
    const localProblemsOf = (drafts) => drafts.flatMap((draft) => draft.su && draft.rootPassword.trim() === ''
      ? [{ key: draft.key, field: 'rootPassword', rule: 'rootPassword' }]
      : [])

    /**
     * Whether the card of a host shows its form. A card the person opened stays
     * open, and one with a problem is open too, so the field to correct is shown
     * rather than hidden behind a collapsed card.
     * @param state - the editor's state.
     * @param draft - the host whose card is asked about.
     * @param cardProblems - the problems of this host, from the Host and from the form itself.
     * @returns whether the card is expanded.
     */
    const expandedOf = (state, draft, cardProblems = []) => state.editing?.[draft.key] === true || cardProblems.length > 0

    /**
     * Key the problems by the host they belong to, so a card looks its own up
     * once instead of every field scanning the whole list.
     * @param problems - the problems the Host reported.
     * @param localProblems - the problems only the form sees, such as a missing root password.
     * @returns the problems of each host, by the form's key.
     */
    function problemsByKey(problems, localProblems = []) {
      const byKey = new Map()
      for (const problem of [...problems, ...localProblems]) {
        const list = byKey.get(problem.key)
        if (list === undefined) byKey.set(problem.key, [problem])
        else list.push(problem)
      }
      return byKey
    }

    /**
     * The line under a collapsed card's alias: the login address, whether it goes
     * through a proxy, and whether the session switches to root.
     * @param draft - the host as the form holds it.
     * @param t - the translator.
     * @returns the summary, or a note that the address is still blank.
     */
    function summaryOfDraft(draft, t) {
      const user = draft.username.trim()
      const host = draft.host.trim()
      const port = draft.port.trim()
      const address = host === '' ? '' : `${user === '' ? '' : `${user}@`}${host}${port === '' ? '' : `:${port}`}`
      const parts = [address]
      if (draft.fileTransfer === 'scp') parts.push(t('summaryScp'))
      else if (draft.fileTransfer === 'sftp') parts.push(t('summarySftp'))
      if (draft.proxyEnabled) parts.push(t('summaryProxy'))
      if (draft.su) parts.push(t('summarySu'))
      return parts.filter((part) => part !== '').join(' · ') || t('summaryEmpty')
    }

    /**
     * The alias of a copy of a host: the host's own alias and the time of the
     * copy, so that two hosts never share a name. A copy of a copy takes the
     * new time in the place of the old one. A name that exists already, because
     * two copies were made in the same second, gets a number instead.
     * @param alias - the alias of the host that is copied.
     * @param now - the time of the copy, in milliseconds since the epoch.
     * @param taken - the aliases the form holds already.
     * @returns an alias a host entry may have.
     */
    function copyName(alias, now, taken = []) {
      const time = new Date(Number.isFinite(now) ? now : Date.now())
      const pad = (value) => String(value).padStart(2, '0')
      const stamp = `${time.getFullYear()}${pad(time.getMonth() + 1)}${pad(time.getDate())}-${pad(time.getHours())}${pad(time.getMinutes())}${pad(time.getSeconds())}`
      // The time a copy's own alias ends with is not repeated when that copy is copied again.
      const base = alias.trim().replace(/-+$/, '').replace(/-\d{8}-\d{6}$/, '') || 'host'
      const used = new Set(taken)
      // The time stamp is what keeps the names apart, so in a long name the base is what gives way.
      const room = 64 - stamp.length - 1
      let name = `${base.slice(0, room)}-${stamp}`
      for (let count = 2; used.has(name) && count < 1000; count += 1) {
        name = `${base.slice(0, room - String(count).length - 1)}-${stamp}-${count}`
      }
      return name
    }


    return {
      MAX_IMPORT_BYTES, draftOf, blankDraft, freshKey, importedOf, entryOf, payloadOf, fingerprintOf, exportTextOf, keyProblems,
      localProblemsOf, expandedOf, problemsByKey, summaryOfDraft, copyName,
    }
  },
})
