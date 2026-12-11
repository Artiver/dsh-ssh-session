# dsh-ssh-session

一个 DSH bundle：让智能体在**已配置的主机**上打开持久的 root SSH 会话。会话由 DSH 的 Host 进程直接持有，不启动本地终端，所以在受限的沙箱模式下也能使用。连接信息和密码只保存在本地主机文件中，**不经过大模型**。

## 工作方式

```text
terminal_open(type: "ssh/nas")
        │
        ▼
dsh-ssh-session（Host 插件）        为每个主机别名注册一个 ssh/<别名> 终端 backend
        │  ssh2 连接 → su - root → 应答一次密码（未配置 root 密码时直接使用登录 shell）
        ▼
远端 root shell                      Host 进程通过一个 SSH 通道直接读写
```

- 模型使用随附的六个 `terminal_*` 工具（`terminal_open`、`terminal_send`、`terminal_read`、`terminal_signal`、`terminal_close`、`terminal_list`），没有新增工具 schema。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持。
- 不打开本地终端，屏幕上不会出现任何内容。远端的输出只通过工具结果交给模型。
- 会话开始时，插件在远端 shell 里设置一行不可见的提示符标记（bash、zsh 生效），因此模型发送命令后能及时得到“已回到提示符”（`stdin_read`）。远端 shell 不支持时，按输出静默判断，结果为 `inferred_idle`。
- 插件不在运行时 import 任何 DSH 包：服务通过 `inject` 取得，工具来自随附的 `@deepseek-ai/dsh-tool-terminal` 插件行。
- 带有 Web 界面时，左侧栏有一个 **SSH 主机** 入口，打开后是主机编辑器（`client.js`）。它通过 Host 进程的专用路由读写主机文件，模型没有浏览器的凭据，访问不了这些路由。

## 安装

### 准备

- DSH `0.2.2-rc.5`。接口按这个版本编写并验证，其他版本尚未验证。`package.json` 的 `engines.dsh` 把可加载的 DSH 版本限定为 `>=0.2.2-rc.5 <0.3.0-0`，即 `0.2.2-rc.5` 及之后的 0.2.x 版本（含预发布版本）；范围之外的 DSH 会拒绝加载本插件。
- 安装包自带运行依赖（`ssh2` 及其依赖包），安装时不需要访问 npm 仓库，也不需要编译器。如果复制的是源码目录而不是安装包，先在该目录运行 `npm install --omit=dev`，这一步需要 Node.js 24 或更高版本；版本过低时 npm 会直接报错（仓库的 `.npmrc` 启用了 `engine-strict`）。

### 步骤

