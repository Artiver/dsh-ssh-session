# SSH 会话

在你配置的主机上打开持久的 root shell，由智能体通过 `terminal_*` 工具操作。会话由 DSH 的 Host 进程直接持有，在受限的沙箱模式下也能使用。

## 功能

- 以类型 `ssh/<别名>` 调用 `terminal_open`，即可在该主机上打开会话。会话用配置的账号登录，并通过 `su` 切换到 root。
- 会话的工作目录、环境变量和运行中的进程在多次工具调用之间保持。
- 默认不打开侧栏终端。连接信息和密码从本地主机文件读取，智能体只能看到别名。
- 设置 `sidebar: true` 后，会话会显示为侧栏里的终端，你可以观看并在其中输入。

## 设置

1. 把 `ssh-hosts.example.json` 复制为插件旁的 `ssh-hosts.json`，或者用 `hostsFile` 指定另一个文件。
2. 为每台主机填写一个条目：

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

`port` 默认为 22，`rootUsername` 默认为 `root`。可选的 `via` 指定另一台作为跳板的主机别名。

3. 新建会话，例如输入：“打开到 nas 的 SSH 会话，看看磁盘占用。”

## 限制

- 只能打开已配置的主机。
- 会话中的每条命令都以 root 身份在主机上执行，不再逐条审批。设置 `approval: always` 可让每个会话在打开前先获得批准。
- SSH 连接由 DSH 的 Host 进程发起，不经过会话的本地沙箱。远端 shell 打印的内容（包括提示符）对智能体可见。
- 首次连接时记录并信任主机指纹；指纹变化后会拒绝连接。
- 侧栏模式在 Windows 桌面版需要会话处于完全访问模式。
- 不要同时启用另一个挂载了 `@deepseek-ai/dsh-tool-terminal` 的组合，否则工具名会冲突。
