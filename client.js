/**
 * dsh-ssh-session, browser half: the host-file editor, opened from the sidebar.
 *
 * The Web client renders the editor as a global panel in the shell's central
 * column. The `sidebar.panellist` entry registered here adds one icon row to the
 * sidebar, labelled SSH 主机 (SSH hosts), and selects the `main` panel registered
 * under the same id — the entry point the Plugins and Automation tasks rows use.
 * The editor reads and writes the host file through the routes the Host half
 * registers (`lib/web/host-editor.js`). It also downloads the example host file as a
 * template, reads the hosts of a JSON file the person chooses, and exports the
 * hosts it shows as a host file. The rules of a host entry are checked there,
 * because sessions are opened under the same rules; this file keeps the form and
 * words the problems it is answered.
 *
 * It also registers a `/` input-trigger source: typing `/ssh` (or `/ssh-<prefix>`)
 * in the composer offers the configured hosts as `/ssh-<alias>` rows, and
 * picking one inserts a reference chip (like a file mention) that displays
 * `ssh-<alias>` and serializes to `ssh/<alias>` for the model.
 *
 * The bundle is a plain script: no build step and no JSX. React comes from the
 * browser's module table, and nothing is imported from the DSH installation.
 * What the panel shows is decided without React (`reduce` and `viewOf`), so it
 * can be checked without a browser; the component at the end only draws it.
 */

