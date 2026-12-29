/**
 * dsh-ssh-session, browser half: the host-file editor, opened from the sidebar.
 *
 * The Web client renders the editor as a global panel in the shell's central
 * column. The `sidebar.panellist` entry registered here adds one icon row to the
 * sidebar, labelled SSH 主机 (SSH hosts), and selects the `main` panel registered
 * under the same id — the entry point the Plugins and Automation tasks rows use.
 * The editor reads and writes the host file through the routes the Host half
 * registers (`lib/web/host-editor.js`). The rules of a host entry are checked
 * there, because sessions are opened under the same rules; this package keeps
 * the form and words the problems it is answered.
 *
 * It also registers a `/` input-trigger source: typing `/ssh` (or `/ssh-<prefix>`)
 * in the composer offers the configured hosts as `/ssh-<alias>` rows, and
 * picking one inserts a reference chip (like a file mention) that displays
 * `ssh-<alias>` and serializes to `ssh/<alias>` for the model.
 *
 * The bundle is a plain script: no build step and no JSX. React comes from the
 * browser's module table, and nothing is imported from the DSH installation.
 * DSH concatenates this file with other plugins' entries into one script, so a
 * file of this package cannot `import` another. The parts that are needed only
 * once a page is open therefore live in package-local chunks beside this file,
 * named `client.<name>.js` and registered the same way: the loader fetches a
 * chunk when `require.async` first names it, and a chunk receives another chunk
 * through `require`. The dictionary stays here because the sidebar's row is
 * worded as soon as the plugin starts; everything else is drawn by a chunk.
 * @module dsh-ssh-session/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace of the editor's dictionary. */
    const NS = 'sshSession'
    /** The global panel id: the sidebar entry's id and the `main` slot key it selects. */
    const PANEL_ID = 'ssh-hosts'
    /** Where the row sits among the sidebar's panel rows, after Plugins (0) and Automation tasks (10). */
    const PANEL_ORDER = 20
    /** The package name of this plugin: the detail page the Settings tab belongs to. */
    const PLUGIN_PACKAGE = 'dsh-ssh-session'
    /** The Host config row whose live fields the Settings tab edits. */
    const SETTINGS_NAMESPACE = 'ssh-session-backend'
    /** How long the Test button waits: connect, su and the command each have their own deadline. */
    const TEST_TIMEOUT_MS = 90_000
    /** The input-trigger source name the SSH reference chips and their icon slot belong to. */
    const SSH_SOURCE = 'ssh'

    /** The `/ssh` query: `/ssh` itself or `/ssh-<prefix>`; every other query belongs to other sources. */
    const SLASH_QUERY = /^ssh(?:-(.*))?$/i

    /**
     * The alias prefix a `/` query asks for, or null when the query is not an SSH query.
     * @param query - the text between the slash and the caret.
     * @returns the lowercase prefix to filter aliases with (empty for `/ssh`), or null.
     */
    function slashPrefix(query) {
      const match = SLASH_QUERY.exec(query)
      return match === null ? null : (match[1] ?? '').toLowerCase()
    }

    /**
     * The address the menu shows beside one host: its configured host name or
     * IP, with a non-default port when the entry sets one.
     * @param entry - the host entry as the file holds it.
     * @returns the address, or undefined when the entry has no host.
     */
    function hostAddressOf(entry) {
      if (typeof entry !== 'object' || entry === null || typeof entry.host !== 'string' || entry.host === '') return undefined
      const port = typeof entry.port === 'number' || typeof entry.port === 'string' ? entry.port : undefined
      return port === undefined || port === '' || port === 22 || port === '22'
        ? entry.host
        : `${entry.host}:${port}`
    }

    /**
     * The menu rows for one `/` query over the configured hosts.
     * @param query - the live query.
     * @param hosts - the configured host entries, each with its alias.
     * @param label - the translator of the dictionary.
     * @returns the candidates; none when the query is not an SSH query or no alias matches.
     */
    function slashCandidates(query, hosts, label) {
      const prefix = slashPrefix(query)
      if (prefix === null) return []
      return hosts
        .filter((host) => typeof host?.alias === 'string' && host.alias.toLowerCase().startsWith(prefix))
        .map((host) => ({
          name: `ssh-${host.alias}`,
          section: label('slashSection'),
          description: hostAddressOf(host.entry),
          value: host.alias,
        }))
    }

    /**
     * What picking one SSH row does: replace the typed `/ssh...` token with a
     * reference chip like the file mentions the composer already shows. The
     * chip displays `ssh-<alias>`, copies as `/ssh-<alias>`, and the codec
     * serializes it to `ssh/<alias>` for the model.
     * @param pick - the pick event from the trigger pipeline.
     * @returns the reference insertion, or undefined for a row without an alias.
     */
    function slashPick(pick) {
      const alias = pick?.candidate?.value
      if (typeof alias !== 'string' || alias === '') return undefined
      return {
        insert: {
          source: SSH_SOURCE,
          ref: `ssh/${alias}`,
          label: `ssh-${alias}`,
          appearance: 'session',
          clipboardText: `/ssh-${alias}`,
        },
      }
    }

    /**
     * The terminal-window glyph shared by the sidebar entry and the reference chip.
     * @param props - the square edge and the optional placement class.
     * @returns the icon element.
     */
    function TerminalGlyph({ size, className }) {
      const edge = typeof size === 'number' ? size : 16
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        fill: 'none',
        className,
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('rect', { x: 1.5, y: 2.75, width: 13, height: 10.5, rx: 2.25, stroke: 'currentColor', strokeWidth: 1.4 }),
      h('path', { d: 'M4.6 6.4 6.4 8l-1.8 1.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('path', { d: 'M8.6 9.6h3', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
    }

    /**
     * The sidebar entry's glyph: a terminal window with a prompt, at the size the
     * sidebar asks for. The row owns the accessible name and the selected state;
     * the glyph only follows the row's color.
     * @param props - the square edge the sidebar asks for.
     * @returns the icon element.
     */
    function HostsPanelIcon({ size }) {
      return h(TerminalGlyph, { size })
    }

    /**
     * The reference chip's glyph: the same terminal window, at the size and
     * placement the chip passes. The chip owns the accessible label and color.
     * @param props - the square edge and placement class from the chip.
     * @returns the icon element.
     */
    function HostReferenceIcon({ size, className }) {
      return h(TerminalGlyph, { size, className })
    }

    /**
     * A component whose body lives in a chunk of this package: nothing is drawn
     * until the chunk has arrived, then the chunk's component is drawn in its place.
     * @param chunk - the chunk's file name.
     * @param name - the component's export in the chunk.
     * @returns the component to register in a slot.
     */
    function fromChunk(chunk, name) {
      const Loaded = React.lazy(async () => ({ default: (await require.async(`./${chunk}`))[name] }))
      return (props) => h(React.Suspense, { fallback: null }, h(Loaded, props))
    }

    const zh = {
      title: 'SSH 主机',
      count: '{n} 台主机',
      countOne: '1 台主机',
      file: '主机文件：{path}',
      fileMissing: '文件还不存在，保存时会创建。',
      suNote: '勾选 su 的主机在登录后切换到 root；不勾选时会话以登录账号的身份运行。以 root 登录的主机不需要勾选。',
      sectionConnection: '连接',
      fileTransfer: '文件传输方式',
      fileTransferScp: 'SCP',
      fileTransferSftp: 'SFTP',
      fileTransferNote: '传输使用登录账号，不经过 su',
      noHosts: '还没有主机。添加一台后，模型就能用 ssh/<别名> 打开它的会话。',
      loading: '正在读取主机文件…',
      loadFailed: '无法读取主机文件（{code}）。',
      retry: '重试',
      add: '添加主机',
      remove: '删除主机 {name}',
      removeUntitled: '删除这台主机',
      removeShort: '删除',
      edit: '修改',
      editHost: '修改主机 {name}',
      editHostUntitled: '修改这台主机',
      collapse: '收起',
      collapseHost: '收起主机 {name}',
      collapseHostUntitled: '收起这台主机',
      untitledHost: '未命名主机',
      summaryEmpty: '还没有填写主机地址',
      summaryScp: 'SCP 传输',
      summarySftp: 'SFTP 传输',
      summarySu: '切换到 root',
      copy: '复制',
      copyHost: '复制主机 {name}，新主机的别名带上时间戳',
      copyHostUntitled: '复制这台主机，新主机的别名带上时间戳',
      test: '测试',
      testing: '测试中…',
      testHost: '测试主机 {name} 的连通性',
      testHostUntitled: '测试这台主机的连通性',
      tested: '连接成功，id：{output}',
      testFailed: '连接失败：{detail}',
      hostKeyChanged: '主机指纹与首次连接时记录的不同。原指纹：{previous}；当前指纹：{presented}。确认这是你刚更新或重装的主机后，再信任新指纹。',
      hostKeyUnknown: '严格信任策略下这台主机还没有被信任。当前指纹：{presented}。确认这是你要连接的主机后，再信任此指纹。',
      hostKeyTrusted: '已信任主机指纹 {fingerprint}，现在可以重新连接。',
      hostKeyConflict: '主机指纹在测试后又发生了变化，请重新测试后再确认。',
      hostKeyWriteFailed: '无法写入信任库（{detail}）。',
      trustHostKey: '信任主机指纹',
      settingsTitle: '自动信任主机指纹',
      settingsDescription: '开启后，首次连接、主机指纹变化以及严格策略下的未知主机都会自动信任并更新信任库，不再弹窗或拒绝。这会绕过主机指纹校验，只应在可信环境中使用。',
      settingsLoading: '正在读取设置…',
      settingsUnavailable: '当前 DSH 无法提供插件设置。',
      settingsReadOnly: '当前部署不能修改设置。',
      settingsSaveFailed: '保存失败，请重试。',
      settingsInvalidNumber: '请输入大于 0 的数字。',
      settingsUnitKb: 'KB',
      settingsUnitSeconds: '秒',
      settingsUnitColumns: '列',
      settingsUnitRows: '行',
      settingsReadSize: '读取大小',
      settingsMaxReadBytesTitle: '单次返回上限',
      settingsMaxReadBytesNote: '单次 terminal_send 输出和打开会话时的初始输出最多返回给模型的字节上限，以 KB 显示（maxReadBytes，1 KB = 1024 字节）。超出时只保留最新内容并标记 truncated，可用 terminal_read 分页查看更早的输出。',
      settingsTime: '时间设置',
      settingsConnectTimeoutTitle: '连接超时',
      settingsConnectTimeoutNote: '建立 SSH 连接的总时限，以秒显示（connectTimeoutMs）。配置代理时包含代理拨号和 SSH 握手。',
      settingsSuPromptTimeoutTitle: 'su 提示等待超时',
      settingsSuPromptTimeoutNote: '等待 su 密码提示出现的时限，以秒显示（suPromptTimeoutMs）。',
      settingsTransferTimeoutTitle: '文件传输超时',
      settingsTransferTimeoutNote: '单次文件上传或下载的总时限，以秒显示（transferTimeoutMs）。',
      settingsTerminal: '终端大小',
      settingsColsTitle: '终端列数',
      settingsColsNote: '远端终端会话的宽度（cols）。',
      settingsRowsTitle: '终端行数',
      settingsRowsNote: '远端终端会话的高度（rows）。',
      dataSectionTitle: 'SSH 会话数据',
      dataSectionNote: '主机配置和已知主机指纹保存在数据目录；卸载插件不会删除它们，可以在这里清理。',
      copied: '已复制为 {name}，保存后才会写入文件。',
      removed: '已从列表移除主机 {name}，保存后才会改动文件。',
      removedUntitled: '已从列表移除这台主机，保存后才会改动文件。',
      undo: '撤销',
      reload: '重新加载',
      discardReload: '放弃修改并重新加载',
      keepEditing: '继续编辑',
      confirmReload: '重新加载会丢弃这里未保存的修改。',
      save: '保存',
      saveText: '保存 JSON',
      saving: '正在保存…',
      template: '模板',
      import: '导入',
      templateSaved: '已保存模板 {name}。',
      templateFailed: '无法读取模板文件（{detail}）。',
      templateSaveFailed: '无法保存模板文件（{detail}）。',
      imported: '已导入 {n} 台主机，保存后才会写入文件。',
      importedReplaced: '已导入 {n} 台主机，其中 {m} 台覆盖了同名主机；保存后才会写入文件。',
      importNotJson: '这个文件不是有效的 JSON，没有导入。',
      importNoHosts: '文件的顶层需要是含有 "hosts" 对象的 JSON，没有导入。',
      importNotObject: '主机 {name} 的条目不是对象，没有导入。',
      importEmpty: '这个文件里没有主机，没有导入。',
      importTooLarge: '文件太大，没有导入。',
      importUnreadable: '无法读取这个文件，没有导入。',
      export: '导出',
      exported: '已导出 {n} 台主机到 {name}。',
      exportInvalid: '有主机没有别名，或者有多台主机使用了同一个别名。导出前请先修正，否则导出的文件会少一台主机。',
      exportSaveFailed: '无法保存导出的主机文件（{detail}）。',
      dataAction: '删除数据',
      dataTitle: '删除 SSH 会话数据？',
      dataLoading: '正在读取数据目录…',
      dataDirectory: '数据目录',
      dataSummary: '{n} 个文件，共 {size}',
      dataSummaryOne: '1 个文件，共 {size}',
      dataEmpty: '数据目录不存在，没有可删除的内容。',
      dataWarning: '主机配置和已知主机指纹会被永久删除，无法恢复。卸载插件不会删除这个目录：先在这里删除，再卸载插件。',
      dataOutside: '这些配置在数据目录之外，不会被删除：{paths}',
      dataCancel: '取消',
      dataDelete: '删除',
      dataDeleting: '正在删除…',
      dataDeleted: '数据目录已删除。',
      dataClose: '关闭',
      dataNetwork: '无法连接 DSH，请稍后重试。',
      dataUnreadable: 'DSH 的回答无法读取。请刷新页面后重试。',
      dataNotDirectory: '数据目录的位置上有一个符号链接或文件，没有删除。请检查后再试。',
      dataUnsafe: 'DSH 拒绝删除这个目录：它不是插件自己的数据目录。',
      dataNotConfirmed: '删除请求缺少确认，没有删除。',
      dataFailed: '操作失败（{code}）。',
      dirty: '有未保存的修改，离开页面前请保存。',
      saved: '已保存，从下一次模型请求起生效。',
      changed: '主机文件在编辑期间被修改。重新加载会丢弃这里的修改，请先记下需要保留的内容。',
      invalid: '有 {n} 处需要修正，已标在对应的字段下。',
      writeFailed: '无法写入主机文件（{detail}）。请检查文件是否只读、是否被其他程序打开，以及文件夹是否允许写入。',
      network: '无法连接 DSH，请稍后重试。',
      http: 'DSH 没有接受这次请求（{status}）。',
      unreadable: 'DSH 的回答无法读取。请刷新页面后重试。',
      saveNotJson: '这段文本不是有效的 JSON，没有保存。',
      saveNoHosts: '文本的顶层需要是含有 "hosts" 对象的 JSON，没有保存。',
      rawLabel: '主机文件的 JSON 内容',
      notJson: '主机文件不是有效的 JSON。可以直接修改下面的内容，然后保存。',
      noHostsRecord: '主机文件的顶层需要是含有 "hosts" 对象的 JSON。可以直接修改下面的内容，然后保存。',
      entryNotObject: '主机 {name} 的条目不是对象。可以直接修改下面的内容，然后保存。',
      su: '登录后用 su 切换到 root',
      proxy: '通过 SOCKS5 代理连接',
      proxyNote: '仅支持 SOCKS5；目标主机名交给代理解析。代理账号和密码可留空，此时不使用认证；代理密码和登录密码一样保存在主机文件中。',
      summaryProxy: '经 SOCKS5 代理',
      show: '显示',
      hide: '隐藏',
      showField: '显示{field}',
      hideField: '隐藏{field}',
      aliasPlaceholder: '模型用它指定这台主机，例如 nas',
      portPlaceholder: '22',
      proxyHostPlaceholder: '127.0.0.1',
      proxyPortPlaceholder: '1080',
      rootUsernamePlaceholder: 'root',
      suPromptPatternPlaceholder: '留空时匹配行尾的 password: 或“密码：”',
      'field.alias': '别名',
      'field.host': '主机',
      'field.port': '端口',
      'field.username': '登录账号',
      'field.password': '登录密码',
      'field.rootUsername': 'root 账号',
      'field.rootPassword': 'root 密码',
      'field.suPromptPattern': 'su 提示符正则',
      'field.fileTransfer': '文件传输方式',
      'field.proxy': '代理',
      'field.proxyHost': '代理地址',
      'field.proxyPort': '代理端口',
      'field.proxyUsername': '代理账号',
      'field.proxyPassword': '代理密码',
      'field.entry': '条目',
      'problem.required': '{field}不能为空。',
      'problem.port': '端口必须是 1 到 65535 的整数。',
      'problem.account': 'root 账号只能使用字母、数字、下划线和连字符，并以字母或下划线开头。',
      'problem.regex': 'su 提示符正则不是有效的正则表达式。',
      'problem.transfer': '文件传输方式必须是 scp 或 sftp。',
      'problem.alias': '别名只能使用字母、数字、点、下划线和连字符，并以字母或数字开头。',
      'problem.duplicate': '这个别名已被另一台主机使用。',
      'problem.rootPassword': 'root 密码不能为空，请填写，或者取消勾选 su。',
      'problem.proxyObject': '代理配置需要是一个对象。',
      'problem.proxyType': '代理类型必须是 socks5。',
      'problem.proxyUsername': '填写代理密码时必须同时填写代理账号。',
      'problem.proxyPassword': '代理密码必须是文本。',
      'problem.object': '这个条目需要是一个对象。',
      slashSection: 'SSH 主机',
    }

    const en = {
      title: 'SSH hosts',
      count: '{n} hosts',
      countOne: '1 host',
      file: 'Host file: {path}',
      fileMissing: 'The file does not exist yet. Saving creates it.',
      suNote: 'A host with su checked switches to root after login; without it the session runs as the login account. A host that is logged in to as root does not need it.',
      sectionConnection: 'Connection',
      fileTransfer: 'File transfer protocol',
      fileTransferScp: 'SCP',
      fileTransferSftp: 'SFTP',
      fileTransferNote: 'SCP runs remote scp over SSH exec and does not need the SFTP subsystem; SFTP uses the SSH SFTP subsystem. Transfers run as the login account, not through su.',
      noHosts: 'No hosts yet. Add one and the model can open a session on it with ssh/<alias>.',
      loading: 'Reading the host file…',
      loadFailed: 'The host file could not be read ({code}).',
      retry: 'Retry',
      add: 'Add host',
      remove: 'Remove host {name}',
      removeUntitled: 'Remove this host',
      removeShort: 'Remove',
      edit: 'Edit',
      editHost: 'Edit host {name}',
      editHostUntitled: 'Edit this host',
      collapse: 'Collapse',
      collapseHost: 'Collapse host {name}',
      collapseHostUntitled: 'Collapse this host',
      untitledHost: 'Untitled host',
      summaryEmpty: 'No address yet',
      summaryScp: 'SCP transfer',
      summarySftp: 'SFTP transfer',
      summarySu: 'su to root',
      copy: 'Copy',
      copyHost: 'Copy host {name}; the copy gets a time stamp in its alias',
      copyHostUntitled: 'Copy this host; the copy gets a time stamp in its alias',
      test: 'Test',
      testing: 'Testing…',
      testHost: 'Test the connection to host {name}',
      testHostUntitled: 'Test the connection to this host',
      tested: 'Connected; id: {output}',
      testFailed: 'Connection failed: {detail}',
      hostKeyChanged: 'The host key differs from the one recorded on the first connection. Recorded: {previous}; current: {presented}. If you updated or reinstalled this host, confirm that you trust the new key.',
      hostKeyUnknown: 'The strict trust policy does not trust this host yet. Current fingerprint: {presented}. Confirm that this is the host you want to reach before trusting it.',
      hostKeyTrusted: 'Trusted the host key {fingerprint}. You can connect again now.',
      hostKeyConflict: 'The host key changed again after the test. Test the connection again before trusting it.',
      hostKeyWriteFailed: 'The trust store could not be written ({detail}).',
      trustHostKey: 'Trust host key',
      settingsTitle: 'Automatically trust host keys',
      settingsDescription: 'When enabled, first contacts, changed host keys, and unknown hosts under the strict policy are trusted and recorded automatically without prompts or rejections. This bypasses host-key verification and is only for trusted environments.',
      settingsLoading: 'Reading settings…',
      settingsUnavailable: 'Plugin settings are not available in this DSH deployment.',
      settingsReadOnly: 'Settings cannot be changed in this deployment.',
      settingsSaveFailed: 'Could not save. Please try again.',
      settingsInvalidNumber: 'Enter a number greater than zero.',
      settingsUnitKb: 'KB',
      settingsUnitSeconds: 's',
      settingsUnitColumns: 'cols',
      settingsUnitRows: 'rows',
      settingsReadSize: 'Read size',
      settingsMaxReadBytesTitle: 'Maximum returned size',
      settingsMaxReadBytesNote: 'Upper bound in bytes for one terminal_send output and the initial output when a session opens, shown in KB (maxReadBytes; 1 KB = 1024 bytes). Larger output keeps only the newest part and is marked truncated; terminal_read pages the rest.',
      settingsTime: 'Timeouts',
      settingsConnectTimeoutTitle: 'Connection timeout',
      settingsConnectTimeoutNote: 'Total limit for establishing the SSH connection, shown in seconds (connectTimeoutMs). Includes proxy dialing and the SSH handshake when a proxy is configured.',
      settingsSuPromptTimeoutTitle: 'su prompt timeout',
      settingsSuPromptTimeoutNote: 'How long to wait for the su password prompt, shown in seconds (suPromptTimeoutMs).',
      settingsTransferTimeoutTitle: 'Transfer timeout',
      settingsTransferTimeoutNote: 'Total limit for one file upload or download, shown in seconds (transferTimeoutMs).',
      settingsTerminal: 'Terminal size',
      settingsColsTitle: 'Terminal columns',
      settingsColsNote: 'Width of the remote terminal session (cols).',
      settingsRowsTitle: 'Terminal rows',
      settingsRowsNote: 'Height of the remote terminal session (rows).',
      dataSectionTitle: 'SSH session data',
      dataSectionNote: 'Host configuration and known-host fingerprints are kept in the data directory; uninstalling the plugin does not remove them, so delete them here.',
      copied: 'Copied as {name}. It is written to the file when you save.',
      removed: 'Removed host {name} from the list. The file changes only when you save.',
      removedUntitled: 'Removed this host from the list. The file changes only when you save.',
      undo: 'Undo',
      reload: 'Reload',
      discardReload: 'Discard changes and reload',
      keepEditing: 'Keep editing',
      confirmReload: 'Reloading discards the changes made here that are not saved.',
      save: 'Save',
      saveText: 'Save JSON',
      saving: 'Saving…',
      template: 'Download template',
      import: 'Import',
      templateSaved: 'Saved {name}.',
      templateFailed: 'The template file could not be read ({detail}).',
      templateSaveFailed: 'The template file could not be saved ({detail}).',
      imported: 'Imported {n} hosts. They are written to the file when you save.',
      importedReplaced: 'Imported {n} hosts, {m} of which replaced hosts of the same name. They are written to the file when you save.',
      importNotJson: 'The file is not valid JSON, so nothing was imported.',
      importNoHosts: 'The file must be a JSON object with a "hosts" object, so nothing was imported.',
      importNotObject: 'The entry of host {name} is not an object, so nothing was imported.',
      importEmpty: 'The file has no hosts, so nothing was imported.',
      importTooLarge: 'The file is too large, so nothing was imported.',
      importUnreadable: 'The file could not be read, so nothing was imported.',
      export: 'Export',
      exported: 'Exported {n} hosts to {name}.',
      exportInvalid: 'A host has no alias, or more than one host uses the same alias. Fix that before exporting, or the file would lose a host.',
      exportSaveFailed: 'The exported host file could not be saved ({detail}).',
      dataAction: 'Delete data…',
      dataTitle: 'Delete SSH session data?',
      dataLoading: 'Reading the data directory…',
      dataDirectory: 'Data directory',
      dataSummary: '{n} files, {size} in total',
      dataSummaryOne: '1 file, {size} in total',
      dataEmpty: 'The data directory does not exist; there is nothing to delete.',
      dataWarning: 'The host configuration and known-host fingerprints are deleted permanently and cannot be recovered. Uninstalling the plugin does not delete this directory: delete it here first, then uninstall.',
      dataOutside: 'These files are outside the data directory and are not deleted: {paths}',
      dataCancel: 'Cancel',
      dataDelete: 'Delete',
      dataDeleting: 'Deleting…',
      dataDeleted: 'The data directory was deleted.',
      dataClose: 'Close',
      dataNetwork: 'DSH cannot be reached. Try again shortly.',
      dataUnreadable: 'The answer from DSH could not be read. Refresh the page and try again.',
      dataNotDirectory: 'A symbolic link or file occupies the data directory path, so nothing was deleted. Check it and try again.',
      dataUnsafe: 'DSH refused to delete the directory: this is not the plugin data directory.',
      dataNotConfirmed: 'The delete request carried no confirmation, so nothing was deleted.',
      dataFailed: 'The operation failed ({code}).',
      dirty: 'Unsaved changes. Save them before you leave this page.',
      saved: 'Saved. It applies from the next model request.',
      changed: 'The host file changed while you were editing it. Reloading discards your edits here, so note what you want to keep first.',
      invalid: '{n} problems need fixing. Each is marked under its field.',
      writeFailed: 'The host file could not be written ({detail}). Check that the file is not read-only or open in another program, and that its folder is writable.',
      network: 'DSH cannot be reached. Try again shortly.',
      http: 'DSH did not accept the request ({status}).',
      unreadable: 'The answer from DSH could not be read. Refresh the page and try again.',
      saveNotJson: 'The text is not valid JSON, so nothing was saved.',
      saveNoHosts: 'The text must be a JSON object with a "hosts" object, so nothing was saved.',
      rawLabel: 'JSON content of the host file',
      notJson: 'The host file is not valid JSON. You can change the text below and save it.',
      noHostsRecord: 'The host file must be a JSON object with a "hosts" object. You can change the text below and save it.',
      entryNotObject: 'The entry of host {name} is not an object. You can change the text below and save it.',
      su: 'Switch to root with su after login',
      proxy: 'Connect through a SOCKS5 proxy',
      proxyNote: 'Only SOCKS5 is supported; the proxy resolves the target hostname. Leave the proxy user and password blank for no authentication; the proxy password is kept in the host file like the login password.',
      summaryProxy: 'via SOCKS5',
      show: 'Show',
      hide: 'Hide',
      showField: '{field}: show',
      hideField: '{field}: hide',
      aliasPlaceholder: 'The model names the host with it, e.g. nas',
      portPlaceholder: '22',
      proxyHostPlaceholder: '127.0.0.1',
      proxyPortPlaceholder: '1080',
      rootUsernamePlaceholder: 'root',
      suPromptPatternPlaceholder: 'Default: a line ending in "password:" or "密码："',
      'field.alias': 'Alias',
      'field.host': 'Host',
      'field.port': 'Port',
      'field.username': 'Login user',
      'field.password': 'Login password',
      'field.rootUsername': 'Root user',
      'field.rootPassword': 'Root password',
      'field.suPromptPattern': 'su prompt pattern',
      'field.fileTransfer': 'File transfer protocol',
      'field.proxy': 'Proxy',
      'field.proxyHost': 'Proxy host',
      'field.proxyPort': 'Proxy port',
      'field.proxyUsername': 'Proxy user',
      'field.proxyPassword': 'Proxy password',
      'field.entry': 'Entry',
      'problem.required': '{field} is required.',
      'problem.port': 'Port must be an integer from 1 to 65535.',
      'problem.account': 'A root user may use letters, digits, "_" and "-", and starts with a letter or "_".',
      'problem.regex': 'The su prompt pattern is not a valid regular expression.',
      'problem.transfer': 'The file transfer protocol must be scp or sftp.',
      'problem.alias': 'An alias may use letters, digits, ".", "_" and "-", and starts with a letter or digit.',
      'problem.duplicate': 'Another host uses this alias.',
      'problem.rootPassword': 'Enter the root password, or turn su off.',
      'problem.proxyObject': 'The proxy setting must be an object.',
      'problem.proxyType': 'The proxy type must be socks5.',
      'problem.proxyUsername': 'Enter the proxy user when a proxy password is set.',
      'problem.proxyPassword': 'The proxy password must be text.',
      'problem.object': 'The entry must be an object.',
      slashSection: 'SSH hosts',
    }

    return {
      inject: ['slots', 'locale', 'inputTriggers'],
      /**
       * Register the dictionary, the `/ssh` input-trigger source, the editor as a
       * global panel with the sidebar entry that opens it, and the Settings tab.
       * @param ctx - the browser plugin's context.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ssh-session: dictionaries')
        // The sidebar projects a row's label whenever it renders, so the thunk follows the active language.
        const label = ctx.locale.bind(NS)
        // The shared chunk holds the route names and the caller of the Host; it is fetched as the plugin starts,
        // so the `/ssh` menu has it by the first keystroke and a page's first operation does not wait for it.
        // A missing shared chunk keeps every page from loading as well, so nothing below is asked to run without it.
        const ready = require.async('./client.shared.js').catch(() => null)
        /** Call one Host route once the shared chunk has arrived, with the arguments the route takes. */
        const through = (route, ...args) => ready.then((shared) => shared.call(shared.routes[route], ...args))

        // Typing `/ssh` (or `/ssh-<prefix>`) in the composer lists the configured
        // hosts as `/ssh-<alias>` rows. Picking one inserts a reference chip
        // whose serialized form is `ssh/<alias>`, so Enter sends that host type
        // to the model as an ordinary user message; no command is executed.
        ctx.effect(() => ctx.inputTriggers.registerSource({
          trigger: '/',
          name: SSH_SOURCE,
          order: 10,
          showGroupTitle: false,
          async candidates(_session, req) {
            if (slashPrefix(req.query) === null) return []
            const shared = await ready
            // Without the shared chunk there is no way to the Host, so the menu stays empty.
            if (shared === null) return []
            const { call, isRecord, routes, CALL_TIMEOUT_MS } = shared
            const answer = await call(routes.hosts, undefined, CALL_TIMEOUT_MS, req.signal)
            if (!answer.ok || !isRecord(answer.value) || !Array.isArray(answer.value.hosts)) return []
            // A host with a problem is not registered by the Host, so offering it
            // would only lead to a failed terminal_open.
            const problems = Array.isArray(answer.value.problems) ? answer.value.problems : []
            const invalid = new Set(problems.map((problem) => problem?.index).filter((index) => Number.isInteger(index)))
            const hosts = answer.value.hosts.filter((host, index) => isRecord(host) && !invalid.has(index))
            return slashCandidates(req.query, hosts, label)
          },
          onPick: slashPick,
          codec: {
            clipboardText: (ref) => (ref.startsWith('ssh/') ? `/${ref.replace('/', '-')}` : ref),
            serialize: (ref) => Promise.resolve(ref),
          },
        }), 'ssh-session: slash source')
        // The chip's glyph, keyed by the same source name the reference chip
        // dispatches; without it the chip would fall back to its appearance icon.
        ctx.effect(() => ctx.slots.inject('conversation.input.reference.icon', () => ctx.slots.register({
          name: 'conversation.input.reference.icon',
          key: SSH_SOURCE,
        }, HostReferenceIcon)), 'ssh-session: reference icon')
        // The editor reaches the Host only through the face it is given.
        const face = {
          load: () => through('hosts'),
          save: (submission) => through('hosts', submission),
          saveText: (submission) => through('hostsText', submission),
          template: () => through('hostsTemplate'),
          test: (submission) => through('hostsTest', submission, TEST_TIMEOUT_MS),
          trust: (submission) => through('hostsTrust', submission),
        }
        // The editor is a global panel: the sidebar entry below selects this exact key in the central column.
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => face,
        }, fromChunk('client.hosts-page.js', 'HostsEditor'))), 'ssh-session: hosts page')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: PANEL_ORDER,
          locale: NS,
          label: () => label('title'),
        }, HostsPanelIcon)), 'ssh-session: sidebar entry')
        // The Plugins detail page's Settings tab: a bundle configuration card
        // backed by the live config form, available while settings is composed.
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms'], (scope) => {
            const form = scope.configForms.get(SETTINGS_NAMESPACE)
            scope.effect(() => scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
              name: 'plugins.bundle.config',
              key: PLUGIN_PACKAGE,
              locale: NS,
              inject: () => ({
                hooks: { autoTrust: form },
                setAutoTrust: (value) => form.set('autoTrustHostKey', value),
                setSetting: (field, value) => form.set(field, value),
              }),
            }, fromChunk('client.settings.js', 'PluginSettings'))), 'ssh-session: bundle settings')
          })
        }
      },
    }
  },
})
