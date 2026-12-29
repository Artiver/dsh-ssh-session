# dsh-ssh-session

一个 DSH bundle：让智能体在**已配置的主机**上打开持久的 root SSH 会话，并按主机选择经典 SCP 或 SFTP 上传、下载单个文件。会话和传输由 DSH 的 Host 进程直接持有，不启动本地终端，在受限的沙箱模式下也能使用；主机可以经过 SOCKS5 代理连接。连接信息和密码只保存在本地主机文件中，**不经过大模型**。

## 功能

- 为每个主机别名注册终端类型 `ssh/<别名>`，通过随附的六个 `terminal_*` 工具（`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`terminal_list`）操作。登录后按配置执行 `su` 切换到 root；未配置 `rootPassword` 时直接使用登录账号的 shell。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持；不打开本地终端，远端输出只通过工具结果交给模型。
- 注册 `file_transfer` 工具，用 `direction` 参数选择上传或下载，协议由主机条目的 `fileTransfer` 决定（`scp` 或 `sftp`），使用 SSH 登录账号。
- 左侧栏的 **SSH 主机** 面板用于编辑主机；在输入框输入 `/ssh` 可以筛选并插入主机引用。
- 默认按 TOFU 校验主机指纹，指纹变化需确认；支持 SOCKS5 代理。

## 安装

需要 DSH `^0.4.0-rc.1` 和 Node.js 24.9 或更高版本。

从 npm 安装（把 `web` 换成实际使用的 profile）：

```sh
dsh plugin --profile web add dsh-ssh-session
```

DSH Desktop 在 **插件 → 添加插件** 中输入 `dsh-ssh-session`。

离线安装：运行 `npm run pack` 生成 `dsh-ssh-session-<版本>.zip`（支持 `--out`、`--no-install`、`--no-test`），解压后在 **插件 → 添加插件** 中选择 `dsh-ssh-session` 目录；也可以直接把源码目录指给 DSH。

## 文件放在哪里

| 文件 | 位置 |
| --- | --- |
| 主机文件 | `$DSH_HOME/dsh-ssh-session/ssh-hosts.json` |
| 信任库 | `$DSH_HOME/dsh-ssh-session/known-hosts.json` |

`$DSH_HOME` 默认为 `~/.dsh`（Windows 为 `C:\Users\<用户名>\.dsh`），设置 `DSH_HOME` 环境变量时以它为准。目录权限为 `0700`，主机文件权限为 `0600`。这些文件不放在插件目录里，以免随升级丢失或写入工作区；卸载插件不会删除数据目录。

## 主机文件

可在 **SSH 主机** 面板添加，或复制 `ssh-hosts.example.json` 后手动编辑。插件在启动时和每次请求模型前检查文件，内容有变化才重新读取，新增主机无需重新加载。

```json
{
  "hosts": {
    "nas": {
      "host": "192.168.1.20",
      "port": 22,
      "username": "ubuntu",
      "password": "登录密码",
      "rootUsername": "root",
      "rootPassword": "root 密码",
      "fileTransfer": "sftp"
    }
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `host` | 是 | 主机地址 |
| `port` | 否 | 默认 22 |
| `username`、`password` | 是 | 登录账号 |
| `rootUsername`、`rootPassword` | 否 | `su` 的目标账号和密码，账号默认为 `root`。两者都有值时才执行 `su` |
| `suPromptPattern` | 否 | 识别 `su` 密码提示的正则，默认匹配行尾的 `password:` 或 `密码：` |
| `fileTransfer` | 否 | 文件传输方式：`scp`（默认）或 `sftp` |
| `proxy` | 否 | 通过 SOCKS5 代理连接，字段见下方说明 |

`rootUsername` 和 `rootPassword` 都有值时，会话登录后执行 `su` 并应答一次密码；否则直接打开登录账号的 shell。以 root 直接登录的主机因此不需要再填 root 密码。

需要经过 SOCKS5 代理的主机，在条目里加一个 `proxy` 对象：

```json
{
  "hosts": {
    "internal": {
      "host": "git.internal",
      "port": 22,
      "username": "ubuntu",
      "password": "登录密码",
      "proxy": {
        "type": "socks5",
        "host": "127.0.0.1",
        "port": 7890,
        "username": "代理账号",
        "password": "代理密码"
      }
    }
  }
}
```

| `proxy` 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 否 | 目前只支持 `socks5`，省略时按 `socks5` 处理 |
| `host` | 是 | 代理地址，按 DSH Host 进程所在的环境填写 |
| `port` | 否 | 默认 1080 |
| `username`、`password` | 否 | 代理账号和密码，两者都省略时不认证；只填 `password` 会被拒绝 |

代理只用于 SSH 传输层：先和代理完成 SOCKS5 CONNECT，再把隧道交给 SSH 客户端；SSH 握手、主机指纹校验和 `su` 都不变。主机名由代理解析（相当于 socks5h），本机的 `/etc/hosts` 和本地 DNS 对这类目标不生效。

校验失败的条目会被跳过并写入日志；日志和工具错误只包含别名和字段名，不包含字段值和文件路径。

### 在界面中编辑主机

在 DSH 左侧栏点击 **SSH 主机** 打开主机编辑器，每台主机一张卡片：

- 点 **修改** 展开表单，修改后点 **收起** 回到摘要；**添加主机** 新增空卡片，**复制** 复制现有设置，**删除** 移除主机，保存前可用 **撤销** 恢复。
- **模板** 保存示例文件；**导入** 读取同结构的 JSON，新别名追加、同名替换；**导出** 保存当前表单（包括未保存的修改）。
- **测试** 用表单当前值（包括未保存的修改）建立一次与模型相同的会话并执行 `id`；主机指纹变化时显示原指纹和当前指纹，确认后才更新信任库。
- 点 **保存** 才写入文件，保存前按打开会话的规则校验；离开面板会丢失未保存的修改。编辑期间文件被外部修改时，保存会被拒绝，需先 **重新加载**。文件不是有效的 JSON 时，可直接编辑原文后 **保存 JSON**。
- 保存时整份替换主机文件，保留文件原有权限，未在表单中显示的键原样保留；新主机保存后立即注册。面板只接受带 DSH 登录凭据的请求，密码会显示在页面中。

### 卸载前删除数据

卸载插件不会删除 `$DSH_HOME/dsh-ssh-session`。在 **插件 → dsh-ssh-session → 设置** 中点击 **删除数据**，确认后删除整个目录；用 `hostsFile` 或 `knownHostsFile` 指向目录之外的文件不在删除范围内。删除完成后再卸载。

## 文件传输（SCP / SFTP）

`file_transfer` 参数为 `host`（主机别名）、`localPath`、`remotePath`，以及可选的 `overwrite`（默认 `false`）和 `direction`（`upload` 上传到远端，`download` 下载到本机）。成功只返回传输的字节数，不返回文件内容。

- `fileTransfer: "scp"`（默认）使用经典 SCP 协议：Host 进程通过 SSH `exec` 运行远端 `scp -f` / `scp -t -d`，不使用 SFTP 子系统，因此即使 `sftp-server` 被禁用仍可传输；远端需要能执行兼容 OpenSSH 选项的 `scp`。
- `fileTransfer: "sftp"` 使用 SSH 的 SFTP 子系统，远端需要启用（例如 `sftp-server`），不依赖 `scp`；路径不经过 shell。
- 传输使用 SSH 登录账号，不经过 `su`，会话的 root 权限不会带到传输中。只有 root 能访问的文件请直接以 root 账号登录。
- `localPath` 相对会话工作目录解析，真实路径必须仍在该目录内；拒绝 `../`、越界的绝对路径以及经符号链接跳出的路径。上传源必须是工作目录内的普通文件；下载目标的父目录必须已经存在。
- `remotePath` 必须是文件路径，支持绝对路径、`~/...` 和相对登录家目录的路径，不能是目录或以 `/` 结尾；含 CR/LF 的文件名不支持。
- 只支持单个普通文件：不递归目录，不支持通配符、断点续传或压缩。
- `overwrite: false` 时上传会先探测远端目标，存在则拒绝；探测与写入之间存在竞态。下载使用独占创建或临时文件加重命名，失败不会破坏已存在的本机目标。
- 上传直接写入远端目标，不做远端原子替换；中断或失败可能留下部分写入的文件。需要原子替换时请先上传到临时文件名，再在终端会话中移动。
- 每次传输建立独立的 SSH 连接，复用主机配置、代理和主机指纹校验；单次时限由 `transferTimeoutMs` 控制（默认 10 分钟）。`approval: always` 时传输前请求批准。

## 配置项

插件详情页 **设置** 标签提供 **自动信任主机指纹** 开关，以及 **读取大小**（`maxReadBytes`）、**时间设置**（`connectTimeoutMs`、`suPromptTimeoutMs`、`transferTimeoutMs`）、**终端大小**（`cols`、`rows`）三组数值项。修改立即生效并写入当前 profile，不需要重启插件，也不会关闭已有会话：`maxReadBytes` 对运行中的会话立即生效，超时在下次连接、`su` 或传输时生效，`cols`、`rows` 对之后打开的会话生效。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hostsFile` | `$DSH_HOME/dsh-ssh-session/ssh-hosts.json` | 主机文件路径，相对路径相对于这个数据目录 |
| `hostsRescanMs` | `0` | 可选的定时检查间隔（毫秒）；默认只按需检查 |
| `approval` | `never` | `always` 时每个会话打开前以及每次文件上传/下载前先询问用户 |
| `hostKeyPolicy` | `tofu` | 首次连接记录主机指纹；`strict` 拒绝未知主机。指纹变化默认拒绝，需确认后才会更新 |
| `autoTrustHostKey` | `false` | 为 `true` 时自动信任并记录主机指纹（包括指纹变化和 `strict` 下的未知主机），会绕过主机指纹校验，只应在可信环境中使用 |
| `knownHostsFile` | `$DSH_HOME/dsh-ssh-session/known-hosts.json` | 信任库路径，相对路径规则同上 |
| `cols`、`rows` | `160`、`40` | 远端终端的大小，对之后打开的会话生效 |
| `connectTimeoutMs`、`suPromptTimeoutMs` | `20000`、`30000` | 连接超时（含代理拨号和 SSH 握手）与等待 `su` 密码提示的时限 |
| `promptTailGraceMs`、`idleSilenceMs`、`markerIdleMs`、`timeoutMs` | `150`、`2000`、`10000`、`30000` | 一次发送的返回时机 |
| `maxReadBytes` | `196608` | 单次返回给模型的文本上限（字节，192 KB）；超出时只保留最新部分并标记 `truncated`，可用 `terminal_read` 查看更早内容 |
| `scrollbackLines`、`scrollbackMaxBytes` | `2000`、`1048576` | 保留的远端输出行数和字节数 |
| `transferTimeoutMs` | `600000` | 单次文件传输的总时限（毫秒），从批准之后开始计算 |
| `promptMarker` | `true` | 是否在远端 shell 中安装提示符标记 |

## 安全说明

- 只能打开主机文件中配置的主机。SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱；会话的沙箱模式只约束本地命令，对远端没有作用。
- 默认按 TOFU 记录主机指纹；指纹变化时会拒绝连接并显示原指纹和当前指纹，需在 **SSH 主机** 面板或运行时审批弹窗确认后才更新信任库。`autoTrustHostKey: true` 会自动信任所有指纹，使主机指纹校验失去对中间人攻击的保护，只应在可信环境中开启。
- 配置了 `rootPassword` 的会话以 root 身份执行命令，未配置时以登录账号的身份执行；会话中的命令不逐条审批，需要逐个确认时设置 `approval: always`。
- 主机文件、代理账号和密码以明文保存在本地（仅属主可读写），请不要放入工作区或版本库；**导出** 的文件同样是明文。
- 登录密码只用于 SSH 认证；root 密码只在 `su` 提示出现后写入远端一次。第二次提示或认证失败会立即结束会话，不重试，避免账号被锁。
- 主机地址、端口、账号、密码以及代理地址和代理密码不会出现在工具参数、工具结果或系统提示中，模型只会看到主机别名。
- 配置代理时，代理能看到目标主机名、连接时间和流量大小，但 SSH 载荷仍然加密；请使用可信的代理。
- **SSH 主机** 面板会读取密码并发送到浏览器显示；其路由只接受带 DSH 登录凭据的请求，模型没有这种凭据。DSH 的启动链接（带 `token` 的地址）可以换取同样的凭据，不要让模型看到它。

## 已知限制

- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合，否则 `terminal_*` 工具会重名。
- 远端 root shell 不是 bash 或 zsh 时没有提示符标记，每次发送需等输出静默才返回。
- `terminal_signal` 的 `SIGINT`、`SIGTSTP` 以按键形式发往远端终端；其余信号通过关闭 SSH 通道让远端会话挂断。结果里的进程组编号固定为 `0`。
- 代理只支持 SOCKS5 CONNECT（不支持 UDP ASSOCIATE、GSSAPI 认证或 HTTP 代理）；主机名由代理解析，本机 DNS 和 `/etc/hosts` 对代理目标不生效。
- 跳板机 `via` 已在 0.1.3 移除，旧主机文件里的 `via` 会被忽略；请改用 `proxy` 或本机端口转发。旧版本插件会忽略 `proxy` 字段并尝试直连。
- 未配置 `rootPassword` 时不执行 `su`，也不检查登录账号是否为 root；模型不会指出每台主机的身份，需要时可在会话中执行 `id` 确认。
- 文件传输只支持单个普通文件，使用登录账号而非 root；不支持 `~user` 等其他波浪线展开，不支持浏览器直接上传/下载，本机路径固定在会话工作目录内。
- 会话不跨 DSH 重启保留。

## 源码结构

`index.js` 是插件入口，注册终端后端、传输工具和网页路由。浏览器一侧按 DSH 的 chunk 机制拆分：`client.js` 是入口，注册词典、`/ssh` 输入触发器和侧边栏入口，其余文件在页面首次打开时才由浏览器加载；`client.shared.js` 存放 Host 路由、调用和表单控件，`client.hosts-form.js` 和 `client.hosts-model.js` 是编辑器的表单算术与状态逻辑（不依赖 React），`client.hosts-card.js` 和 `client.hosts-page.js` 绘制主机卡片与编辑页，`client.settings.js` 是插件设置页。`lib/` 下的 `hosts.js`、`paths.js` 负责主机文件与数据目录，`ssh/` 实现连接、SOCKS5 代理、会话与终端后端，`transfer/`、`scp/`、`sftp/` 实现文件传输及两种协议，`web/` 提供主机编辑、测试和数据清理路由。

## 测试

```sh
node --test test/*.test.mjs
npm run check
```

测试需要 Node.js 24 或更高版本，使用 @electerm/ssh2 的本地模拟主机和本地 SOCKS5 代理覆盖会话、代理、文件传输和主机编辑。`npm run check` 检查源文件解析、具名 import 以及 `package.json` 承诺的路径是否存在。

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
