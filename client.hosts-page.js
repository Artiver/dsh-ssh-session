/**
 * The host-file editor page: the global panel the sidebar's SSH hosts row
 * opens. It draws the state the model describes (`client.hosts-model.js`),
 * lists a card per host (`client.hosts-card.js`), and runs the operations of
 * its toolbar: saving, reloading, the template, import, export and the
 * connection test. The page reaches the Host only through the face it is
 * given; `client.js`, which registers it, builds that face.
 *
 * What the form holds and writes comes from `client.hosts-form.js`; the state
 * the page goes through from `client.hosts-model.js`; a host card from
 * `client.hosts-card.js`.
 * @module dsh-ssh-session/client.hosts-page
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.hosts-page.js',
  deps: ['./client.shared.js', './client.hosts-form.js', './client.hosts-model.js', './client.hosts-card.js'],
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useReducer, useRef } = React
    const { Button, BUTTON_CSS, unreachable } = require('./client.shared.js')
    const { HostCard } = require('./client.hosts-card.js')
    const {
      MAX_IMPORT_BYTES, entryOf, expandedOf, importedOf, exportTextOf, localProblemsOf, payloadOf, problemsByKey,
    } = require('./client.hosts-form.js')
    const { INITIAL, noticeOf, reduce, viewOf } = require('./client.hosts-model.js')

    /** The name the browser offers an exported host file under; it is the name the Host reads. */
    const EXPORT_FILENAME = 'ssh-hosts.json'

    /** Class names carry a prefix, so they cannot meet those of the page; colors come from the theme's tokens. */
    const CSS = `
.dsh-ssh-page{display:flex;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-ssh-pageScroll{flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable}
.dsh-ssh-pageContent{max-width:960px;margin:0 auto;padding:0 clamp(24px,4vw,48px) 48px}
.dsh-ssh-pageContent>:not(:first-child):not(:empty):not(.dsh-ssh-head){margin-top:12px}
.dsh-ssh-pageContent p{margin:0}
.dsh-ssh-pageContent p:empty{display:none}
.dsh-ssh-head{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding-top:28px;margin-bottom:24px}
/* macOS hiddenInset titlebar: the heading carries the frame's top clearance above its own inset. */
[data-platform='darwin'] .dsh-ssh-head{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.dsh-ssh-title{margin:0;font-size:20px;line-height:28px;font-weight:500}
.dsh-ssh-count{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-actions{display:inline-flex;flex:1 1 auto;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-left:auto}
.dsh-ssh-file,.dsh-ssh-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dsh-ssh-problem{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-notice{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-notice [data-tone='ok']{color:var(--dsw-alias-state-success-primary)}
.dsh-ssh-notice[data-level='alert']{color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-noticeRow{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.dsh-ssh-list{display:flex;flex-direction:column;gap:14px;margin:0;padding:0;list-style:none}
.dsh-ssh-host{padding:16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,8px)}
.dsh-ssh-host[data-expanded='false']{padding:12px 16px}
.dsh-ssh-cardHead{display:flex;align-items:center;gap:12px;min-width:0}
.dsh-ssh-cardText{display:flex;flex:1 1 auto;flex-direction:column;gap:2px;min-width:0}
.dsh-ssh-cardAlias{margin:0;font-size:14px;line-height:20px;font-weight:500;overflow-wrap:anywhere}
.dsh-ssh-cardSummary{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dsh-ssh-cardHead .dsh-ssh-hostActions{margin-top:0}
.dsh-ssh-hostBody{display:flex;flex-direction:column;gap:12px;container-type:inline-size}
.dsh-ssh-hostHead{display:flex;align-items:flex-start;gap:8px;padding-bottom:12px;border-bottom:0.5px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2))}
.dsh-ssh-alias{flex:1 1 auto;min-width:0}
.dsh-ssh-hostActions{display:flex;flex:none;gap:4px;margin-top:24px}
.dsh-ssh-section{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,6px)}
.dsh-ssh-sectionHead{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-ssh-sectionTitle{margin:0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-sectionToggle{display:flex;align-items:center;gap:8px;width:fit-content;max-width:100%;cursor:pointer;font-size:13px;line-height:20px}
.dsh-ssh-sectionToggle input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.dsh-ssh-sectionToggle input:disabled{cursor:default}
.dsh-ssh-sectionToggle .dsh-ssh-sectionTitle{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500}
.dsh-ssh-sectionBody{display:flex;flex-direction:column;gap:12px;min-width:0}
.dsh-ssh-inset{padding-top:12px;border-top:0.5px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2))}
.dsh-ssh-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.dsh-ssh-gridHost{display:grid;grid-template-columns:minmax(0,1fr) 132px;gap:12px}
.dsh-ssh-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsh-ssh-label{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-required{margin-left:3px}
.dsh-ssh-input{box-sizing:border-box;flex:none;min-width:0;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);font:inherit;font-size:14px;line-height:22px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);transition:border-color .12s ease}
.dsh-ssh-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-ssh-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));outline-offset:1px}
.dsh-ssh-input::placeholder{color:var(--dsw-alias-label-dimmed,var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary)))}
.dsh-ssh-input[data-invalid='true']{border-color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-input:disabled{opacity:.6;cursor:default}
.dsh-ssh-secret{position:relative}
.dsh-ssh-secret>.dsh-ssh-input{display:block;width:100%;padding-right:50px}
.dsh-ssh-reveal{position:absolute;inset:1px 1px 1px auto;width:46px;padding:0;border:0;border-radius:var(--dsw-radius-md,6px);background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer}
.dsh-ssh-reveal:disabled{opacity:.6;cursor:default}
.dsh-ssh-reveal:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dsh-ssh-raw{box-sizing:border-box;width:100%;min-height:240px;padding:10px;border:0.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);font:inherit;font-family:var(--dsw-font-mono,ui-monospace,Consolas,monospace);font-size:12.5px;line-height:18px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);resize:vertical}
.dsh-ssh-raw:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-ssh-raw:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));outline-offset:1px}
.dsh-ssh-options{display:flex;flex-wrap:wrap;gap:8px}
.dsh-ssh-option{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:0.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:999px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dsh-ssh-option[data-checked='true']{border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}
.dsh-ssh-option input{flex:none;width:14px;height:14px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.dsh-ssh-option input:disabled{cursor:default}
@media (hover: hover){.dsh-ssh-option:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-1))}}
@container (max-width:479px){.dsh-ssh-grid,.dsh-ssh-gridHost{grid-template-columns:minmax(0,1fr)}.dsh-ssh-hostHead,.dsh-ssh-cardHead{flex-wrap:wrap}.dsh-ssh-hostActions,.dsh-ssh-cardHead .dsh-ssh-hostActions{margin-top:0;margin-left:auto}}
${BUTTON_CSS}
.dsh-ssh-button[data-variant='primary']{border-color:transparent;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dsh-ssh-button[data-variant='danger']{border-color:transparent;color:var(--dsw-alias-state-error-primary)}
@media (hover: hover){
.dsh-ssh-button[data-variant='primary']:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}
.dsh-ssh-button[data-variant='danger']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-bg-layer-2))}
}
@media (max-width:767px){.dsh-ssh-pageContent{padding-inline:20px;padding-bottom:32px}}
`.trim()

    /**
     * Write a text file where the system's save dialog says, which is what the
     * Desktop shell offers. A page that cannot show that dialog, such as a plain
     * browser, hands the file to the browser's download instead.
     * @param filename - the name the dialog offers.
     * @param text - the file's content.
     * @returns `{ status: 'saved', name }`, `{ status: 'cancelled' }`, or `{ status: 'downloaded' }`.
     * @throws the error of a dialog or a write that failed, for the caller to report.
     */
    async function saveAs(filename, text) {
      if (typeof window.showSaveFilePicker !== 'function') {
        download(filename, text)
        return { status: 'downloaded' }
      }
      let handle
      try {
        handle = await window.showSaveFilePicker({ suggestedName: filename })
      } catch (error) {
        // Closing the dialog is a decision, not a failure.
        if (error?.name === 'AbortError') return { status: 'cancelled' }
        throw error
      }
      const writable = await handle.createWritable()
      try {
        await writable.write(text)
        await writable.close()
      } catch (error) {
        // A half-written file is not left behind when the disk refuses the content.
        try {
          await writable.abort()
        } catch {
          // The write failure is the one to report.
        }
        throw error
      }
      return { status: 'saved', name: typeof handle.name === 'string' && handle.name !== '' ? handle.name : filename }
    }

    /**
     * Hand text to the browser as a download, for a page without the system's
     * save dialog.
     * @param filename - the name the browser's download offers.
     * @param text - the file's content.
     */
    function download(filename, text) {
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      // The browser reads the file as the link is clicked; the blob can go once it has.
      setTimeout(() => URL.revokeObjectURL(url), 1_000)
    }

    /**
     * The page's action row: template, import, export, add, reload, save and retry.
     * @param props - `t`, `view`, `busy`, and the operation each button runs.
     * @returns the action row.
     */
    function Toolbar({ t, view, busy, onTemplate, onImport, onExport, onAdd, onAskReload, onReload, onSave, onSaveText, onRetry }) {
      return h('div', { className: 'dsh-ssh-actions' },
        view.canTemplate ? h(Button, { id: 'dsh-ssh-template', disabled: busy, onClick: onTemplate }, t('template')) : null,
        view.canImport ? h(Button, { id: 'dsh-ssh-import', disabled: busy, onClick: onImport }, t('import')) : null,
        view.canExport ? h(Button, { id: 'dsh-ssh-export', disabled: busy, onClick: onExport }, t('export')) : null,
        view.canAdd ? h(Button, { onClick: onAdd }, t('add')) : null,
        view.canReload ? h(Button, { id: 'dsh-ssh-reload', onClick: () => (view.dirty ? onAskReload() : onReload()) }, t('reload')) : null,
        view.status === 'ready' && !view.raw ? h(Button, { variant: 'primary', disabled: !view.canSave, onClick: onSave }, busy ? t('saving') : t('save')) : null,
        view.status === 'ready' && view.raw ? h(Button, { variant: 'primary', disabled: !view.canSaveText, onClick: onSaveText }, busy ? t('saving') : t('saveText')) : null,
        view.status === 'failed' ? h(Button, { id: 'dsh-ssh-retry', onClick: onRetry }, t('retry')) : null)
    }

    /**
     * The two message regions: good news and the way back in the first, what
     * needs attention in the second. An empty region takes no room.
     * @param props - `t`, `view`, `say`, `trusting`, and the operation each control runs.
     * @returns the two regions.
     */
    function NoticeBar({ t, view, say, trusting, onUndo, onResume, onDiscard, onTrust, onDismiss }) {
      const notice = view.notice
      const goodNews = [
        notice !== null && notice.level === 'status' ? { text: say(notice.message), tone: 'ok' } : null,
        view.undoMessage ? { text: say(view.undoMessage), tone: 'note' } : null,
        view.loading ? { text: say(view.loading), tone: 'note' } : null,
      ].filter((part) => part !== null)
      // A failure to read the file is the alert when no notice is; the two never share the region.
      const alertMessage = notice !== null && notice.level === 'alert' ? say(notice.message) : view.failure ? say(view.failure) : ''
      const confirm = notice?.confirm === true
      const trust = notice?.trust === true
      return [
        h('div', { key: 'status', className: 'dsh-ssh-notice', 'data-level': 'status', role: 'status' },
          goodNews.length === 0 && !view.undo ? null : h('div', { className: 'dsh-ssh-noticeRow' },
            ...goodNews.map((part, index) => h('span', { key: index, 'data-tone': part.tone }, part.text)),
            view.undo ? h(Button, { id: 'dsh-ssh-undo', onClick: onUndo }, t('undo')) : null)),
        h('div', { key: 'alert', className: 'dsh-ssh-notice', 'data-level': 'alert', role: 'alert' },
          alertMessage === '' ? null : h('div', { className: 'dsh-ssh-noticeRow' },
            alertMessage,
            // The safe answer comes first, in the page and for the keyboard.
            confirm ? h(Button, { id: 'dsh-ssh-keep', onClick: onResume }, t('keepEditing')) : null,
            confirm ? h(Button, { variant: 'danger', onClick: onDiscard }, t('discardReload')) : null,
            trust ? h(Button, { id: 'dsh-ssh-trust-cancel', disabled: trusting === true, onClick: onDismiss }, t('dataCancel')) : null,
            trust ? h(Button, { id: 'dsh-ssh-trust', variant: 'danger', disabled: trusting === true, onClick: onTrust }, t('trustHostKey')) : null)),
      ]
    }

    /**
     * The host file as text, for a file the form cannot show.
     * @param props - `t`, `view`, `rawText`, `busy`, `update`, `say`.
     * @returns the editor.
     */
    function RawEditor({ t, view, rawText, busy, update, say }) {
      return h('div', { className: 'dsh-ssh-list' },
        h('p', { key: 'file', className: 'dsh-ssh-file' }, t('file', { path: view.file.path })),
        h('p', { key: 'reason', id: 'dsh-ssh-reason', className: 'dsh-ssh-note' }, say(view.reason)),
        h('textarea', {
          className: 'dsh-ssh-raw',
          value: rawText,
          'aria-label': t('rawLabel'),
          'aria-describedby': 'dsh-ssh-reason',
          spellCheck: false,
          disabled: busy,
          onChange: (event) => update({ type: 'text', text: event.target.value }),
        }))
    }

    /**
     * The editor page: the form, or the file as text when the form cannot show it.
     * @param props - `t`, and the face: `load`, `save`, `saveText`, `template`, `test` and `trust`.
     * @returns the page.
     */
    function HostsEditor({ t, load, save, saveText, template, test, trust }) {
      const [state, update] = useReducer(reduce, INITIAL)
      const { status, snapshot, drafts, problems, rawText, busy, shown, testing, trusting } = state
      const local = localProblemsOf(drafts)
      const view = viewOf(state, local)
      const say = (message) => (message === null || message === undefined ? '' : t(message.key, message.params))
      // The file picker is hidden; the Import button opens it, so the panel's buttons look alike.
      const fileInput = useRef(null)

      useEffect(() => {
        let current = true
        /** @param answer - what the Host answered, or a refusal to reach it. */
        const show = (answer) => {
          if (current) update(answer.ok ? { type: 'loaded', snapshot: answer.value } : { type: 'failed', failure: answer })
        }
        load().then(show, () => show(unreachable()))
        return () => {
          current = false
        }
      }, [load, update])

      // A message about a completed save or a refused table withdraws by itself; one about a problem stays.
      useEffect(() => {
        if (state.notice === null || !state.notice.auto) return undefined
        const timer = setTimeout(() => update({ type: 'notice', notice: null }), 8000)
        return () => clearTimeout(timer)
      }, [state.notice, update])

      // The focus follows what happened: the first problem of a refused table, the way back after a host was
      // removed, the alias of a host that was added, copied, imported or put back, or the control to answer a
      // question with.
      useEffect(() => {
        const target = state.focus
        if (target === null) return undefined
        document.getElementById(target.id)?.focus()
        // The request is spent, so nothing moves the focus again until something else happens.
        update({ type: 'focused' })
        return undefined
      }, [state.focus, update])

      // A page closed with unsaved changes asks first, as a form does.
      useEffect(() => {
        if (!view.dirty) return undefined
        /** @param event - the page is about to close. */
        const ask = (event) => {
          event.preventDefault()
          event.returnValue = ''
        }
        window.addEventListener('beforeunload', ask)
        return () => window.removeEventListener('beforeunload', ask)
      }, [view.dirty])

      /**
       * Read the file again, replacing what the form shows. Every button leaves while the file is read,
       * so the focus returns to the control that asked for it once the file is shown, or has failed to be.
       */
      const reload = () => {
        update({ type: 'reading' })
        const focus = { ready: 'dsh-ssh-reload', failed: 'dsh-ssh-retry' }
        load().then(
          (answer) => update(answer.ok ? { type: 'loaded', snapshot: answer.value, focus } : { type: 'failed', failure: answer, focus }),
          () => update({ type: 'failed', failure: unreachable(), focus }),
        )
      }
      /** Send a write to the Host, then show the file it answers with or its refusal. */
      const writeToHost = async (request) => {
        update({ type: 'busy', busy: true })
        const answer = await request.catch(unreachable)
        update(answer.ok ? { type: 'saved', snapshot: answer.value } : { type: 'refused', answer })
      }
      /**
       * Offer a file through the system's save dialog, while the panel is busy.
       * A refused write is reported here; a cancelled dialog says nothing.
       * @param filename - the name the dialog offers.
       * @param text - the file's content.
       * @param failed - the message of a refused write.
       * @returns the name of the file written, or undefined when nothing was written.
       */
      const saveTo = async (filename, text, failed) => {
        let saved
        try {
          saved = await saveAs(filename, text)
        } catch (error) {
          update({ type: 'busy', busy: false })
          update({ type: 'notice', notice: noticeOf(failed, { detail: error?.name ?? 'write error' }) })
          return undefined
        }
        update({ type: 'busy', busy: false })
        // A cancelled dialog is the person's choice, so it says nothing.
        return saved.status === 'cancelled' ? undefined : saved.name ?? filename
      }
      /** Save the example host file the plugin ships through the system's save dialog. */
      const downloadTemplate = async () => {
        update({ type: 'busy', busy: true })
        const answer = await template().catch(unreachable)
        if (!answer.ok) {
          update({ type: 'refused', answer })
          return
        }
        const { filename, text } = answer.value
        // An answer without both parts is not the template, whatever its status said.
        if (typeof filename !== 'string' || filename.trim() === '' || typeof text !== 'string') {
          update({ type: 'refused', answer: { ok: false, code: 'unreadable' } })
          return
        }
        const name = await saveTo(filename, text, 'templateSaveFailed')
        if (name !== undefined) update({ type: 'notice', notice: noticeOf('templateSaved', { name }) })
      }
      /** Export the hosts the form shows as a host file, through the system's save dialog. */
      const exportHosts = async () => {
        const text = exportTextOf(snapshot, drafts)
        // A file is keyed by alias, so hosts without one, or two with the same, cannot all be written.
        if (text === null) {
          update({ type: 'notice', notice: noticeOf('exportInvalid') })
          return
        }
        update({ type: 'busy', busy: true })
        const name = await saveTo(EXPORT_FILENAME, text, 'exportSaveFailed')
        if (name !== undefined) update({ type: 'notice', notice: noticeOf('exported', { count: drafts.length, name }) })
      }
      /** Import the hosts of a JSON file the person chooses into the form; saving writes them to the file. */
      const importFile = async (event) => {
        const file = event.target.files?.[0]
        // The same file can be chosen again after it was refused, and picking one is not a save.
        event.target.value = ''
        if (file === undefined) return
        // A file larger than a table the Host accepts cannot be saved, so it is not read.
        if (file.size > MAX_IMPORT_BYTES) {
          update({ type: 'notice', notice: noticeOf('importTooLarge') })
          return
        }
        let text
        try {
          text = await file.text()
        } catch {
          update({ type: 'notice', notice: noticeOf('importUnreadable') })
          return
        }
        const result = importedOf(text)
        if (!result.ok) {
          update({ type: 'notice', notice: noticeOf(result.code, { name: result.name }) })
          return
        }
        update({ type: 'import', entries: result.entries })
      }
      /**
       * Test one draft host: check the form's own rules, ask the Host to open
       * the session and run id, then report what it answered.
       * @param draft - the host as the form holds it.
       */
      const testDraft = async (draft) => {
        // The Host cannot see a checked su box whose password is blank; test it like saving refuses it.
        const local = localProblemsOf([draft])
        if (local.length > 0) {
          update({ type: 'testDone', key: draft.key, answer: { ok: false, code: 'invalid', problems: local } })
          return
        }
        update({ type: 'testStart', key: draft.key })
        const entry = entryOf(draft)
        const answer = await test({ entry }).catch(unreachable)
        update({ type: 'testDone', key: draft.key, answer, entry })
      }
      /**
       * Trust the new host key a failed test reported, then let the person test
       * the connection again. The confirmation carries the exact fingerprints
       * shown to them; the Host refuses it if the recorded key moved in between.
       */
      const trustPending = async () => {
        const notice = state.notice
        if (notice === null || notice.hostKey === undefined || notice.entry === undefined) return
        update({ type: 'trustStart' })
        const answer = await trust({ entry: notice.entry, hostKey: notice.hostKey }).catch(unreachable)
        update({ type: 'trustDone', answer })
      }

      /** The problems of each host, keyed once, so a card does not rescan the whole list for every field. */
      const byKey = problemsByKey(problems, local)
      const at = (key) => byKey.get(key) ?? []

      let body = null
      if (view.raw) {
        body = h(RawEditor, { t, view, rawText, busy, update, say })
      } else if (status === 'ready') {
        body = h('div', { className: 'dsh-ssh-list' },
          h('p', { key: 'file', className: 'dsh-ssh-file' }, t('file', { path: view.file.path })),
          view.file.missing ? h('p', { key: 'missing', className: 'dsh-ssh-note' }, t('fileMissing')) : null,
          h('p', { key: 'su', className: 'dsh-ssh-note' }, t('suNote')),
          drafts.length === 0 ? h('p', { key: 'empty', className: 'dsh-ssh-note' }, t('noHosts')) : null,
          drafts.length === 0 ? null : h('ul', { className: 'dsh-ssh-list' },
            drafts.map((draft) => h(HostCard, {
              key: draft.key,
              draft,
              cardProblems: at(draft.key),
              expanded: expandedOf(state, draft, at(draft.key)),
              view,
              t,
              update,
              shown,
              busy,
              testing: testing[draft.key] === true,
              onTest: testDraft,
            }))))
      }

      return h('div', { className: 'dsh-ssh-page' },
        h('style', null, CSS),
        // The picker behind the Import button; a file chosen here is read and offered to the form.
        h('input', {
          type: 'file',
          accept: '.json,application/json',
          ref: fileInput,
          style: { display: 'none' },
          tabIndex: -1,
          'aria-hidden': 'true',
          onChange: importFile,
        }),
        // The panel is a page of its own in the shell's central column: a centred column that scrolls, headed
        // like the other first-level pages.
        h('div', { className: 'dsh-ssh-pageScroll' },
          h('div', { className: 'dsh-ssh-pageContent' },
            h('div', { className: 'dsh-ssh-head' },
              h('h1', { className: 'dsh-ssh-title' }, t('title')),
              view.count ? h('span', { className: 'dsh-ssh-count' }, say(view.count)) : null,
              view.dirtyMessage ? h('span', { className: 'dsh-ssh-count' }, say(view.dirtyMessage)) : null,
              h(Toolbar, {
                t,
                view,
                busy,
                onTemplate: downloadTemplate,
                onImport: () => fileInput.current?.click(),
                onExport: exportHosts,
                onAdd: () => update({ type: 'add' }),
                onAskReload: () => update({ type: 'askReload' }),
                onReload: reload,
                onSave: () => writeToHost(save({ revision: snapshot.revision, ...payloadOf(drafts) })),
                onSaveText: () => writeToHost(saveText({ revision: snapshot.revision, text: rawText })),
                onRetry: reload,
              })),
            h(NoticeBar, {
              t,
              view,
              say,
              trusting,
              onUndo: () => update({ type: 'undo' }),
              onResume: () => update({ type: 'resume' }),
              onDiscard: reload,
              onTrust: trustPending,
              onDismiss: () => update({ type: 'notice', notice: null }),
            }),
            body)))
    }

    return { HostsEditor, saveAs }
  },
})
