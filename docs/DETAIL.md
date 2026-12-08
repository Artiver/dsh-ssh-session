# SSH sessions

Persistent root shells on the hosts you configure, driven by the agent through the `terminal_*` tools. The DSH Host process holds each session itself, so it also works in a confined sandbox mode.

## What it does

- `terminal_open` with type `ssh/<alias>` opens a session on that host. The session logs in with the configured account and switches to root with `su`.
- The session keeps its working directory, environment variables and running processes across tool calls.
- By default no sidebar terminal is opened. Connection details and passwords are read from a local host file; the agent sees the alias only.
- With `sidebar: true`, each session appears as a terminal in the side panel that you can watch and type into.

## Setup

1. Copy `ssh-hosts.example.json` to `ssh-hosts.json` beside the plugin, or set `hostsFile` to another file.
2. Fill in one entry per host:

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

`port` defaults to 22 and `rootUsername` to `root`. An optional `via` names another alias to connect through.

3. Start a new session and ask, for example: “Open an SSH session to nas and show disk usage.”

## Limits

- Only configured hosts can be opened.
- Every command in a session runs as root on the host without further approval. Set `approval: always` to approve each session before it opens.
- The DSH Host process makes the SSH connection, outside the session's local sandbox. Whatever the remote shell prints, including its prompt, is visible to the agent.
- On first contact a host key is trusted and recorded; a changed key is refused.
- Sidebar mode needs full access on the Windows Desktop build.
- Do not enable another composition that mounts `@deepseek-ai/dsh-tool-terminal` at the same time; the tool names would collide.