window.__ModuleLoader__.load({
  id: 'dsh-ssh-session',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useReducer, useRef, useState } = React

    /** Locale namespace of the editor's dictionary. */
    const NS = 'sshSession'
    /** The global panel id: the sidebar entry's id and the `main` slot key it selects. */
    const PANEL_ID = 'ssh-hosts'
    /** Where the row sits among the sidebar's panel rows, after Plugins (0) and Automation tasks (10). */
    const PANEL_ORDER = 20
    /** The Host routes in browser-relative form: the same paths without their leading slash. */
    const HOSTS_ROUTE = 'api/ssh-session.hosts'
    const HOSTS_TEXT_ROUTE = 'api/ssh-session.hosts.text'
    const HOSTS_TEMPLATE_ROUTE = 'api/ssh-session.hosts.template'
    /** How long the panel waits for an answer before it reports that DSH cannot be reached. */
    const CALL_TIMEOUT_MS = 30_000
    /** The most one imported file may carry: what the Host accepts for a table, so it could be saved. */
    const MAX_IMPORT_BYTES = 1_048_576
    /** The name the browser offers an exported host file under; it is the name the Host reads. */
    const EXPORT_FILENAME = 'ssh-hosts.json'
    /** Keys of a host entry the form edits. Any other key of an entry is written back as the file holds it. */
    const EDITED = ['host', 'port', 'username', 'password', 'rootUsername', 'rootPassword', 'suPromptPattern', 'fileTransfer', 'proxy']
    /** Why a file is shown as text instead of as a form. */
    const RAW_REASONS = { 'not-json': 'notJson', 'no-hosts-record': 'noHostsRecord', 'entry-not-object': 'entryNotObject' }
    /** The package name of this plugin: the detail page the data cleanup belongs to. */
    const PLUGIN_PACKAGE = 'dsh-ssh-session'
    /** The Host config row whose `autoTrustHostKey` field the Settings tab edits. */
    const SETTINGS_NAMESPACE = 'ssh-session-backend'
    /** The Host routes that describe and delete the data directory, in browser-relative form. */
    const DATA_ROUTE = 'api/ssh-session.data'
    const DATA_DELETE_ROUTE = 'api/ssh-session.data.delete'
    /** The Host route that tests one draft host entry and runs id on it. */
    const HOSTS_TEST_ROUTE = 'api/ssh-session.hosts.test'
    /** The Host route that confirms a new host key shown by a failed test. */
    const HOSTS_TRUST_ROUTE = 'api/ssh-session.hosts.trust'
    /** How long the Test button waits: connect, su and the command each have their own deadline. */
    const TEST_TIMEOUT_MS = 90_000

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

    /** Styles of the plugin's Settings tab card; the plugin manager page does not load the editor's CSS. */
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

    /** @param value - anything. @returns whether it is a plain object. */
    const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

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

    /** The `/ssh` query: `/ssh` itself or `/ssh-<prefix>`; every other query belongs to other sources. */
    const SLASH_QUERY = /^ssh(?:-(.*))?$/i
    /** The input-trigger source name the SSH reference chips and their icon slot belong to. */
    const SSH_SOURCE = 'ssh'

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
      if (!isRecord(entry) || typeof entry.host !== 'string' || entry.host === '') return undefined
      const port = typeof entry.port === 'number' || typeof entry.port === 'string' ? entry.port : undefined
      return port === undefined || port === '' || port === 22 || port === '22'
        ? entry.host
        : `${entry.host}:${port}`
    }

    /**
     * The menu rows for one `/` query over the configured hosts.
     * @param query - the live query.
     * @param hosts - the configured host entries, each with its alias.
     * @param t - the panel's translation function.
     * @returns the candidates; none when the query is not an SSH query or no alias matches.
     */
    function slashCandidates(query, hosts, t) {
      const prefix = slashPrefix(query)
      if (prefix === null) return []
      return hosts
        .filter((host) => typeof host?.alias === 'string' && host.alias.toLowerCase().startsWith(prefix))
        .map((host) => ({
          name: `ssh-${host.alias}`,
          section: t('slashSection'),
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

    /** The id of a field's control in the page. @param key - the form's key of a host. @param field - the field's name. */
    const idOf = (key, field) => `dsh-ssh-${key}-${field}`
    /** The id of the sentence under a field's control, which the control names for a screen reader. */
    const problemIdOf = (key, field) => `${idOf(key, field)}-problem`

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

    /**
     * The data cleanup's own styles. The dialog lives on the plugin manager's
     * page, which does not render the editor's stylesheet, so this control ships
     * the rules it needs; the colors still come from the page's theme tokens.
     */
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
     * The data-directory control inside the plugin's Settings tab. The page owns
     * the uninstall dialog, so this control cannot be part of it.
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
        call(DATA_ROUTE).then((answer) => {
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
        call(DATA_DELETE_ROUTE, { confirm: true }).then((answer) => {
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
     * The Settings tab's auto-trust row: edits the live `autoTrustHostKey`
     * field of the Host config row through `configForms`, so the setting
     * applies without remounting the plugin or closing its sessions.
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

    /** The editor page: the form, or the file as text when the form cannot show it. */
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

    /** The sentence for a problem under a field. @param t - the translator. @param problem - the problem. @returns the sentence. */
    function textOfProblem(t, problem) {
      return t(`problem.${problem.rule}`, { field: t(`field.${problem.field}`) })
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
     * @param props - the reference id, square edge and placement class from the chip.
     * @returns the icon element.
     */
    function HostReferenceIcon({ size, className }) {
      return h(TerminalGlyph, { size, className })
    }

    return {
      /** The form's arithmetic, separate from React so it can be checked without a browser. */
      hostsEditor: { draftOf, entryOf, payloadOf, fingerprintOf, exportTextOf, keyProblems, localProblemsOf, expandedOf, summaryOfDraft, copyName, importedOf, saveAs, messageOf, noticeOf, reduce, viewOf, INITIAL, call },
      /** The data cleanup's arithmetic and wording, likewise without React. */
      dataCleanup: { formatBytes, summaryOf, failureText },
      /** The Settings tab's field validation, likewise without React. */
      settingsPanel: { scaledTextOf, scaledValueOf },
      /** The `/ssh` trigger's arithmetic, likewise without React. */
      slashHosts: { prefixOf: slashPrefix, candidatesOf: slashCandidates, pickOf: slashPick },
      inject: ['slots', 'locale', 'inputTriggers'],
      /**
       * Register the dictionary, the editor as a global panel, and the sidebar
       * entry that opens it.
       * @param ctx - the browser plugin's context.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ssh-session: dictionaries')
        // The sidebar projects a row's label whenever it renders, so the thunk follows the active language.
        const label = ctx.locale.bind(NS)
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
            const answer = await call(HOSTS_ROUTE, undefined, CALL_TIMEOUT_MS, req.signal)
            if (!answer.ok || !isRecord(answer.value) || !Array.isArray(answer.value.hosts)) return []
            // A host with a problem is not registered by the Host, so offering it
            // would only lead to a failed terminal_open.
            const problems = Array.isArray(answer.value.problems) ? answer.value.problems : []
            const invalid = new Set(problems.map((problem) => problem?.index).filter((index) => Number.isInteger(index)))
            const hosts = answer.value.hosts
              .filter((host, index) => isRecord(host) && !invalid.has(index))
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
        const face = {
          load: () => call(HOSTS_ROUTE),
          save: (submission) => call(HOSTS_ROUTE, submission),
          saveText: (submission) => call(HOSTS_TEXT_ROUTE, submission),
          template: () => call(HOSTS_TEMPLATE_ROUTE),
          test: (submission) => call(HOSTS_TEST_ROUTE, submission, TEST_TIMEOUT_MS),
          trust: (submission) => call(HOSTS_TRUST_ROUTE, submission),
        }
        // The editor is a global panel: the sidebar entry below selects this exact key in the central column.
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => face,
        }, HostsEditor)), 'ssh-session: hosts page')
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
            }, PluginSettings)), 'ssh-session: bundle settings')
          })
        }
      },
    }
  },
})
