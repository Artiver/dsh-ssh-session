/**
 * One host of the editor's list: a card that shows its form only while the
 * host is edited, and the field controls that form is drawn with. The card
 * summarizes the host with the form's arithmetic (`client.hosts-form.js`) and
 * reports every change back to the editor as an action; it keeps no state of
 * its own.
 * @module dsh-ssh-session/client.hosts-card
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  chunk: 'client.hosts-card.js',
  deps: ['./client.shared.js', './client.hosts-form.js'],
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { Button, Field, idOf, problemIdOf, textOfProblem } = require('./client.shared.js')
    const { summaryOfDraft } = require('./client.hosts-form.js')

    /**
     * One text or secret field of a host.
     * @param props - `draft`, `field`, `options`, `t`, `update`, `shown`, `busy`, `problem`.
     * @returns the field.
     */
    function FieldInput({ draft, field, options = {}, t, update, shown, busy, problem }) {
      const { secret = false, required = false, placeholder = '', inputMode } = options
      const id = idOf(draft.key, field)
      const problemId = problemIdOf(draft.key, field)
      const revealed = shown[id] === true
      const label = t(`field.${field}`)
      const control = h('input', {
        id,
        className: 'dsh-ssh-input',
        type: secret && !revealed ? 'password' : 'text',
        value: draft[field],
        placeholder,
        inputMode,
        autoComplete: secret ? 'new-password' : 'off',
        spellCheck: false,
        'data-invalid': problem ? 'true' : undefined,
        'aria-invalid': problem ? 'true' : undefined,
        'aria-required': required ? 'true' : undefined,
        'aria-describedby': problem ? problemId : undefined,
        disabled: busy,
        onChange: (event) => update({ type: 'edit', key: draft.key, field, value: event.target.value }),
      })
      return h(Field, { id, label, required, problemId, problem: problem ? textOfProblem(t, problem) : null },
        // The way to see a secret sits inside its field, so that the field lines up with the others.
        secret ? h('div', { className: 'dsh-ssh-secret' }, control, h('button', {
          type: 'button',
          className: 'dsh-ssh-reveal',
          'aria-pressed': revealed,
          'aria-label': revealed ? t('hideField', { field: label }) : t('showField', { field: label }),
          disabled: busy,
          onClick: () => update({ type: 'show', id }),
        }, revealed ? t('hide') : t('show'))) : control)
    }

    /**
     * One host of the list: a card that shows its form only while it is edited.
     * @param props - `draft`, `cardProblems`, `expanded`, `view`, `t`, `update`, `shown`, `busy`, `testing`, `onTest`.
     * @returns the card.
     */
    function HostCard({ draft, cardProblems, expanded, view, t, update, shown, busy, testing, onTest }) {
      const aliasId = idOf(draft.key, 'alias')
      const name = draft.alias.trim()
      const problemIn = (field) => cardProblems.find((problem) => problem.field === field) ?? null
      // A card with a problem stays open, so the field to correct is never hidden; the way to close it is left out.
      const hasProblems = cardProblems.length > 0
      const entryProblem = problemIn('entry')
      const proxyProblem = problemIn('proxy')
      const transferProblem = problemIn('fileTransfer')
      const connectionLabelId = `${idOf(draft.key, 'connection')}-label`
      const transferLabelId = `${idOf(draft.key, 'fileTransfer')}-label`
      // A problem in a field the su panel hides is still shown beside the toggle, so saving is never blocked silently.
      const hiddenRoot = draft.su
        ? []
        : cardProblems.filter((problem) => ['rootPassword', 'rootUsername', 'suPromptPattern'].includes(problem.field))
      const input = (field, options) => h(FieldInput, { draft, field, options, t, update, shown, busy, problem: problemIn(field) })
      const transferChoice = (mode) => h('label', {
        key: mode,
        className: 'dsh-ssh-option',
        'data-checked': draft.fileTransfer === mode ? 'true' : undefined,
      },
        h('input', {
          id: mode === 'scp' ? idOf(draft.key, 'fileTransfer') : `${idOf(draft.key, 'fileTransfer')}-${mode}`,
          type: 'radio',
          name: `${idOf(draft.key, 'fileTransfer')}-group`,
          value: mode,
          checked: draft.fileTransfer === mode,
          'aria-describedby': transferProblem ? problemIdOf(draft.key, 'fileTransfer') : undefined,
          'aria-invalid': transferProblem ? 'true' : undefined,
          disabled: busy,
          onChange: () => update({ type: 'edit', key: draft.key, field: 'fileTransfer', value: mode }),
        }),
        t(mode === 'scp' ? 'fileTransferScp' : 'fileTransferSftp'))
      const copyButton = h(Button, {
        disabled: !view.canCopy,
        label: name !== '' ? t('copyHost', { name }) : t('copyHostUntitled'),
        onClick: () => update({ type: 'copy', key: draft.key, now: Date.now() }),
      }, t('copy'))
      const testButton = h(Button, {
        id: idOf(draft.key, 'test'),
        disabled: !view.canTest || testing === true,
        label: name !== '' ? t('testHost', { name }) : t('testHostUntitled'),
        onClick: () => onTest(draft),
      }, testing === true ? t('testing') : t('test'))
      const removeButton = h(Button, {
        variant: 'danger',
        disabled: busy,
        label: name !== '' ? t('remove', { name }) : t('removeUntitled'),
        onClick: () => update({ type: 'remove', key: draft.key }),
      }, t('removeShort'))
      // A host that is not being edited is one line: its name, how the session reaches it, and what can be done with it.
      if (!expanded) {
        return h('li', { key: draft.key, className: 'dsh-ssh-host', 'data-expanded': 'false', role: 'group', 'aria-labelledby': aliasId },
          h('div', { className: 'dsh-ssh-cardHead' },
            h('div', { className: 'dsh-ssh-cardText' },
              h('p', { className: 'dsh-ssh-cardAlias', id: aliasId }, name !== '' ? name : t('untitledHost')),
              h('p', { className: 'dsh-ssh-cardSummary' }, summaryOfDraft(draft, t))),
            h('div', { className: 'dsh-ssh-hostActions' },
              h(Button, {
                id: idOf(draft.key, 'edit'),
                disabled: busy,
                label: name !== '' ? t('editHost', { name }) : t('editHostUntitled'),
                onClick: () => update({ type: 'expand', key: draft.key, open: true }),
              }, t('edit')),
              testButton,
              copyButton,
              removeButton)))
      }
      return h('li', { key: draft.key, className: 'dsh-ssh-host', 'data-expanded': 'true' },
        h('div', { className: 'dsh-ssh-hostBody', role: 'group', 'aria-labelledby': aliasId },
          h('div', { className: 'dsh-ssh-hostHead' },
            h('div', { className: 'dsh-ssh-alias' }, input('alias', { required: true, placeholder: t('aliasPlaceholder') })),
            h('div', { className: 'dsh-ssh-hostActions' },
              hasProblems ? null : h(Button, {
                disabled: busy,
                label: name !== '' ? t('collapseHost', { name }) : t('collapseHostUntitled'),
                onClick: () => update({ type: 'expand', key: draft.key, open: false }),
              }, t('collapse')),
              testButton,
              copyButton,
              removeButton)),
          entryProblem ? h('p', { className: 'dsh-ssh-problem' }, textOfProblem(t, entryProblem)) : null,
          // Where the host is: its address takes the room, its port is a short number.
          h('section', { key: 'connection', className: 'dsh-ssh-section', 'aria-labelledby': connectionLabelId },
            h('div', { className: 'dsh-ssh-sectionHead' },
              h('h3', { id: connectionLabelId, className: 'dsh-ssh-sectionTitle' }, t('sectionConnection'))),
            h('div', { className: 'dsh-ssh-sectionBody' },
              h('div', { className: 'dsh-ssh-gridHost' },
                input('host', { required: true }),
                input('port', { placeholder: t('portPlaceholder'), inputMode: 'numeric' })),
              h('div', { className: 'dsh-ssh-grid' },
                input('username', { required: true }),
                input('password', { required: true, secret: true })))),
          // The protocol used when the model uploads or downloads files on this host.
          h('section', { key: 'transfer', className: 'dsh-ssh-section' },
            h('div', { className: 'dsh-ssh-sectionHead' },
              h('h3', { id: transferLabelId, className: 'dsh-ssh-sectionTitle' }, t('fileTransfer'))),
            h('div', {
              className: 'dsh-ssh-options',
              role: 'radiogroup',
              'aria-labelledby': transferLabelId,
              'aria-describedby': transferProblem ? problemIdOf(draft.key, 'fileTransfer') : undefined,
            }, transferChoice('scp'), transferChoice('sftp')),
            transferProblem ? h('p', { key: 'file-transfer-problem', id: problemIdOf(draft.key, 'fileTransfer'), className: 'dsh-ssh-problem' }, textOfProblem(t, transferProblem)) : null,
            h('p', { className: 'dsh-ssh-note' }, t('fileTransferNote'))),
          // The hop between this Host and the SSH server. The proxy is optional and independent of su.
          h('section', { key: 'proxy', className: 'dsh-ssh-section', 'data-enabled': draft.proxyEnabled ? 'true' : 'false' },
            h('div', { className: 'dsh-ssh-sectionHead' },
              h('label', { className: 'dsh-ssh-sectionToggle' },
                h('input', {
                  id: idOf(draft.key, 'proxy'),
                  type: 'checkbox',
                  checked: draft.proxyEnabled,
                  'aria-describedby': proxyProblem ? problemIdOf(draft.key, 'proxy') : undefined,
                  'aria-invalid': proxyProblem ? 'true' : undefined,
                  disabled: busy,
                  onChange: () => update({ type: 'edit', key: draft.key, field: 'proxyEnabled', value: !draft.proxyEnabled }),
                }),
                h('span', { className: 'dsh-ssh-sectionTitle' }, t('proxy')))),
            proxyProblem ? h('p', { id: problemIdOf(draft.key, 'proxy'), className: 'dsh-ssh-problem' }, textOfProblem(t, proxyProblem)) : null,
            draft.proxyEnabled ? h('div', { className: 'dsh-ssh-sectionBody dsh-ssh-inset' },
              h('div', { className: 'dsh-ssh-gridHost' },
                input('proxyHost', { required: true, placeholder: t('proxyHostPlaceholder') }),
                input('proxyPort', { placeholder: t('proxyPortPlaceholder'), inputMode: 'numeric' })),
              h('div', { className: 'dsh-ssh-grid' },
                input('proxyUsername'),
                input('proxyPassword', { secret: true })),
              h('p', { className: 'dsh-ssh-note' }, t('proxyNote'))) : null),
          h('section', { key: 'root', className: 'dsh-ssh-section', 'data-enabled': draft.su ? 'true' : 'false' },
            h('div', { className: 'dsh-ssh-sectionHead' },
              h('label', { className: 'dsh-ssh-sectionToggle' },
                h('input', {
                  id: idOf(draft.key, 'su'),
                  type: 'checkbox',
                  checked: draft.su,
                  'aria-describedby': hiddenRoot.length === 0 ? undefined : hiddenRoot.map((problem) => problemIdOf(draft.key, problem.field)).join(' '),
                  disabled: busy,
                  onChange: () => update({ type: 'edit', key: draft.key, field: 'su', value: !draft.su }),
                }),
                h('span', { className: 'dsh-ssh-sectionTitle' }, t('su')))),
            ...hiddenRoot.map((problem) => h('p', { key: problem.field, id: problemIdOf(draft.key, problem.field), className: 'dsh-ssh-problem' }, textOfProblem(t, problem))),
            draft.su ? h('div', { className: 'dsh-ssh-sectionBody dsh-ssh-inset' },
              h('div', { className: 'dsh-ssh-grid' },
                input('rootUsername', { placeholder: t('rootUsernamePlaceholder') }),
                input('rootPassword', { required: true, secret: true })),
              // How the su prompt is told apart from ordinary output.
              input('suPromptPattern', { placeholder: t('suPromptPatternPlaceholder') })) : null)))
    }

    return { HostCard }
  },
})
