# dsh-ssh-session

一个 DSH bundle：让智能体在**已配置的主机**上打开持久的 root SSH 会话。会话由 DSH 的 Host 进程直接持有，不启动本地终端，所以在受限的沙箱模式下也能使用。连接信息和密码只保存在本地主机文件中，**不经过大模型**。

## 工作方式

```text
terminal_open(type: "ssh/nas")
        │
        ▼
dsh-ssh-session（Host 插件）        为每个主机别名注册一个 ssh/<别名> 终端 backend
        │  ssh2 连接 → su - root → 应答一次密码
        ▼
远端 root shell                      Host 进程通过一个 SSH 通道直接读写
```

- 模型使用随附的六个 `terminal_*` 工具（`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`terminal_list`），没有新增工具 schema。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持。
- 默认不打开侧栏终端，屏幕上不会出现任何内容。远端的输出只通过工具结果交给模型。
- 会话开始时，插件在远端 shell 里设置一行不可见的提示符标记（bash、zsh 生效），因此模型发送命令后能及时得到“已回到提示符”（`stdin_read`）。远端 shell 不支持时，按输出静默判断，结果为 `inferred_idle`。
- 插件不在运行时 import 任何 DSH 包：服务通过 `inject` 取得，工具来自随附的 `@deepseek-ai/dsh-tool-terminal` 插件行。

## 安装

### 准备

- DSH `0.2.2-rc.5`。接口按这个版本编写并验证，其他版本尚未验证。
- 安装包自带运行依赖（`ssh2` 及其依赖包），安装时不需要访问 npm 仓库，也不需要编译器。如果复制的是源码目录而不是安装包，先在该目录运行 `npm install --omit=dev`。
- 只有启用侧栏模式（见下文）时才需要 PATH 上有 `node`。

### 步骤

1. 把 `dsh-ssh-session-0.1.0.zip` 解压到一个固定位置，例如 `C:\dsh-plugins\`，得到 `C:\dsh-plugins\dsh-ssh-session`。DSH 会一直引用这个目录，不要放在临时文件夹里，也不要在安装后移动。
2. 在 DSH 的 **插件**（Plugins）页面选择 **添加插件**（Add plugin），选中 `dsh-ssh-session` 目录。
3. 在插件列表里确认 `dsh-ssh-session` 已启用，它包含的三行 `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-tool-terminal` 和 `dsh-ssh-session` 也都已启用。如果界面提示需要重启，重启 DSH。
4. 在 `dsh-ssh-session` 目录里，把 `ssh-hosts.example.json` 复制为 `ssh-hosts.json`，填写主机。
5. 新建会话，输入例如：“打开到 nas 的 SSH 会话，看看磁盘占用。”

也可以在 DSH 会话里让智能体用 `plugin_manager` 的 `install_bundle` 安装这个目录。

### 关于依赖

以本地目录方式添加的 bundle 是按链接安装的，DSH 不会为它安装依赖，所以安装包里直接带有 `node_modules`。

### 打包

在插件目录运行：

```sh
npm run pack
```

脚本会把 `package.json` 的 `files` 列出的文件和 `package.json` 本身复制到临时目录，在副本里安装运行依赖并运行测试，然后写成 zip。压缩包默认写在插件目录的上一级，名为 `dsh-ssh-session-<版本号>.zip`，顶层是 `dsh-ssh-session` 目录。

压缩包里只有插件运行所需的文件（`index.js`、`lib`、`cordis.patch.yml`、`locale`、`icon.svg`、`node_modules`）和给人看的说明（`README.md`、`docs`、`ssh-hosts.example.json`）。`test` 和 `scripts` 目录只在打包时用来运行测试，不会进入压缩包。

| 选项 | 说明 |
| --- | --- |
| `--out <路径>` | 指定压缩包的输出位置 |
| `--no-install` | 不联网安装依赖，改为复制插件目录里已有的 `node_modules` |
| `--no-test` | 不在副本里运行测试 |

主机文件 `ssh-hosts.json` 和信任库 `known-hosts.json` 不会被复制，放在插件目录里也不会进入压缩包。

## 主机文件

把 `ssh-hosts.example.json` 复制为 `ssh-hosts.json`（与插件同目录），或者用 `hostsFile` 指向另一个文件，例如工作空间里的文件。插件每隔几秒重新读取，新增主机不需要重新加载。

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
      "via": "router"
    }
  }
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `host` | 是 | 主机地址 |
| `port` | 否 | 默认 22 |
| `username`、`password` | 是 | 登录账号 |
| `rootUsername`、`rootPassword` | `rootPassword` 是 | `su` 的目标账号和密码，账号默认为 `root` |
| `via` | 否 | 跳板机的别名，跳板机不能再经由其他主机 |
| `suPromptPattern` | 否 | 识别 `su` 密码提示的正则，默认匹配行尾的 `password:` 或 `密码：` |

校验失败的条目会被跳过并写入日志。日志和工具错误里只出现别名和字段名，不出现字段值和文件路径。

## 配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hostsFile` | 插件目录下的 `ssh-hosts.json` | 主机文件路径，相对路径相对于插件目录 |
| `hostsRescanMs` | `5000` | 重新读取主机文件的间隔，`0` 表示不重新读取 |
| `approval` | `never` | `always` 时每个会话打开前先询问用户 |
| `hostKeyPolicy` | `tofu` | 首次连接记录主机指纹；`strict` 拒绝未知主机。指纹变化总是拒绝 |
| `knownHostsFile` | `$DSH_HOME/state/dsh-ssh-session/known-hosts.json` | 信任库 |
| `sidebar` | `false` | `true` 时会话显示为侧栏里的终端，你可以观看和接管。见“已知限制” |
| `nodeExecutable` | PATH 上的 `node` | 仅侧栏模式使用：运行桥接进程的 Node 可执行文件 |
| `cols`、`rows` | `160`、`40` | 远端终端的大小 |
| `connectTimeoutMs`、`suPromptTimeoutMs` | `20000`、`30000` | 连接超时、等待 `su` 密码提示的时限 |
| `promptTailGraceMs`、`idleSilenceMs`、`markerIdleMs`、`timeoutMs` | `150`、`2000`、`10000`、`30000` | 一次发送的返回时机 |
| `maxReadBytes` | `262144` | 单次返回给模型的文本上限 |
| `scrollbackLines`、`scrollbackMaxBytes` | `2000`、`1048576` | 保留的远端输出行数和字节数 |
| `promptMarker` | `true` | 是否在远端 shell 中安装提示符标记 |

