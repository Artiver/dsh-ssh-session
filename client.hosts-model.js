/**
 * The states the editor goes through, separate from React so they can be
 * checked without a browser: every message the panel can show, the state the
 * editor starts from, the one reducer that applies an action to it, and the
 * description of what to draw for a state. The form arithmetic it builds on is
 * `client.hosts-form.js`; the page that draws a state is `client.hosts-page.js`.
 * @module dsh-ssh-session/client.hosts-model
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.hosts-model.js',
  deps: ['./client.shared.js', './client.hosts-form.js'],
  factory(require) {
    const { idOf, isRecord } = require('./client.shared.js')
    const { blankDraft, copyName, draftOf, fingerprintOf, freshKey, keyProblems, localProblemsOf } = require('./client.hosts-form.js')

    /** Why a file is shown as text instead of as a form, by the error the Host answered with. */
    const RAW_REASONS = { 'not-json': 'notJson', 'no-hosts-record': 'noHostsRecord', 'entry-not-object': 'entryNotObject' }

    /** The template failure is reported both as a Host code and as a notice code. */
    const TEMPLATE_FAILED = {
      key: 'templateFailed',
      params: (message) => ({ detail: message.detail ?? '' }),
      notice: { level: 'alert', clearOn: 'action' },
    }

    /**
     * Every message the panel can show, by the code the Host and the form use.
     * `key` is the dictionary key, or a function of the message when the
     * sentence depends on it; `params` fills the placeholders. `notice` says
     * how a notice behaves: where it is announced, whether it withdraws by
     * itself, and what clears it. A code without `notice` is only a failure
     * line, never a notice.
     */
    const MESSAGES = {
      saved: { key: 'saved', params: () => ({}), notice: { level: 'status', auto: true, clearOn: 'edit' } },
      copied: { key: 'copied', params: (message) => ({ name: message.name ?? '' }), notice: { level: 'status', auto: true, clearOn: 'edit' } },
      tested: { key: 'tested', params: (message) => ({ output: message.output ?? '' }), notice: { level: 'status', clearOn: 'edit' } },
      testFailed: { key: 'testFailed', params: (message) => ({ detail: message.detail ?? '' }), notice: { level: 'alert', clearOn: 'edit' } },
      hostKeyChanged: {
        key: 'hostKeyChanged',
        params: (message) => ({ previous: message.hostKey?.previous ?? '', presented: message.hostKey?.presented ?? '' }),
        notice: { level: 'alert', clearOn: 'edit' },
      },
      hostKeyUnknown: {
        key: 'hostKeyUnknown',
        params: (message) => ({ presented: message.hostKey?.presented ?? '' }),
        notice: { level: 'alert', clearOn: 'edit' },
      },
      hostKeyTrusted: {
        key: 'hostKeyTrusted',
        params: (message) => ({ fingerprint: message.fingerprint ?? '' }),
        notice: { level: 'status', auto: true, clearOn: 'edit' },
      },
      hostKeyConflict: { key: 'hostKeyConflict', params: () => ({}), notice: { level: 'alert', clearOn: 'action' } },
      hostKeyWriteFailed: {
        key: 'hostKeyWriteFailed',
        params: (message) => ({ detail: message.detail ?? '' }),
        notice: { level: 'alert', clearOn: 'action' },
      },
      changed: { key: 'changed', params: () => ({}), notice: { level: 'alert', clearOn: 'action' } },
      invalid: { key: 'invalid', params: (message) => ({ n: message.count }), notice: { level: 'alert', auto: true, clearOn: 'edit' } },
      removed: { key: (message) => (message.name === '' ? 'removedUntitled' : 'removed'), params: (message) => ({ name: message.name }), notice: { level: 'status', clearOn: 'action' } },
      confirmReload: { key: 'confirmReload', params: () => ({}), notice: { level: 'alert', clearOn: 'edit' } },
      writeFailed: { key: 'writeFailed', params: (message) => ({ detail: message.detail ?? '' }), notice: { level: 'alert', clearOn: 'action' } },
      network: { key: 'network', params: () => ({}), notice: { level: 'alert', clearOn: 'action' } },
      http: { key: 'http', params: (message) => ({ status: message.status ?? '' }), notice: { level: 'alert', clearOn: 'action' } },
      saveNotJson: { key: 'saveNotJson', params: () => ({}), notice: { level: 'alert', clearOn: 'edit' } },
      saveNoHosts: { key: 'saveNoHosts', params: () => ({}), notice: { level: 'alert', clearOn: 'edit' } },
      unreadable: { key: 'unreadable', params: () => ({}), notice: { level: 'alert', clearOn: 'action' } },
      'read-failed': { key: 'loadFailed', params: (message) => ({ code: message.detail ?? 'read error' }) },
      templateSaved: { key: 'templateSaved', params: (message) => ({ name: message.name ?? '' }), notice: { level: 'status', auto: true, clearOn: 'action' } },
      templateFailed: TEMPLATE_FAILED,
      'template-failed': TEMPLATE_FAILED,
      templateSaveFailed: { key: 'templateSaveFailed', params: (message) => ({ detail: message.detail ?? '' }), notice: { level: 'alert', clearOn: 'action' } },
      imported: { key: 'imported', params: (message) => ({ n: message.count ?? 0 }), notice: { level: 'status', auto: true, clearOn: 'action' } },
      importedReplaced: { key: 'importedReplaced', params: (message) => ({ n: message.count ?? 0, m: message.replaced ?? 0 }), notice: { level: 'status', auto: true, clearOn: 'action' } },
      importNotObject: { key: 'importNotObject', params: (message) => ({ name: message.name ?? '' }), notice: { level: 'alert', auto: true, clearOn: 'action' } },
      exported: { key: 'exported', params: (message) => ({ n: message.count ?? 0, name: message.name ?? '' }), notice: { level: 'status', auto: true, clearOn: 'action' } },
      exportInvalid: { key: 'exportInvalid', params: () => ({}), notice: { level: 'alert', clearOn: 'edit' } },
      exportSaveFailed: { key: 'exportSaveFailed', params: (message) => ({ detail: message.detail ?? '' }), notice: { level: 'alert', clearOn: 'action' } },
      importNotJson: { key: 'importNotJson', params: () => ({}), notice: { level: 'alert', auto: true, clearOn: 'action' } },
      importNoHosts: { key: 'importNoHosts', params: () => ({}), notice: { level: 'alert', auto: true, clearOn: 'action' } },
      importEmpty: { key: 'importEmpty', params: () => ({}), notice: { level: 'alert', auto: true, clearOn: 'action' } },
      importTooLarge: { key: 'importTooLarge', params: () => ({}), notice: { level: 'alert', auto: true, clearOn: 'action' } },
      importUnreadable: { key: 'importUnreadable', params: () => ({}), notice: { level: 'alert', auto: true, clearOn: 'action' } },
    }

    /**
     * The sentence of a message: the key of its text and what fills its placeholders.
     * @param message - a notice of the form, or a failure to read the file.
     * @returns the key and its parameters.
     */
    function messageOf(message) {
      const definition = MESSAGES[message.code] ?? MESSAGES.http
      return { key: typeof definition.key === 'function' ? definition.key(message) : definition.key, params: definition.params(message) }
    }

    /**
     * Build a notice.
     * @param code - which message it is.
     * @param extra - what the message needs, such as a count or a detail.
     * @returns the notice.
     */
    const noticeOf = (code, extra = {}) => ({ code, ...(MESSAGES[code]?.notice ?? {}), ...extra })

    /** The state the editor starts from, and returns to while it reads the file. */
    const INITIAL = { status: 'loading', snapshot: null, drafts: [], baseline: '', problems: [], rawText: '', notice: null, busy: false, fresh: 0, shown: {}, editing: {}, testing: {}, trusting: false, removed: null, focus: null }

    /**
     * The state that asks for the focus to be on one control of the page, the
     * next time the panel is drawn.
     * @param state - the state to extend.
     * @param id - the control's id in the page, or nothing to leave the focus alone.
     * @returns the state.
     */
    function focusOn(state, id) {
      if (id === undefined || id === null) return state
      return { ...state, focus: { id } }
    }

    /**
     * The state that shows a file the Host just read.
     * @param snapshot - the Host's answer.
     * @param notice - the message to show above the form, if any.
     * @param focus - the ids of the controls to focus once the file is shown, or once reading it has failed.
     * @returns the state.
     */
    function loaded(snapshot, notice = null, focus = null) {
      const safe = isRecord(snapshot) ? snapshot : {}
      // A file that exists but cannot be read is a failure to read, not an empty editor.
      if (safe.error?.code === 'read-failed') {
        return focusOn({ ...INITIAL, status: 'failed', failure: { ok: false, code: 'read-failed', detail: safe.error.detail } }, focus?.failed)
      }
      // The form edits fields of an object; a file it cannot show that way is edited as text.
      const showable = Array.isArray(safe.hosts)
      const drafts = showable ? safe.hosts.map(({ alias, entry }, index) => ({ ...draftOf(entry), key: `host-${index}`, alias: String(alias) })) : []
      const problems = keyProblems(Array.isArray(safe.problems) ? safe.problems : [], drafts)
      return focusOn({ ...INITIAL, status: 'ready', snapshot: safe, drafts, baseline: fingerprintOf(drafts), problems, rawText: typeof safe.text === 'string' ? safe.text : '', notice }, focus?.ready)
    }

    /**
     * The state after the Host refused a write. A changed file and a failed
     * write stay explained until the next action; a table with problems shows
     * them under their fields instead.
     * @param state - the state the write was submitted from.
     * @param answer - the refusal.
     * @returns the state.
     */
    function refused(state, answer) {
      const code = {
        invalid: 'invalid', changed: 'changed', 'write-failed': 'writeFailed', network: 'network', unreadable: 'unreadable',
        'not-json': 'saveNotJson', 'no-hosts-record': 'saveNoHosts', 'template-failed': 'templateFailed',
      }[answer.code] ?? 'http'
      const problems = Array.isArray(answer.problems) ? keyProblems(answer.problems, state.drafts) : state.problems
      // The Host lists every problem of the table, so its list replaces the one shown before.
      const shown = {
        ...state,
        busy: false,
        problems,
        notice: noticeOf(code, {
          count: Array.isArray(answer.problems) ? answer.problems.length : 0,
          detail: typeof answer.detail === 'string' ? answer.detail : undefined,
          status: typeof answer.status === 'number' ? answer.status : undefined,
        }),
      }
      // The focus moves to the first problem of a refused table, so the person is led to it.
      const first = Array.isArray(answer.problems) ? problems[0] : undefined
      return first === undefined ? shown : focusOn(shown, idOf(first.key, first.field === 'entry' ? 'alias' : first.field))
    }

    /**
     * The notice to keep after the person typed in the form. A message about the
     * file, the connection, or a removed host outlives the next keystroke; one
     * about a completed save, a count of problems, or a question does not.
     * @param notice - the notice shown before.
     * @returns the notice to keep showing, or null.
     */
    const noticeAfterEdit = (notice) => notice === null || notice.clearOn === 'edit' ? null : notice

    /** Apply one action to the editor's state. @param state - the current state. @param action - what happened. @returns the next state. */
    function reduce(state, action) {
      switch (action.type) {
        case 'reading': return { ...INITIAL }
        case 'loaded': return loaded(action.snapshot, null, action.focus)
        case 'failed': return focusOn({ ...INITIAL, status: 'failed', failure: action.failure }, action.focus?.failed)
        case 'edit': {
          const drafts = state.drafts.map((draft) => draft.key === action.key ? { ...draft, [action.field]: action.value } : draft)
          // A field that was changed is no longer known to be wrong.
          // Turning the proxy off hides its fields, so a problem inside the proxy goes with them.
          const problems = state.problems.filter((problem) => !(problem.key === action.key && (
            problem.field === action.field
            || (action.field === 'proxyEnabled' && action.value === false && typeof problem.field === 'string'
              && (problem.field === 'proxy' || problem.field.startsWith('proxy')))
          )))
          return { ...state, drafts, problems, notice: noticeAfterEdit(state.notice) }
        }
        case 'remove': {
          const index = state.drafts.findIndex((draft) => draft.key === action.key)
          if (index < 0) return state
          const draft = state.drafts[index]
          // The host is kept so that removing it can be undone; the file changes only on save. The button that
          // was pressed is gone with the card, so the focus moves to the way back.
          return focusOn({
            ...state,
            drafts: state.drafts.filter((other) => other.key !== action.key),
            problems: state.problems.filter((problem) => problem.key !== action.key),
            removed: { draft, index },
            notice: noticeOf('removed', { name: draft.alias.trim() }),
          }, 'dsh-ssh-undo')
        }
        case 'undo': {
          if (state.removed === null) return state
          const drafts = [...state.drafts]
          drafts.splice(Math.min(state.removed.index, drafts.length), 0, state.removed.draft)
          // The card is drawn again open, so its alias is the control to focus.
          return focusOn({
            ...state,
            drafts,
            editing: { ...state.editing, [state.removed.draft.key]: true },
            removed: null,
            notice: null,
          }, idOf(state.removed.draft.key, 'alias'))
        }
        case 'add': {
          const blank = { ...blankDraft(), key: freshKey(state), alias: '' }
          // A new host has to be filled in, so its card is open.
          return focusOn({
            ...state,
            fresh: state.fresh + 1,
            drafts: [...state.drafts, blank],
            editing: { ...state.editing, [blank.key]: true },
            notice: null,
            removed: null,
          }, idOf(blank.key, 'alias'))
        }
        case 'import': {
          // Only a form can take imported hosts; the raw editor shows a file the form cannot.
          if (state.status !== 'ready' || !Array.isArray(state.snapshot?.hosts) || action.entries.length === 0) return state
          const imported = action.entries.map(({ alias, entry }, index) => ({ ...draftOf(entry), key: freshKey(state, index), alias }))
          const drafts = [...state.drafts]
          // A host of the form with the same alias gives its place to the imported one; any other is added.
          const positions = new Map(drafts.map((draft, index) => [draft.alias.trim(), index]))
          let replaced = 0
          for (const draft of imported) {
            const index = positions.get(draft.alias.trim())
            if (index === undefined) {
              positions.set(draft.alias.trim(), drafts.length)
              drafts.push(draft)
            } else {
              drafts[index] = draft
              replaced += 1
            }
          }
          // Problems were reported for the hosts shown before; an imported host gets its own when the Host checks the table.
          const importedAliases = new Set(imported.map((draft) => draft.alias.trim()))
          const problems = state.problems.filter((problem) => {
            const previous = state.drafts.find((draft) => draft.key === problem.key)
            return previous === undefined || !importedAliases.has(previous.alias.trim())
          })
          // The imported hosts take fresh keys, so their cards are drawn anew and open for review; the first of them gets the focus.
          const editing = { ...state.editing }
          for (const draft of imported) editing[draft.key] = true
          return focusOn({
            ...state,
            fresh: state.fresh + imported.length,
            drafts,
            problems,
            editing,
            removed: null,
            notice: noticeOf(replaced === 0 ? 'imported' : 'importedReplaced', { count: imported.length, replaced }),
          }, idOf(imported[0].key, 'alias'))
        }
        case 'copy': {
          const index = state.drafts.findIndex((draft) => draft.key === action.key)
          if (index < 0) return state
          // The copy follows the host it was made from, with every setting of that host and a name of its own.
          const key = freshKey(state)
          const copy = { ...state.drafts[index], key, alias: copyName(state.drafts[index].alias, action.now, state.drafts.map((draft) => draft.alias)) }
          const drafts = [...state.drafts]
          drafts.splice(index + 1, 0, copy)
          // The copy is the host whose name is edited next, so its card is open.
          return focusOn({
            ...state,
            fresh: state.fresh + 1,
            drafts,
            editing: { ...state.editing, [key]: true },
            notice: noticeOf('copied', { name: copy.alias }),
            removed: null,
          }, idOf(key, 'alias'))
        }
        // A card is opened to change the host and closed again once it is as it should be; the focus
        // follows the form in and the way back out, so the keyboard is never left on nothing.
        case 'expand': {
          const open = action.open === true
          return focusOn({ ...state, editing: { ...state.editing, [action.key]: open } }, open ? idOf(action.key, 'alias') : idOf(action.key, 'edit'))
        }
        case 'show': return { ...state, shown: { ...state.shown, [action.id]: !state.shown[action.id] } }
        // Typing is a change in the form, in the raw editor as much as in a field.
        case 'text': return { ...state, rawText: action.text, notice: noticeAfterEdit(state.notice) }
        // Reloading a form with unsaved changes asks first; the safe answer gets the focus.
        case 'askReload': return state.status !== 'ready' ? state : focusOn({ ...state, notice: noticeOf('confirmReload') }, 'dsh-ssh-keep')
        // The question was answered with "keep editing": the focus returns to the control that asked.
        case 'resume': return focusOn({ ...state, notice: null }, 'dsh-ssh-reload')
        case 'testStart': return { ...state, testing: { ...state.testing, [action.key]: true }, trusting: false, notice: null }
        case 'testDone': {
          const testing = { ...state.testing }
          delete testing[action.key]
          // A host removed while its test ran has no card left to report to.
          if (!state.drafts.some((draft) => draft.key === action.key)) return { ...state, testing }
          const answer = action.answer
          if (answer.ok) {
            const output = typeof answer.value?.output === 'string' ? answer.value.output : ''
            return { ...state, testing, notice: noticeOf('tested', { output }) }
          }
          // An invalid entry keeps its problems under the fields the Host named, like a refused save.
          const invalid = answer.code === 'invalid' && Array.isArray(answer.problems)
            ? answer.problems.filter((problem) => isRecord(problem) && typeof problem.field === 'string' && typeof problem.rule === 'string')
              .map((problem) => ({ key: action.key, field: problem.field, rule: problem.rule }))
            : []
          if (invalid.length > 0) {
            return {
              ...state,
              testing,
              problems: [...state.problems.filter((problem) => problem.key !== action.key), ...invalid],
              notice: noticeOf('invalid', { count: invalid.length }),
            }
          }
          const code = {
            'test-failed': 'testFailed', network: 'network', unreadable: 'unreadable', http: 'http',
            'host-key-changed': 'hostKeyChanged', 'host-key-unknown': 'hostKeyUnknown',
          }[answer.code] ?? 'testFailed'
          const hostKey = code === 'hostKeyChanged' || code === 'hostKeyUnknown'
            ? {
              previous: typeof answer.hostKey?.previous === 'string' ? answer.hostKey.previous : null,
              presented: typeof answer.hostKey?.presented === 'string' ? answer.hostKey.presented : '',
            }
            : undefined
          return {
            ...state,
            testing,
            notice: noticeOf(code, {
              detail: typeof answer.detail === 'string' && answer.detail !== '' ? answer.detail : String(answer.code ?? ''),
              status: typeof answer.status === 'number' ? answer.status : undefined,
              ...(hostKey === undefined ? {} : { hostKey, entry: action.entry }),
            }),
          }
        }
        case 'trustStart': return state.notice === null ? state : { ...state, trusting: true }
        case 'trustDone': {
          if (action.answer?.ok === true) {
            const fingerprint = typeof action.answer.value?.fingerprint === 'string'
              ? action.answer.value.fingerprint
              : state.notice?.hostKey?.presented ?? ''
            return { ...state, trusting: false, notice: noticeOf('hostKeyTrusted', { fingerprint }) }
          }
          const code = {
            'host-key-conflict': 'hostKeyConflict', 'write-failed': 'hostKeyWriteFailed',
            network: 'network', unreadable: 'unreadable', http: 'http',
          }[action.answer?.code] ?? 'http'
          return {
            ...state,
            trusting: false,
            notice: noticeOf(code, {
              detail: typeof action.answer?.detail === 'string' ? action.answer.detail : undefined,
              status: typeof action.answer?.status === 'number' ? action.answer.status : undefined,
            }),
          }
        }
        case 'busy': return { ...state, busy: action.busy, notice: action.busy ? null : state.notice }
        case 'saved': return loaded(action.snapshot, noticeOf('saved'))
        case 'refused': return refused(state, action.answer)
        case 'notice': return { ...state, notice: action.notice }
        // The focus request was carried out.
        case 'focused': return state.focus === null ? state : { ...state, focus: null }
        default: return state
      }
    }

    /**
     * What the panel shows for a state: which controls can be used, and every
     * sentence as a key with its parameters. Nothing here touches React.
     * @param state - the editor's state.
     * @param localProblems - the problems only the form sees; computed from the drafts by default.
     * @returns the description to draw.
     */
    function viewOf(state, localProblems = localProblemsOf(state.drafts)) {
      const { status, snapshot, drafts, notice, busy, removed } = state
      const ready = status === 'ready'
      const raw = ready && !Array.isArray(snapshot.hosts)
      // Text is edited as much as a field is: the raw editor has unsaved changes too.
      const dirty = ready && (raw ? typeof snapshot.text === 'string' && state.rawText !== snapshot.text : fingerprintOf(drafts) !== state.baseline)
      const shownNotice = notice === null || notice.code === 'removed' ? null : {
        level: notice.level,
        auto: notice.auto === true,
        message: messageOf(notice),
        confirm: notice.code === 'confirmReload',
        ...(notice.code === 'hostKeyChanged' || notice.code === 'hostKeyUnknown' ? { trust: true } : {}),
      }
      return {
        status,
        raw,
        dirty,
        canTemplate: (ready || status === 'failed') && !busy,
        canImport: ready && !raw && !busy,
        canExport: ready && !raw && !busy && drafts.length > 0,
        canAdd: ready && !raw && !busy,
        canCopy: ready && !raw && !busy,
        canTest: ready && !raw && !busy,
        canReload: ready && !busy,
        canSave: ready && !raw && dirty && !busy && localProblems.length === 0,
        canSaveText: ready && raw && dirty && !busy && typeof snapshot.text === 'string',
        file: ready ? { path: String(snapshot.path ?? ''), missing: snapshot.exists !== true } : null,
        reason: raw ? { key: RAW_REASONS[snapshot.error?.code] ?? 'notJson', params: { name: snapshot.error?.alias ?? '' } } : null,
        loading: status === 'loading' ? { key: 'loading', params: {} } : null,
        failure: status === 'failed' ? messageOf({ code: state.failure?.code ?? 'http', detail: state.failure?.detail, status: state.failure?.status }) : null,
        // A removed host is not a notice of its own: its sentence travels with the way back, below.
        notice: shownNotice,
        // A removed host can be put back until the file is written, whatever else the panel says meanwhile.
        undo: ready && !raw && removed !== null && !busy,
        undoMessage: ready && !raw && removed !== null ? messageOf(noticeOf('removed', { name: removed.draft.alias.trim() })) : null,
        count: ready && !raw ? { key: drafts.length === 1 ? 'countOne' : 'count', params: { n: drafts.length } } : null,
        dirtyMessage: dirty ? { key: 'dirty', params: {} } : null,
      }
    }

    return { messageOf, noticeOf, INITIAL, reduce, viewOf }
  },
})
