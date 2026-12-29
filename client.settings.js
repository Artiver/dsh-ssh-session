/**
 * The plugin's Settings tab, below the plugin's header on its detail page:
 * the live auto-trust switch, the read-size, timeout and terminal-size
 * fields, and the control that deletes the plugin's data directory. The page
 * is the plugin manager's, which does not render the editor's stylesheet, so
 * this file ships the rules it needs; colors still come from the page's theme.
 * @module dsh-ssh-session/client.settings
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.settings.js',
  deps: ['./client.shared.js'],
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    const { BUTTON_CSS, call, routes } = require('./client.shared.js')

    /** Styles of the plugin's Settings tab card. */
    const SETTINGS_CSS = `
.dsh-ssh-settings{display:flex;flex-direction:column;max-width:720px}
.dsh-ssh-settingsGroup{display:flex;flex-direction:column;padding-top:16px}
.dsh-ssh-settingsGroupTitle{margin:0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-settingsRow{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;padding:16px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.dsh-ssh-settingsText{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsh-ssh-settingsTitle{font-size:14px;line-height:20px;font-weight:500}
.dsh-ssh-settingsNote,.dsh-ssh-settingsError{margin:0;font-size:12px;line-height:18px}
.dsh-ssh-settingsNote{color:var(--dsw-alias-label-secondary)}
.dsh-ssh-settingsError{color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-settingsControl{display:flex;flex:none;align-items:center;gap:8px}
.dsh-ssh-settingsUnit{flex:none;min-width:24px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsh-ssh-settingsNumber{box-sizing:border-box;flex:none;width:120px;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:right;font-variant-numeric:tabular-nums;transition:border-color .12s ease}
.dsh-ssh-settingsNumber:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary))}
.dsh-ssh-settingsNumber:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));outline-offset:1px}
.dsh-ssh-settingsNumber[data-invalid='true']{border-color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-settingsNumber:disabled{opacity:.5;cursor:default}
.dsh-ssh-settingsSwitch{appearance:none;flex:none;position:relative;box-sizing:border-box;width:36px;height:20px;margin:2px 0 0;border:0;border-radius:999px;background:var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));cursor:pointer;transition:background .15s ease}
.dsh-ssh-settingsSwitch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);transition:transform .15s ease}
.dsh-ssh-settingsSwitch:checked{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary))}
.dsh-ssh-settingsSwitch:checked::after{transform:translateX(16px)}
.dsh-ssh-settingsSwitch:disabled{opacity:.5;cursor:default}
.dsh-ssh-settingsSwitch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));outline-offset:2px}
`.trim()

    /** The data cleanup's own styles, for its dialog on the same page. */
    const DATA_CSS = `
${BUTTON_CSS}
.dsh-ssh-dataButton{padding:0 12px}
.dsh-ssh-dataBackdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1,rgba(15,17,21,.45))}
.dsh-ssh-dataDialog{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;width:min(440px,100%);max-height:calc(100vh - 48px);overflow:auto;padding:20px;border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent,0 10px 40px rgba(0,0,0,.35));font-size:13px;line-height:20px}
.dsh-ssh-dataTitle{margin:0;font-size:16px;line-height:24px;font-weight:500}
.dsh-ssh-dataFacts{display:flex;flex-direction:column;gap:6px}
.dsh-ssh-dataText{margin:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dsh-ssh-dataWarn{color:var(--dsw-alias-state-error-primary)}
.dsh-ssh-dataPath{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1);font-family:var(--dsw-font-mono,ui-monospace,Consolas,monospace);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dsh-ssh-dataFooter{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.dsh-ssh-dataButton[data-variant='danger']{border-color:transparent;background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground,#fff)}
@media (hover:hover){.dsh-ssh-dataButton[data-variant='danger']:hover:not(:disabled){background:var(--dsw-alias-state-error-secondary,var(--dsw-alias-state-error-primary))}}
`.trim()

    /**
     * A byte count in the largest unit that keeps it readable.
     * @param value - the count.
     * @returns the size, such as "12 KB".
     */
    function formatBytes(value) {
      const size = Number.isFinite(value) && value > 0 ? value : 0
      if (size < 1024) return `${size} B`
      const units = ['KB', 'MB', 'GB', 'TB']
      let shown = size / 1024
      let unit = 0
      while (shown >= 1024 && unit < units.length - 1) {
        shown /= 1024
        unit += 1
      }
      return `${shown >= 10 ? Math.round(shown) : shown.toFixed(1)} ${units[unit]}`
    }

    /** How a failed inspection or deletion is worded; a code this build does not know is named as it is. */
    const DATA_FAILURES = {
      network: 'dataNetwork',
      unreadable: 'dataUnreadable',
      'not-a-directory': 'dataNotDirectory',
      'unsafe-directory': 'dataUnsafe',
      'confirmation-required': 'dataNotConfirmed',
    }

    /**
     * The sentence under the directory path: what the directory holds, or that it is not there.
     * @param info - the inspection answer.
     * @param t - the translator.
     * @returns the sentence.
     */
    function summaryOf(info, t) {
      if (info?.exists !== true) return t('dataEmpty')
      return t(info.fileCount === 1 ? 'dataSummaryOne' : 'dataSummary', {
        n: info.fileCount ?? 0,
        size: formatBytes(info.totalBytes ?? 0),
      })
    }

    /**
     * What a refused call says.
     * @param failure - the `{ ok: false, code, ... }` answer of a Host route.
     * @param t - the translator.
     * @returns the sentence.
     */
    function failureText(failure, t) {
      const code = failure?.code ?? 'failed'
      return t(DATA_FAILURES[code] ?? 'dataFailed', { code })
    }

    /**
     * The data-directory control: a button that opens the dialog in which the
     * person reads what the directory holds and confirms its deletion. The page
     * owns the uninstall dialog, so this control cannot be part of it.
     * @param props - `t` is the translator.
     * @returns the control and its dialog.
     */
    function DataCleanupAction({ t }) {
      const [open, setOpen] = useState(false)
      const [state, setState] = useState({ phase: 'idle' })
      const closeRef = useRef(null)
      const cancelRef = useRef(null)
      const titleId = 'dsh-ssh-data-title'

      // Every opening reads the directory again: the person may have changed it since the page was drawn.
      useEffect(() => {
        if (!open) return undefined
        let current = true
        setState({ phase: 'loading' })
        call(routes.data).then((answer) => {
          if (!current) return
          setState(answer.ok ? { phase: 'ready', info: answer.value } : { phase: 'failed', failure: answer })
        })
        return () => {
          current = false
        }
      }, [open])

      // Escape closes the dialog unless a deletion is in flight, which the Host cannot take back.
      useEffect(() => {
        if (!open) return undefined
        /** @param event - a key pressed while the dialog is open. */
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || state.phase === 'deleting') return
          event.stopPropagation()
          setOpen(false)
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [open, state.phase])

      // The safe answer takes the focus; once the directory is deleted or the read failed, the way to close does.
      useEffect(() => {
        if (!open) return
        if (state.phase === 'ready' && state.info?.exists === true) cancelRef.current?.focus()
        else if (state.phase !== 'deleting') closeRef.current?.focus()
      }, [open, state.phase])

      /** Ask the Host to delete the directory, and show what it answered. */
      const remove = () => {
        setState({ phase: 'deleting', info: state.info })
        call(routes.dataDelete, { confirm: true }).then((answer) => {
          setState(answer.ok ? { phase: 'deleted', info: answer.value } : { phase: 'failed', failure: answer })
        })
      }

      const close = () => setOpen(false)
      const info = state.phase === 'ready' || state.phase === 'deleting' ? state.info : undefined
      const canDelete = state.phase === 'ready' && state.info?.exists === true
      return [
        h('style', { key: 'data-style' }, DATA_CSS),
        h('button', {
          key: 'data-trigger',
          type: 'button',
          className: 'dsh-ssh-dataTrigger',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: () => setOpen(true),
        }, t('dataAction')),
        open ? h('div', {
          key: 'data-dialog',
          className: 'dsh-ssh-dataBackdrop',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && state.phase !== 'deleting') close()
          },
        },
        h('div', { className: 'dsh-ssh-dataDialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
          h('h2', { className: 'dsh-ssh-dataTitle', id: titleId }, t('dataTitle')),
          state.phase === 'loading' ? h('p', { className: 'dsh-ssh-dataText' }, t('dataLoading')) : null,
          state.phase === 'failed' ? h('p', { className: 'dsh-ssh-dataText dsh-ssh-dataWarn', role: 'alert' }, failureText(state.failure, t)) : null,
          info === undefined ? null : h('div', { className: 'dsh-ssh-dataFacts' },
            h('p', { className: 'dsh-ssh-dataText' }, t('dataDirectory')),
            h('p', { className: 'dsh-ssh-dataPath' }, String(info.directory ?? '')),
            h('p', { className: 'dsh-ssh-dataText' }, summaryOf(info, t)),
            info.outside?.length ? h('p', { className: 'dsh-ssh-dataText' }, t('dataOutside', { paths: info.outside.join(', ') })) : null),
          canDelete ? h('p', { className: 'dsh-ssh-dataText dsh-ssh-dataWarn' }, t('dataWarning')) : null,
          state.phase === 'deleting' ? h('p', { className: 'dsh-ssh-dataText', role: 'status' }, t('dataDeleting')) : null,
          state.phase === 'deleted' ? h('p', { className: 'dsh-ssh-dataText', role: 'status' }, t('dataDeleted')) : null,
          h('div', { className: 'dsh-ssh-dataFooter' },
            canDelete ? h('button', { type: 'button', className: 'dsh-ssh-dataButton', ref: cancelRef, onClick: close }, t('dataCancel')) : null,
            canDelete ? h('button', { type: 'button', className: 'dsh-ssh-dataButton', 'data-variant': 'danger', onClick: remove }, t('dataDelete')) : null,
            canDelete ? null : h('button', { type: 'button', className: 'dsh-ssh-dataButton', ref: closeRef, disabled: state.phase === 'deleting', onClick: close }, t('dataClose'))))) : null,
      ]
    }

    /**
     * The auto-trust row: edits the live `autoTrustHostKey` field of the Host
     * config row through `configForms`, so the setting applies without
     * remounting the plugin or closing its sessions.
     * @param props - the form snapshot, writer and translator.
     * @returns the auto-trust row.
     */
    function AutoTrustSettings({ t, form, setAutoTrust }) {
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)
      const ready = form.status === 'ready'
      const checked = form.value?.autoTrustHostKey === true
      const change = (event) => {
        const next = event.target.checked
        setFailed(false)
        setBusy(true)
        Promise.resolve(setAutoTrust(next)).then(
          (accepted) => { if (!accepted) setFailed(true) },
          () => { setFailed(true) },
        ).finally(() => { setBusy(false) })
      }
      return h('div', { className: 'dsh-ssh-settingsRow' },
        h('div', { className: 'dsh-ssh-settingsText' },
          h('div', { id: 'dsh-ssh-auto-trust-title', className: 'dsh-ssh-settingsTitle' }, t('settingsTitle')),
          h('p', { className: 'dsh-ssh-settingsNote' }, t('settingsDescription')),
          form.status === 'loading' ? h('p', { className: 'dsh-ssh-settingsNote', role: 'status' }, t('settingsLoading')) : null,
          form.status === 'unavailable' ? h('p', { className: 'dsh-ssh-settingsError', role: 'status' }, t('settingsUnavailable')) : null,
          ready && !form.writable ? h('p', { className: 'dsh-ssh-settingsNote', role: 'status' }, t('settingsReadOnly')) : null,
          failed ? h('p', { className: 'dsh-ssh-settingsError', role: 'alert' }, t('settingsSaveFailed')) : null),
        h('input', {
          type: 'checkbox',
          role: 'switch',
          className: 'dsh-ssh-settingsSwitch',
          checked,
          disabled: busy || !ready || !form.writable,
          'aria-labelledby': 'dsh-ssh-auto-trust-title',
          onChange: change,
        }))
    }

    /**
     * Show a stored byte or millisecond value in its settings unit, such as KB
     * or seconds, without a trailing ".0" for whole units.
     * @param value - the value as the Host stores it.
     * @param scale - how many stored units make one displayed unit.
     * @returns the text for the field.
     */
    function scaledTextOf(value, scale) {
      return String(value / scale)
    }

    /**
     * Read a settings field in its displayed unit and convert it to the stored
     * unit. Only numbers above zero are accepted; a converted value that is not
     * a positive safe integer (after rounding to the nearest stored unit) is
     * refused, so a blank or malformed draft never reaches the Host.
     * @param text - the text in the field.
     * @param scale - how many stored units make one displayed unit.
     * @returns the stored integer, or undefined when the text is not valid.
     */
    function scaledValueOf(text, scale) {
      const trimmed = String(text).trim()
      const pattern = scale === 1 ? /^\d+$/ : /^\d+(?:\.\d+)?$/
      if (!pattern.test(trimmed)) return undefined
      const number = Number(trimmed)
      if (!Number.isFinite(number) || number <= 0) return undefined
      const value = Math.round(number * scale)
      return Number.isSafeInteger(value) && value >= 1 ? value : undefined
    }

    /**
     * One live numeric setting. The value is edited as text, checked as a
     * positive number in its displayed unit, converted back to the stored unit,
     * and written when the field loses focus or Enter is pressed, so a
     * half-typed number is never saved. A blank or malformed value stays on the
     * page with a problem instead of being sent to the Host.
     * @param props - the form snapshot, writer, translator and field labels.
     * @returns the settings row.
     */
    function NumberSetting({ t, field, titleKey, noteKey, unitKey, scale, form, setSetting }) {
      const [draft, setDraft] = useState(undefined)
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)
      const [invalid, setInvalid] = useState(false)
      const ready = form.status === 'ready'
      const value = form.value?.[field]
      const shown = draft === undefined ? (typeof value === 'number' ? scaledTextOf(value, scale) : '') : draft
      const disabled = busy || !ready || !form.writable || typeof setSetting !== 'function'
      const titleId = `dsh-ssh-setting-${field}-title`
      const noteId = `dsh-ssh-setting-${field}-note`
      const errorId = `dsh-ssh-setting-${field}-error`
      const commit = () => {
        if (draft === undefined || disabled) return
        const next = scaledValueOf(draft, scale)
        if (next === undefined) {
          setInvalid(true)
          return
        }
        setInvalid(false)
        setFailed(false)
        if (next === value) {
          setDraft(undefined)
          return
        }
        setBusy(true)
        Promise.resolve().then(() => setSetting(field, next)).then(
          (accepted) => {
            if (accepted) setDraft(undefined)
            else setFailed(true)
          },
          () => { setFailed(true) },
        ).finally(() => { setBusy(false) })
      }
      const change = (event) => {
        setDraft(event.target.value)
        setInvalid(false)
        setFailed(false)
      }
      return h('div', { className: 'dsh-ssh-settingsRow' },
        h('div', { className: 'dsh-ssh-settingsText' },
          h('div', { id: titleId, className: 'dsh-ssh-settingsTitle' }, t(titleKey)),
          h('p', { id: noteId, className: 'dsh-ssh-settingsNote' }, t(noteKey)),
          invalid ? h('p', { id: errorId, className: 'dsh-ssh-settingsError', role: 'alert' }, t('settingsInvalidNumber')) : null,
          failed ? h('p', { className: 'dsh-ssh-settingsError', role: 'alert' }, t('settingsSaveFailed')) : null),
        h('div', { className: 'dsh-ssh-settingsControl' },
          h('input', {
            type: 'text',
            inputMode: scale === 1 ? 'numeric' : 'decimal',
            className: 'dsh-ssh-settingsNumber',
            value: shown,
            disabled,
            'aria-labelledby': titleId,
            'aria-describedby': invalid ? errorId : noteId,
            'aria-invalid': invalid ? 'true' : undefined,
            'data-invalid': invalid ? 'true' : undefined,
            onChange: change,
            onBlur: commit,
            onKeyDown: (event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              commit()
            },
          }),
          h('span', { className: 'dsh-ssh-settingsUnit', 'aria-hidden': 'true' }, t(unitKey))))
    }

    /**
     * The plugin Settings tab: the live auto-trust switch, the read-size,
     * timeout and terminal-size fields, and the data-directory cleanup control,
     * shown together below the plugin's header.
     * @param props - the injected config form, writer and translator.
     * @returns the settings tab content.
     */
    function PluginSettings(props) {
      const { t } = props
      const form = props.useAutoTrust(value => value)
      const number = (field, titleKey, noteKey, unitKey, scale) => h(NumberSetting, {
        t,
        field,
        titleKey,
        noteKey,
        unitKey,
        scale,
        form,
        setSetting: props.setSetting,
      })
      return h('div', { className: 'dsh-ssh-settings' },
        h('style', null, SETTINGS_CSS),
        h(AutoTrustSettings, { t, form, setAutoTrust: props.setAutoTrust }),
        h('div', { className: 'dsh-ssh-settingsGroup' },
          h('div', { className: 'dsh-ssh-settingsGroupTitle' }, t('settingsReadSize')),
          number('maxReadBytes', 'settingsMaxReadBytesTitle', 'settingsMaxReadBytesNote', 'settingsUnitKb', 1024)),
        h('div', { className: 'dsh-ssh-settingsGroup' },
          h('div', { className: 'dsh-ssh-settingsGroupTitle' }, t('settingsTime')),
          number('connectTimeoutMs', 'settingsConnectTimeoutTitle', 'settingsConnectTimeoutNote', 'settingsUnitSeconds', 1_000),
          number('suPromptTimeoutMs', 'settingsSuPromptTimeoutTitle', 'settingsSuPromptTimeoutNote', 'settingsUnitSeconds', 1_000),
          number('transferTimeoutMs', 'settingsTransferTimeoutTitle', 'settingsTransferTimeoutNote', 'settingsUnitSeconds', 1_000)),
        h('div', { className: 'dsh-ssh-settingsGroup' },
          h('div', { className: 'dsh-ssh-settingsGroupTitle' }, t('settingsTerminal')),
          number('cols', 'settingsColsTitle', 'settingsColsNote', 'settingsUnitColumns', 1),
          number('rows', 'settingsRowsTitle', 'settingsRowsNote', 'settingsUnitRows', 1)),
        h('div', { className: 'dsh-ssh-settingsRow' },
          h('div', { className: 'dsh-ssh-settingsText' },
            h('div', { className: 'dsh-ssh-settingsTitle' }, t('dataSectionTitle')),
            h('p', { className: 'dsh-ssh-settingsNote' }, t('dataSectionNote'))),
          h(DataCleanupAction, { t })))
    }

    return { PluginSettings, formatBytes, summaryOf, failureText, scaledTextOf, scaledValueOf }
  },
})
