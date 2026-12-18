# dsh-ssh-session

一个 DSH bundle：让智能体在**已配置的主机**上打开持久的 root SSH 会话。会话由 DSH 的 Host 进程直接持有，不启动本地终端，所以在受限的沙箱模式下也能使用；主机可以经过 SOCKS5 代理连接。连接信息和密码只保存在本地主机文件中，**不经过大模型**。

## 工作方式

```text
terminal_open(type: "ssh/nas")
        │
        ▼
dsh-ssh-session（Host 插件）        为每个主机别名注册一个 ssh/<别名> 终端 backend
        │  SSH 连接（@electerm/ssh2；可经 SOCKS5 代理）→ su - root → 应答一次密码（未配置 root 密码时直接使用登录 shell）
        ▼
远端 root shell                      Host 进程通过一个 SSH 通道直接读写
```

- 模型使用随附的六个 `terminal_*` 工具（`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`terminal_list`），没有新增工具 schema。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持。
- 不打开本地终端，屏幕上不会出现任何内容。远端的输出只通过工具结果交给模型。
- 会话开始时，插件在远端 shell 里设置一行不可见的提示符标记（bash、zsh 生效），因此模型发送命令后能及时得到“已回到提示符”（`stdin_read`）。远端 shell 不支持时，按输出静默判断，结果为 `inferred_idle`。
- 插件不在运行时 import 任何 DSH 包：服务通过 `inject` 取得，工具来自随附的 `@deepseek-ai/dsh-tool-terminal` 插件行。
- 带有 Web 界面时，左侧栏有一个 **SSH 主机** 入口，打开后是主机编辑器（`client.js`）。它通过 Host 进程的专用路由读写主机文件，模型没有浏览器的凭据，访问不了这些路由。
- 卸载插件不会删除 `$DSH_HOME/dsh-ssh-session`。插件详情页里 **卸载** 按钮旁边有 **删除数据**，确认后删除整个数据目录；DSH 的卸载流程不会调用插件，所以这个确认框只能放在卸载按钮前面。

## 安装

### 准备

- DSH `0.2.2-rc.5`。接口按这个版本编写并验证，其他版本尚未验证。`package.json` 的 `engines.dsh` 把可加载的 DSH 版本限定为 `>=0.2.2-rc.5`，即 `0.2.2-rc.5` 及之后的所有版本（含预发布版本）；低于这个版本的 DSH 会拒绝加载本插件。
- Node.js 24.9 或更高版本，这是 DSH 自身的要求。

### 从 npm 安装（推荐）

包名是 `dsh-ssh-session`。运行依赖 `@electerm/ssh2`、`socks` 及其依赖由 pnpm 在安装时自动下载，插件包本身不包含 `node_modules`：

```sh
dsh plugin --profile web add dsh-ssh-session
```

把 `web` 换成你实际使用的 profile 名。DSH Desktop 的 profile 由应用管理，直接在 **插件 → 添加插件** 里输入 `dsh-ssh-session` 安装。

**安装不需要批准任何构建脚本。** 运行依赖是 `@electerm/ssh2`（`ssh2` 的纯 JavaScript 分支，去掉了上游可选的 `cpu-features` 原生加速模块和 `install` 脚本）和 `socks`（纯 JavaScript 的 SOCKS5 客户端）。两者及其依赖全部是纯 JS 包，没有 `install`/`postinstall` 脚本，pnpm 因此不需要执行任何依赖的构建脚本——不会出现 **Allow these scripts and retry** 提示，也不会调用 node-gyp 去下载 Node 头文件、寻找 Visual Studio 再失败退出；本机不需要 C++ 编译器或 Python，安装只是下载并解压纯 JS 包。

> 刚发布 24 小时内的版本可能不会被动选中（pnpm 的 `minimumReleaseAge`）。要立刻验证新版本，写明确版本号：`dsh plugin --profile web add dsh-ssh-session@0.1.2`。

### 从安装包或目录安装（离线）

没有 npm 网络时，用 `npm run pack` 生成的 zip，或直接把源码目录指给 DSH：

1. 把 `dsh-ssh-session-0.1.2.zip` 解压到一个固定位置，例如 `C:\dsh-plugins\`，得到 `C:\dsh-plugins\dsh-ssh-session`。DSH 会一直引用这个目录，不要放在临时文件夹里，也不要在安装后移动。
2. 在 DSH 的 **插件**（Plugins）页面选择 **添加插件**（Add plugin），选中 `dsh-ssh-session` 目录。
3. 在插件列表里确认 `dsh-ssh-session` 已启用，它包含的三行 `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-tool-terminal` 和 `dsh-ssh-session` 也都已启用。如果界面提示需要重启，重启 DSH。
4. 填写主机：在 DSH 的左侧栏里点击 **SSH 主机**，在打开的页面里添加主机（见[在界面中编辑主机](#在界面中编辑主机)）；需要从示例开始时，点页面顶部的 **模板**，填好后用 **导入** 读回。也可以把 `ssh-hosts.example.json` 复制为 `ssh-hosts.json` 放进数据目录再编辑（位置见[文件放在哪里](#文件放在哪里)）。
5. 新建会话，输入例如：“打开到 nas 的 SSH 会话，看看磁盘占用。”

也可以在 DSH 会话里让智能体用 `plugin_manager` 的 `install_bundle` 安装这个目录。

### 关于依赖

- 从 npm 安装时，`package.json` 的 `dependencies` 由 pnpm 安装，插件包只包含源码和资源（`npm pack` 约 62 kB）。`@electerm/ssh2`、`socks` 及其依赖全部是纯 JavaScript 包，没有任何 `install`/`postinstall` 脚本。
- 以本地目录或 zip 方式添加的 bundle 是按链接安装的，DSH 不会为它安装依赖，所以这种安装包里直接带有 `node_modules`。

### 打包

打包需要 Node.js 24 或更高版本。在插件目录运行：

```sh
npm run pack
```

脚本会把 `package.json` 的 `files` 列出的文件和 `package.json` 本身复制到临时目录，在副本里安装运行依赖并运行测试，然后写成 zip。压缩包默认写在插件目录的上一级，名为 `dsh-ssh-session-<版本号>.zip`，顶层是 `dsh-ssh-session` 目录。

压缩包里只有插件运行所需的文件（`index.js`、`client.js`、`lib`、`cordis.patch.yml`、`locale`、`icon.svg`、`node_modules`）和给人看的说明（`README.md`、`docs`、`ssh-hosts.example.json`）。`test` 和 `scripts` 目录只在打包时用来运行测试，不会进入压缩包。

| 选项 | 说明 |
| --- | --- |
| `--out <路径>` | 指定压缩包的输出位置 |
| `--no-install` | 不联网安装依赖，改为复制插件目录里已有的 `node_modules` |
| `--no-test` | 不在副本里运行测试 |

主机文件 `ssh-hosts.json` 和信任库 `known-hosts.json` 不放在插件目录里，见[文件放在哪里](#文件放在哪里)；即使有人把它们放在插件目录，也不会进入压缩包。

## 文件放在哪里

主机文件和信任库都放在 DSH 的数据目录下，和官方插件一样：

| 文件 | 位置 |
| --- | --- |
| 主机文件 | `$DSH_HOME/dsh-ssh-session/ssh-hosts.json` |
| 信任库 | `$DSH_HOME/dsh-ssh-session/known-hosts.json` |

`$DSH_HOME` 就是 DSH 的用户数据根目录，默认是 `~/.dsh`（Windows 上是 `C:\Users\<用户名>\.dsh`），设置了 `DSH_HOME` 环境变量时以它为准；空白值当作没有设置。目录在第一次保存时自动创建，只有属主能进入（`0700`），主机文件只有属主能读写（`0600`）。

不放在插件目录里，有三个原因：

- 以本地目录方式添加的 bundle 是按链接安装的，插件目录其实就是你的源码目录，放进去等于把密码写进了工作区；
- 插件升级或重装会删掉原来的包目录再装新的，放在里面的文件会随之丢失；
- 包目录是 pnpm 管理的安装产物，不是用户数据该待的地方。

卸载插件不会删除这个目录。要在卸载前清理，见[卸载前删除数据](#卸载前删除数据)。

## 主机文件

主机文件默认是 `$DSH_HOME/dsh-ssh-session/ssh-hosts.json`，可以从侧边栏打开 **SSH 主机** 直接添加（文件不存在时保存会创建它和它的目录），也可以把一个 `ssh-hosts.example.json` 的副本放到那里照着填，或者用 `hostsFile` 指向另一个文件。插件在启动时和每次请求模型之前检查这个文件，内容有变化才重新读取，新增主机不需要重新加载。

```json
{
  "hosts": {
    "nas": {
      "host": "192.168.1.20",
      "port": 22,
      "username": "ubuntu",
      "password": "登录密码",
      "rootUsername": "root",
      "rootPassword": "root 密码"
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
| `proxy` | 否 | 通过 SOCKS5 代理连接。对象字段见下方说明 |

`rootUsername` 和 `rootPassword` 都有值时，会话登录后执行 `su` 并应答一次密码。只要有一个为空，就不执行 `su`，直接打开登录账号的 shell。以 root 直接登录的主机因此不需要再填 root 密码：

```json
{
  "hosts": {
    "vps": {
      "host": "10.0.113.10",
      "username": "root",
      "password": "root 密码"
    }
  }
}
```

插件不检查登录账号是否为 root，省略 `rootPassword` 的会话以登录账号的身份运行，见“已知限制”。

需要经过 SOCKS5 代理才能到达的主机，在条目里加一个 `proxy` 对象：

```json
{
  "hosts": {
    "internal": {
      "host": "git.internal",
      "port": 22,
      "username": "ubuntu",
      "password": "登录密码",
      "rootUsername": "root",
      "rootPassword": "root 密码",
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
| `username`、`password` | 否 | 代理的账号和密码，两者都省略时不认证。只填 `password` 会被拒绝 |

代理只用于 SSH 传输层：先和代理完成 SOCKS5 CONNECT，再把隧道 socket 交给 SSH 客户端。SSH 握手、主机指纹校验和 `su` 都不变。主机名交给代理解析（相当于 socks5h），所以本机的 `/etc/hosts` 和本地 DNS 对这类目标不生效；配置成 IP 时没有这个区别。

校验失败的条目会被跳过并写入日志。日志和工具错误里只出现别名和字段名，不出现字段值和文件路径。

### 在界面中编辑主机

在 DSH 的左侧栏里点击 **SSH 主机**（在 **插件** 和 **自动化任务** 下面），中间一栏就是主机编辑器。它和 **插件** 页一样占据中间一栏；侧边栏没有这个入口时（例如没有 Web 界面），编辑器也不会出现。

- 每台主机一张卡片。平时只显示别名和一行摘要（`账号@主机:端口`、是否经代理、su 状态），点卡片右侧的 **修改** 才展开表单，改完点 **收起** 回到摘要；有字段需要修正时卡片保持展开，问题不会藏在摘要后面。展开后表单分成两列：主机和端口，登录账号和登录密码，然后是“通过 SOCKS5 代理连接”（勾选后出现代理地址、端口、代理账号和代理密码），接着是“登录后用 su 切换到 root”（勾选后出现 root 账号，默认 `root`，和 root 密码），最后是 `su` 提示符正则。带 `*` 的是必填项。密码默认隐藏，输入框右侧的按钮可以显示。窗口较窄时两列变为一列。
- 顶部的 **模板** 会弹出系统的保存对话框，把随插件提供的 `ssh-hosts.example.json` 保存到选定的位置，可以照着填写或发给别人。**导入** 读取一个与主机文件结构相同的 JSON（顶层是含有 `hosts` 对象的对象）：新别名追加到列表，表单里已有的同名主机会被导入的条目替换；导入只改动表单，点 **保存** 才写入文件。文件太大、不是有效的 JSON、没有 `hosts` 对象或某个条目不是对象时，页面会说明原因，且不导入。**导出** 把表单里当前的主机（包括尚未保存的修改）按同样的结构保存到选定的位置，可以当作备份。有主机没有别名或用了相同的别名时，页面会说明原因且不导出，以免文件里少一台主机。
- **添加主机** 新增一张空卡片并展开。要添加设置相同的另一台主机，用卡片右上角的 **复制**：新卡片紧跟在原主机下面并展开，账号、密码等设置一并带过去，只需要改主机地址。新主机的别名由原别名和时间戳组成，例如 `nas-20261210-113322`，因此不会重名；想换名字直接改即可。
- 卡片右上角的 **删除** 按钮从列表里移除这台主机。
- **保存** 之前不写入任何内容，离开这个面板（例如点开对话或另一个侧边栏入口）会丢失未保存的修改：关闭或刷新页面前浏览器会提醒，有未保存的修改时 **重新加载** 也会先询问。保存时按插件打开会话的规则检查每一台主机，包括别名是否重复；有问题时写在对应的字段下面，文件保持不变。
- 保存后新主机立即注册，从下一次模型请求起可以使用，不需要重新加载插件。
- 主机文件还不存在时，面板显示空列表，保存时创建文件。文件里表单没有显示的键（例如 `_comment`，或某个条目自己的其他键）原样保留。
- 保存时整份替换主机文件：新文件只有属主可读写，已存在的文件保留它原来的权限（例如手动设成 `0640` 给同组的 Host 进程读），保存不会替你放宽或收紧。
- 如果编辑期间文件被别的方式修改过（例如手动改过），保存会被拒绝，提示先 **重新加载**，以免覆盖那次修改。
- 从列表里移除一台主机后，在保存之前可以用 **撤销** 恢复。
- 文件不是有效的 JSON，或者条目不是对象时，面板改为显示文件原文，可以直接修改后 **保存 JSON**。

面板只回答带着浏览器登录凭据的请求，本机的其他程序和模型使用的工具都访问不了它。编辑时密码会显示在页面里，请留意周围的环境。

### 卸载前删除数据

DSH 没有“插件卸载时执行”的钩子：`remove_bundle` 先停用并卸载插件的各行，再删掉包，卸载确认框由 DSH 的插件页持有，插件无法参与。所以清理放在插件自己的详情页：

1. 在 **插件** 页打开 `dsh-ssh-session` 的详情页。顶部标题栏里，**卸载** 按钮前面有一个 **删除数据**。
2. 点开后，对话框显示 `$DSH_HOME/dsh-ssh-session` 的路径、文件数和总大小；确认后删除整个目录，主机文件和信任库都会消失，无法恢复。
3. 删除完成后再点 **卸载**。

这个按钮来自插件的浏览器部分，所以它只在插件启用、插件行运行时出现。如果先停用了插件，先在插件列表里重新启用、打开详情页清理，再卸载。用 `hostsFile` 或 `knownHostsFile` 指到数据目录之外的文件不在删除范围内，对话框会列出这些路径。

不要用插件的 `dispose` 钩子做这件事：停用、升级和重启 DSH 都会触发卸载，那样会误删数据。

## 配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hostsFile` | `$DSH_HOME/dsh-ssh-session/ssh-hosts.json` | 主机文件路径，相对路径相对于这个数据目录 |
| `hostsRescanMs` | `0` | 可选的定时检查间隔（毫秒）。默认只按需检查；填正数时另外每隔这段时间检查一次主机文件 |
| `approval` | `never` | `always` 时每个会话打开前先询问用户 |
| `hostKeyPolicy` | `tofu` | 首次连接记录主机指纹；`strict` 拒绝未知主机。指纹变化总是拒绝 |
| `knownHostsFile` | `$DSH_HOME/dsh-ssh-session/known-hosts.json` | 信任库，相对路径的规则同上 |
| `cols`、`rows` | `160`、`40` | 远端终端的大小 |
| `connectTimeoutMs`、`suPromptTimeoutMs` | `20000`、`30000` | 连接超时（配置了代理时包含代理拨号和 SSH 握手）、等待 `su` 密码提示的时限 |
| `promptTailGraceMs`、`idleSilenceMs`、`markerIdleMs`、`timeoutMs` | `150`、`2000`、`10000`、`30000` | 一次发送的返回时机 |
| `maxReadBytes` | `262144` | 单次返回给模型的文本上限 |
| `scrollbackLines`、`scrollbackMaxBytes` | `2000`、`1048576` | 保留的远端输出行数和字节数 |
| `promptMarker` | `true` | 是否在远端 shell 中安装提示符标记 |

## 模型看到什么

系统提示里有一段说明，列出当前可用的类型，例如 `ssh/router`、`ssh/nas`，并说明：连接信息和密码来自配置、不要询问或输入密码；会话中的命令以 root 执行、不再逐条审批；`cwd` 参数对 SSH 会话无效。

打开会话后，返回给模型的是远端的初始输出和提示符。主机地址、端口、账号、密码以及代理地址和代理密码都不会出现在工具参数、工具结果或系统提示里。

## 安全说明

- 只能打开主机文件中配置的主机。
- 登录密码只用于 SSH 认证。root 密码只写入远端通道一次，由插件在 `su` 提示出现后写入，此时远端已关闭回显。第二次提示或认证失败文字会立即结束会话，不重试，避免账号被锁。
- 条目没有配置 `rootPassword` 时不执行 `su`，插件不会向远端 shell 写入任何密码。
- 会话里的每条命令都以 root 身份在远端执行。需要逐个确认时设置 `approval: always`。
- SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱。会话的沙箱模式只约束本地命令，对远端没有作用。
- 配置了 `proxy` 时，代理能看到目标主机名、连接时间和流量大小，但 SSH 载荷仍然加密；主机指纹校验照常进行，首次连接仍按 TOFU 记录，所以请使用可信的代理。
- 代理账号和密码与登录密码一样保存在主机文件里，Host 进程和 **SSH 主机** 面板会读取它。代理失败的错误只给出固定说明，不回显代理地址、账号或密码。
- 智能体发送的文本和返回的输出都记录在会话日志里。远端 shell 打印的内容（包括显示主机名的提示符）对智能体可见。
- 主机文件是明文的。它放在 DSH 的数据目录里（不在工作区里，模型的文件工具默认读不到那里），权限是只有属主可读写。请不要把它复制进版本库；也不要把它放到工作区里，否则模型的文件工具或一次提交就可能带走它。
- **SSH 主机** 面板把密码送到浏览器里显示。读取和写入主机文件的路由只接受带 DSH 登录凭据的请求，本机的其他程序和模型使用的工具都没有这种凭据。DSH 的启动链接（带 `token` 的地址）可以换取同样的凭据，所以不要让模型看到它。
- **导出** 写出的文件和主机文件一样是明文的。请在保存对话框里选择合适的位置，不要提交到版本库。

## 已知限制

- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合（例如可选的终端 bundle），否则六个 `terminal_*` 工具会重名。
- `terminal_signal` 的 `SIGINT`、`SIGTSTP` 以按键形式发往远端终端；其余信号通过关闭 SSH 通道让远端会话挂断。结果里的进程组编号固定为 `0`，因为远端前台进程组无法从本地获知。
- 远端 root shell 不是 bash 或 zsh 时没有提示符标记，每次发送要等到输出静默才返回。
- 代理只支持 SOCKS5 CONNECT（不支持 UDP ASSOCIATE、GSSAPI 认证或 HTTP 代理）。主机名由代理解析，本机 DNS 和 `/etc/hosts` 对代理目标不生效。
- 旧版本插件会忽略 `proxy` 字段：降级后这些主机会尝试直连。如果代理是唯一可达路径，连接会失败；如果直连也可达，则等于绕过了代理，升级/降级时请留意。
- 不配置 `rootPassword` 的主机不执行 `su`，插件也不检查登录账号是否为 root。登录账号不是 root 时，会话以该账号的身份运行，而模型收到的说明仍然把 SSH 会话当作 root 会话。
- 会话不跨 DSH 重启保留。

## 测试

```sh
node --test test/*.test.mjs
npm run check
```

测试需要 Node.js 24 或更高版本。参数要写成文件模式，不要写成目录 `test/`：Node 24 把它当作匹配到目录本身的通配模式，随后把目录当作文件执行并报 `Cannot find module`。

`npm run check` 不需要额外依赖：它用当前 Node 解析每个源文件、检查每个具名 import 是否在文件里再次出现，并确认 `package.json` 的 `main`、`exports` 和 `files` 承诺的路径都存在。

测试用 @electerm/ssh2 自带的服务端实现了一个本地模拟主机，覆盖登录、`su` 密码应答、密码错误不重试、主机指纹变化拒绝、提示符标记，以及会话的发送、读取、中断和关闭等行为；另有一个本地 SOCKS5 代理，覆盖无认证和有认证的隧道、代理拒绝、超时和取消。主机编辑器读写文件、检查主机和表单状态的部分另有不需要模拟主机的单元测试。

模拟主机需要在某个 `node_modules` 目录里有 `@electerm/ssh2`（旧 checkout 里的 `ssh2` 也可以）；代理测试还需要同一个目录里的 `socks`。测试会依次在插件目录、当前 profile 和 DSH 源码仓库中查找，也可以用 `DSH_SSH_TEST_MODULES` 指定。

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