1. 把 `dsh-ssh-session-0.1.0.zip` 解压到一个固定位置，例如 `C:\dsh-plugins\`，得到 `C:\dsh-plugins\dsh-ssh-session`。DSH 会一直引用这个目录，不要放在临时文件夹里，也不要在安装后移动。
2. 在 DSH 的 **插件**（Plugins）页面选择 **添加插件**（Add plugin），选中 `dsh-ssh-session` 目录。
3. 在插件列表里确认 `dsh-ssh-session` 已启用，它包含的三行 `@deepseek-ai/dsh-terminal`、`@deepseek-ai/dsh-tool-terminal` 和 `dsh-ssh-session` 也都已启用。如果界面提示需要重启，重启 DSH。
4. 填写主机：在 DSH 的左侧栏里点击 **SSH 主机**，在打开的页面里添加主机（见[在界面中编辑主机](#在界面中编辑主机)）；需要从示例开始时，点页面顶部的 **模板**，填好后用 **导入** 读回。也可以把 `ssh-hosts.example.json` 复制为 `ssh-hosts.json` 并编辑。
5. 新建会话，输入例如：“打开到 nas 的 SSH 会话，看看磁盘占用。”

也可以在 DSH 会话里让智能体用 `plugin_manager` 的 `install_bundle` 安装这个目录。

### 关于依赖

以本地目录方式添加的 bundle 是按链接安装的，DSH 不会为它安装依赖，所以安装包里直接带有 `node_modules`。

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

主机文件 `ssh-hosts.json` 和信任库 `known-hosts.json` 不会被复制，放在插件目录里也不会进入压缩包。

## 主机文件

把 `ssh-hosts.example.json` 复制为 `ssh-hosts.json`（与插件同目录），或者用 `hostsFile` 指向另一个文件，也可以从侧边栏打开 **SSH 主机** 直接添加。插件在启动时和每次请求模型之前检查这个文件，内容有变化才重新读取，新增主机不需要重新加载。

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
| `rootUsername`、`rootPassword` | 否 | `su` 的目标账号和密码，账号默认为 `root`。两者都有值时才执行 `su` |
| `via` | 否 | 跳板机的别名，跳板机不能再经由其他主机 |
| `suPromptPattern` | 否 | 识别 `su` 密码提示的正则，默认匹配行尾的 `password:` 或 `密码：` |

`rootUsername` 和 `rootPassword` 都有值时，会话登录后执行 `su` 并应答一次密码。只要有一个为空，就不执行 `su`，直接打开登录账号的 shell。以 root 直接登录的主机因此不需要再填 root 密码：

```json
{
  "hosts": {
    "vps": {
      "host": "203.0.113.10",
      "username": "root",
      "password": "root 密码"
    }
  }
}
```

插件不检查登录账号是否为 root，省略 `rootPassword` 的会话以登录账号的身份运行，见“已知限制”。

校验失败的条目会被跳过并写入日志。日志和工具错误里只出现别名和字段名，不出现字段值和文件路径。

### 在界面中编辑主机

在 DSH 的左侧栏里点击 **SSH 主机**（在 **插件** 和 **自动化任务** 下面），中间一栏就是主机编辑器。它和 **插件** 页一样占据中间一栏；侧边栏没有这个入口时（例如没有 Web 界面），编辑器也不会出现。

- 每台主机一张卡片，最上面是别名，下面分成两列：主机和端口，登录账号和登录密码，然后是“登录后用 su 切换到 root”（勾选后出现 root 账号，默认 `root`，和 root 密码），最后是跳板机（从其他主机的别名中选择）和 `su` 提示符正则。带 `*` 的是必填项。密码默认隐藏，输入框右侧的按钮可以显示。窗口较窄时两列变为一列。
- 顶部的 **模板** 会弹出系统的保存对话框，把随插件提供的 `ssh-hosts.example.json` 保存到选定的位置，可以照着填写或发给别人。**导入** 读取一个与主机文件结构相同的 JSON（顶层是含有 `hosts` 对象的对象）：新别名追加到列表，表单里已有的同名主机会被导入的条目替换；导入只改动表单，点 **保存** 才写入文件。文件太大、不是有效的 JSON、没有 `hosts` 对象或某个条目不是对象时，页面会说明原因，且不导入。
- **添加主机** 新增一张空卡片。要添加设置相同的另一台主机，用卡片右上角的 **复制**：新卡片紧跟在原主机下面，账号、密码等设置一并带过去，只需要改主机地址。新主机的别名由原别名和时间戳组成，例如 `nas-20261210-113322`，因此不会重名；想换名字直接改即可。
- 卡片右上角的 **删除** 按钮从列表里移除这台主机。
- **保存** 之前不写入任何内容，离开这个面板（例如点开对话或另一个侧边栏入口）会丢失未保存的修改：关闭或刷新页面前浏览器会提醒，有未保存的修改时 **重新加载** 也会先询问。保存时按插件打开会话的规则检查每一台主机，包括跳板机是否存在、是否互相嵌套；有问题时写在对应的字段下面，文件保持不变。
- 保存后新主机立即注册，从下一次模型请求起可以使用，不需要重新加载插件。
- 主机文件还不存在时，面板显示空列表，保存时创建文件。文件里表单没有显示的键（例如 `_comment`，或某个条目自己的其他键）原样保留。
- 如果编辑期间文件被别的方式修改过（例如手动改过），保存会被拒绝，提示先 **重新加载**，以免覆盖那次修改。
- 从列表里移除一台主机后，在保存之前可以用 **撤销** 恢复。
- 文件不是有效的 JSON，或者条目不是对象时，面板改为显示文件原文，可以直接修改后 **保存 JSON**。

面板只回答带着浏览器登录凭据的请求，本机的其他程序和模型使用的工具都访问不了它。编辑时密码会显示在页面里，请留意周围的环境。

## 配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hostsFile` | 插件目录下的 `ssh-hosts.json` | 主机文件路径，相对路径相对于插件目录 |
| `hostsRescanMs` | `0` | 可选的定时检查间隔（毫秒）。默认只按需检查；填正数时另外每隔这段时间检查一次主机文件 |
| `approval` | `never` | `always` 时每个会话打开前先询问用户 |
| `hostKeyPolicy` | `tofu` | 首次连接记录主机指纹；`strict` 拒绝未知主机。指纹变化总是拒绝 |
| `knownHostsFile` | `$DSH_HOME/state/dsh-ssh-session/known-hosts.json` | 信任库 |
| `cols`、`rows` | `160`、`40` | 远端终端的大小 |
| `connectTimeoutMs`、`suPromptTimeoutMs` | `20000`、`30000` | 连接超时、等待 `su` 密码提示的时限 |
| `promptTailGraceMs`、`idleSilenceMs`、`markerIdleMs`、`timeoutMs` | `150`、`2000`、`10000`、`30000` | 一次发送的返回时机 |
| `maxReadBytes` | `262144` | 单次返回给模型的文本上限 |
| `scrollbackLines`、`scrollbackMaxBytes` | `2000`、`1048576` | 保留的远端输出行数和字节数 |
| `promptMarker` | `true` | 是否在远端 shell 中安装提示符标记 |