## 模型看到什么

系统提示里有一段固定的说明，列出可用的类型，例如 `ssh/router`、`ssh/nas`，并说明：连接信息和密码来自配置、不要询问或输入密码；会话中的命令以 root 执行、不再逐条审批；`cwd` 参数对 SSH 会话无效。

打开会话后，返回给模型的是远端的初始输出和提示符。主机地址、端口、账号和密码不会出现在工具参数、工具结果或系统提示里。

## 安全说明

- 只能打开主机文件中配置的主机。
- 登录密码只用于 SSH 认证。root 密码只写入远端通道一次，由插件在 `su` 提示出现后写入，此时远端已关闭回显。第二次提示或认证失败文字会立即结束会话，不重试，避免账号被锁。
- 会话里的每条命令都以 root 身份在远端执行。需要逐个确认时设置 `approval: always`。
- SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱。会话的沙箱模式只约束本地命令，对远端没有作用。
- 智能体发送的文本和返回的输出都记录在会话日志里。远端 shell 打印的内容（包括显示主机名的提示符）对智能体可见。
- 主机文件是明文的。请把它放在模型文件工具读不到的位置，或者至少不要提交到版本库（本目录的 `.gitignore` 已忽略 `ssh-hosts.json`）。

## 已知限制

- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合（例如可选的终端 bundle），否则六个 `terminal_*` 工具会重名。
- 侧栏模式（`sidebar: true`）在 Windows 桌面版需要会话处于**完全访问**模式（`danger-full-access`）。受限模式下，DSH 通过自带的 Electron 运行时启动沙箱运行器，这个运行时在伪终端里拿不到标准输入，本地终端会立即退出。这是 DSH 该版本的限制，插件会在打开终端之前说明。侧栏模式还需要 PATH 上有 `node`。
- `terminal_signal` 的 `SIGINT`、`SIGTSTP` 以按键形式发往远端终端；其余信号通过关闭 SSH 通道让远端会话挂断。结果里的进程组编号固定为 `0`，因为远端前台进程组无法从本地获知。
- 远端 root shell 不是 bash 或 zsh 时没有提示符标记，每次发送要等到输出静默才返回。
- 会话不跨 DSH 重启保留。

## 排查

| 现象 | 处理方法 |
| --- | --- |
| 模型说没有可用的 SSH 主机 | `ssh-hosts.json` 不存在或内容有误。查看 DSH 日志里的 `ssh-session` 警告，修改后等待几秒即可，不需要重新加载。 |
| 打开会话时报 `the host key is not trusted` | 主机指纹与首次连接时记录的不一致，或者 `hostKeyPolicy` 是 `strict`。确认主机没有被冒充后，删除 `knownHostsFile` 里对应的条目。 |
| 打开会话时报 `su rejected the root password` 或 `the host rejected the login account or password` | 检查主机文件里对应别名的密码。插件不会重试。 |
| 打开会话时报 `the ssh2 module is not installed` | 插件目录里没有 `node_modules`。使用完整的安装包，或在插件目录运行 `npm install --omit=dev`。 |
| 侧栏模式下报 `a confined agent terminal cannot start in the Windows Desktop build` | 把会话切换为完全访问，或者关闭 `sidebar`，使用默认的进程内会话。 |
| 插件行没有激活或显示失败 | 确认 DSH 版本是 `0.2.2-rc.5`。不要同时启用官方的可选终端 bundle。 |

## 测试

```sh
node --test test/*.test.mjs
```

参数要写成文件模式，不要写成目录 `test/`：Node 24 把它当作匹配到目录本身的通配模式，随后把目录当作文件执行并报 `Cannot find module`；Node 20 则会执行目录里的全部 `.mjs` 文件，包括下面需要 DSH 运行时的冒烟测试。

测试用 ssh2 自带的服务端实现了一个本地模拟主机，覆盖登录、`su` 密码应答、密码错误不重试、主机指纹变化拒绝、提示符标记，以及进程内会话的发送、读取、中断和关闭等行为。模拟主机需要在某个 `node_modules` 目录里有 `ssh2`；测试会依次在插件目录、当前 profile 和 DSH 源码仓库中查找，也可以用 `DSH_SSH_TEST_MODULES` 指定。

`test/launcher-smoke.mjs` 验证侧栏模式在 Windows 上的启动路径，需要用 DSH 自身的运行时执行，因为 `node-pty` 来自安装目录。它不包含在 `node --test` 中。
