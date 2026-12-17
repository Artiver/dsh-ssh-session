# SSH 会话

在你配置的主机上打开持久的 root shell，由智能体通过 `terminal_*` 工具操作。会话由 DSH 的 Host 进程直接持有，在受限的沙箱模式下也能使用。

## 功能

- 以类型 `ssh/<别名>` 调用 `terminal_open`，即可在该主机上打开会话。会话用配置的账号登录，并通过 `su` 切换到 root；没有配置 `rootPassword` 时不执行 `su`，直接使用登录账号的 shell。
- 主机可以配置 SOCKS5 代理：连接先经过代理的 CONNECT 隧道，再完成 SSH 握手；主机指纹校验和 `su` 都不变。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持。
- 不打开本地终端。连接信息和密码从本地主机文件读取，智能体只能看到别名。
- 卸载不会删除数据目录。插件详情页里 **卸载** 前面的 **删除数据** 会先确认，再删除 `$DSH_HOME/dsh-ssh-session` 里的主机配置和已知主机指纹。

## 设置

1. 添加主机。可以打开侧边栏里的 **SSH 主机**，在里面填写并保存：面板会检查每一台主机，主机文件还不存在时自动创建。面板顶部的 **模板** 会弹出系统的保存对话框，把随插件提供的 `ssh-hosts.example.json` 保存到选定的位置，照着填好后用 **导入** 把主机读进表单；**导出** 把表单里当前的主机（包括尚未保存的修改）保存成同样结构的 JSON 文件，可以当作备份。也可以把 `ssh-hosts.example.json` 复制为插件数据目录里的 `ssh-hosts.json`（`$DSH_HOME/dsh-ssh-session/`，没有设置 `DSH_HOME` 时就是 `~/.dsh/dsh-ssh-session/`；想放在别处就设 `hostsFile`），在文件里为每台主机填写一个条目：

```json
{
  "hosts": {
    "nas": {
      "host": "192.168.1.20",
      "port": 22,
      "username": "ubuntu",
      "password": "…",
      "rootUsername": "root",
      "rootPassword": "…"
    }
  }
}
```

2. 核对每台主机的连接方式。`port` 默认为 22，`rootUsername` 默认为 `root`。`rootUsername` 和 `rootPassword` 都有值时才执行 `su`；以 root 直接登录的主机只需填写 `username` 和 `password`。需要经过代理时，在条目里加 `proxy`：

```json
{
  "proxy": {
    "type": "socks5",
    "host": "127.0.0.1",
    "port": 7890,
    "username": "代理账号",
    "password": "代理密码"
  }
}
```

`type` 可省略，只支持 `socks5`；`port` 默认 1080；`username` 和 `password` 都省略时不认证。主机名交给代理解析（socks5h），本机 DNS 和 `/etc/hosts` 对代理目标不生效。

3. 新建会话，例如输入：“打开到 nas 的 SSH 会话，看看磁盘占用。”

## 限制

- 只能打开已配置的主机。
- 会话中的每条命令都以 root 身份在主机上执行，不再逐条审批。设置 `approval: always` 可让每个会话在打开前先获得批准。
- 没有配置 `rootPassword` 的主机不执行 `su`，插件也不检查登录账号是否为 root。这样的会话以登录账号的身份运行，所以请只对 root 账号或 UID 为 0 的账号省略 `rootPassword`。
- SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱。远端 shell 打印的内容（包括提示符）对智能体可见。
- 首次连接时记录并信任主机指纹；指纹变化后会拒绝连接。
- 代理只支持 SOCKS5 CONNECT。代理能看到目标主机名和流量大小，但 SSH 载荷仍然加密；首次 TOFU 仍应使用可信的代理。代理失败的错误不会回显代理地址、账号或密码。
- 旧版本插件会忽略 `proxy`：降级后这些主机会尝试直连，可能连接失败，也可能绕过代理。
- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合，否则工具名会冲突。
- 在 **SSH 主机** 面板里编辑时，密码会显示在页面里。切换到别的面板或离开页面前请先保存，未保存的修改会丢失。**导出** 写出的文件和主机文件一样是明文的，请选择合适的位置保存。