## 模型看到什么

系统提示里有一段说明，列出当前可用的类型，例如 `ssh/router`、`ssh/nas`，并说明：连接信息和密码来自配置、不要询问或输入密码；会话中的命令以 root 执行、不再逐条审批；`cwd` 参数对 SSH 会话无效。

打开会话后，返回给模型的是远端的初始输出和提示符。主机地址、端口、账号和密码不会出现在工具参数、工具结果或系统提示里。

## 安全说明

- 只能打开主机文件中配置的主机。
- 登录密码只用于 SSH 认证。root 密码只写入远端通道一次，由插件在 `su` 提示出现后写入，此时远端已关闭回显。第二次提示或认证失败文字会立即结束会话，不重试，避免账号被锁。
- 条目没有配置 `rootPassword` 时不执行 `su`，插件不会向远端 shell 写入任何密码。
- 会话里的每条命令都以 root 身份在远端执行。需要逐个确认时设置 `approval: always`。
- SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱。会话的沙箱模式只约束本地命令，对远端没有作用。
- 智能体发送的文本和返回的输出都记录在会话日志里。远端 shell 打印的内容（包括显示主机名的提示符）对智能体可见。
- 主机文件是明文的。请把它放在模型文件工具读不到的位置，或者至少不要提交到版本库（本目录的 `.gitignore` 已忽略 `ssh-hosts.json`）。
- **SSH 主机** 面板把密码送到浏览器里显示。读取和写入主机文件的路由只接受带 DSH 登录凭据的请求，本机的其他程序和模型使用的工具都没有这种凭据。DSH 的启动链接（带 `token` 的地址）可以换取同样的凭据，所以不要让模型看到它。

## 已知限制

- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合（例如可选的终端 bundle），否则六个 `terminal_*` 工具会重名。
- `terminal_signal` 的 `SIGINT`、`SIGTSTP` 以按键形式发往远端终端；其余信号通过关闭 SSH 通道让远端会话挂断。结果里的进程组编号固定为 `0`，因为远端前台进程组无法从本地获知。
- 远端 root shell 不是 bash 或 zsh 时没有提示符标记，每次发送要等到输出静默才返回。
- 不配置 `rootPassword` 的主机不执行 `su`，插件也不检查登录账号是否为 root。登录账号不是 root 时，会话以该账号的身份运行，而模型收到的说明仍然把 SSH 会话当作 root 会话。
- 会话不跨 DSH 重启保留。

## 排查

| 现象 | 处理方法 |
| --- | --- |
| 模型说没有可用的 SSH 主机 | `ssh-hosts.json` 不存在或内容有误。查看 DSH 日志里的 `ssh-session` 警告，修改后从下一次模型请求起生效，不需要重新加载。 |
| 打开会话时报 `the host key is not trusted` | 主机指纹与首次连接时记录的不一致，或者 `hostKeyPolicy` 是 `strict`。确认主机没有被冒充后，删除 `knownHostsFile` 里对应的条目。 |
| 打开会话时报 `su rejected the root password` 或 `the host rejected the login account or password` | 检查主机文件里对应别名的密码。插件不会重试。 |
| 打开会话时报 `the ssh2 module is not installed` | 插件目录里没有 `node_modules`。使用完整的安装包，或在插件目录运行 `npm install --omit=dev`。 |
| 侧边栏没有 **SSH 主机** | 这个入口来自插件的浏览器部分，只在带有 Web 界面、并且启用了 `dsh-ssh-session` 这个插件行时出现。改动只涉及 `client.js` 时刷新页面即可；换成新的安装包后需要重启 DSH 再刷新。确认插件目录里有 `client.js`。 |
| 保存时提示主机文件在编辑期间被修改 | 文件被别的方式改过。选择 **重新加载** 读取最新内容，再修改一次。 |
| 插件行没有激活或显示失败 | 确认 DSH 版本在 `engines.dsh` 声明的范围内（`>=0.2.2-rc.5 <0.3.0-0`），范围之外的版本会被 DSH 拒绝加载。不要同时启用官方的可选终端 bundle。 |

## 测试

```sh
node --test test/*.test.mjs
```

测试需要 Node.js 24 或更高版本。参数要写成文件模式，不要写成目录 `test/`：Node 24 把它当作匹配到目录本身的通配模式，随后把目录当作文件执行并报 `Cannot find module`。

测试用 ssh2 自带的服务端实现了一个本地模拟主机，覆盖登录、`su` 密码应答、密码错误不重试、主机指纹变化拒绝、提示符标记，以及会话的发送、读取、中断和关闭等行为。主机编辑器读写文件、检查主机和表单状态的部分另有不需要模拟主机的单元测试。

模拟主机需要在某个 `node_modules` 目录里有 `ssh2`；测试会依次在插件目录、当前 profile 和 DSH 源码仓库中查找，也可以用 `DSH_SSH_TEST_MODULES` 指定。
