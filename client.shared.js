/**
 * What every part of the browser half needs: the Host routes in browser
 * relative form, the one caller that reaches them, the small helpers of the
 * editor's form, and the two controls its fields and buttons are drawn with.
 *
 * DSH serves this file as a package-local chunk of `client.js`: the entry and
 * the other chunks receive its exports through `require`, because the browser
 * loads every file of this package as a plain script that cannot `import`
 * another. See `client.js` for how the chunks are fetched.
 * @module dsh-ssh-session/client.shared
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.shared.js',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** The Host routes in browser-relative form: the same paths without their leading slash, by the operation that calls them. */
    const routes = {
      hosts: 'api/ssh-session.hosts',
      hostsText: 'api/ssh-session.hosts.text',
      hostsTemplate: 'api/ssh-session.hosts.template',
      hostsTest: 'api/ssh-session.hosts.test',
      hostsTrust: 'api/ssh-session.hosts.trust',
      data: 'api/ssh-session.data',
      dataDelete: 'api/ssh-session.data.delete',
    }
    /** How long a call waits for an answer before it reports that DSH cannot be reached. */
    const CALL_TIMEOUT_MS = 30_000

    /** @param value - anything. @returns whether it is a plain object. */
    const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

    /** @returns the answer of a call that could not reach the Host at all. */
    const unreachable = () => ({ ok: false, code: 'network' })

    /**
     * Call one Host route with the browser's own credential.
     * @param route - browser-relative path of the route.
     * @param body - the JSON body to post; omit it to read.
     * @param timeoutMs - how long to wait before giving up, the editor's default unless given.
     * @param signal - optional caller abort; the request also stops at the timeout.
     * @returns `{ ok: true, value }` with the route's answer, or `{ ok: false, code }` with what went wrong.
     */
    async function call(route, body, timeoutMs = CALL_TIMEOUT_MS, signal) {
      let response
      try {
        response = await fetch(route, {
          method: body === undefined ? 'GET' : 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: signal === undefined
            ? AbortSignal.timeout(timeoutMs)
            : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        })
      } catch {
        return { ok: false, code: 'network' }
      }
      const value = await response.json().catch(() => null)
      // An answer the panel cannot read is not the file, whatever its status says.
      if (response.ok) return isRecord(value) ? { ok: true, value } : { ok: false, code: 'unreadable' }
      return {
        ok: false,
        code: isRecord(value) && typeof value.error === 'string' ? value.error : 'http',
        status: response.status,
        detail: isRecord(value) && typeof value.detail === 'string' ? value.detail : undefined,
        problems: isRecord(value) && Array.isArray(value.problems) ? value.problems : undefined,
        ...(isRecord(value) && isRecord(value.hostKey) ? { hostKey: value.hostKey } : {}),
      }
    }

    /** The id of a field's control in the page. @param key - the form's key of a host. @param field - the field's name. */
    const idOf = (key, field) => `dsh-ssh-${key}-${field}`
    /** The id of the sentence under a field's control, which the control names for a screen reader. */
    const problemIdOf = (key, field) => `${idOf(key, field)}-problem`

    /** @param t - the translator. @param problem - a problem of a field. @returns the sentence for it, under the field. */
    function textOfProblem(t, problem) {
      return t(`problem.${problem.rule}`, { field: t(`field.${problem.field}`) })
    }

    /**
     * The button shape and its states, shared by the editor's buttons and the
     * data dialog's. The dialog sits on the plugin manager's page, which does
     * not render the editor's stylesheet, so both strings include this block.
     */
    const BUTTON_CSS = `
.dsh-ssh-button,.dsh-ssh-dataTrigger,.dsh-ssh-dataButton{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-md,6px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap}
.dsh-ssh-button:disabled,.dsh-ssh-dataButton:disabled{opacity:.6;cursor:default}
.dsh-ssh-button:focus-visible,.dsh-ssh-dataTrigger:focus-visible,.dsh-ssh-dataButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
@media (hover: hover){
.dsh-ssh-button:hover:not(:disabled),.dsh-ssh-dataTrigger:hover,.dsh-ssh-dataButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2)))}
}
`.trim()

    /** A text button; `variant` is `primary`, `danger`, or omitted for a bordered one. */
    function Button({ id, variant, onClick, disabled, label, children }) {
      return h('button', {
        id,
        type: 'button',
        className: 'dsh-ssh-button',
        'data-variant': variant,
        disabled: disabled === true,
        'aria-label': label,
        onClick,
      }, children)
    }

    /** A labelled field with the problem found in it, if any. A field the file needs is marked with a star. */
    function Field({ id, label, required = false, problemId, problem, children }) {
      return h('div', { className: 'dsh-ssh-field' },
        h('label', { className: 'dsh-ssh-label', htmlFor: id }, label, required ? h('span', { className: 'dsh-ssh-required', 'aria-hidden': 'true' }, '*') : null),
        children,
        problem ? h('p', { className: 'dsh-ssh-problem', id: problemId }, problem) : null)
    }

    return { routes, CALL_TIMEOUT_MS, isRecord, unreachable, call, idOf, problemIdOf, textOfProblem, BUTTON_CSS, Button, Field }
  },
})
