# SSH sessions

Persistent root shells on the hosts you configure, driven by the agent through the `terminal_*` tools. The DSH Host process holds each session itself, so it also works in a confined sandbox mode.

## What it does

- `terminal_open` with type `ssh/<alias>` opens a session on that host. The session logs in with the configured account and switches to root with `su`; without a `rootPassword` it uses the login shell of that account instead.
- A host may use a SOCKS5 proxy: the CONNECT tunnel is opened first and the SSH handshake runs over it, with the same host-key check and `su` step.
- The session keeps its working directory, environment variables and running processes across tool calls.
- No local terminal is opened. Connection details and passwords are read from a local host file; the agent sees the alias only.
- Uninstalling does not delete the data directory. **Delete data…**, before **Uninstall** on the plugin's page, asks for confirmation and then deletes the host configuration and known-host fingerprints in `$DSH_HOME/dsh-ssh-session`.

## Setup

1. Add your hosts. Open **SSH hosts** in the sidebar and fill them in on that page: the editor checks every host and creates the host file when it does not exist yet. **Download template** opens the system save dialog and saves the bundled `ssh-hosts.example.json` where you choose; fill it in and bring it back with **Import**. **Export** saves the hosts the form shows (including unsaved edits) as a JSON file of the same structure, for a backup. Or copy `ssh-hosts.example.json` to `ssh-hosts.json` in the plugin's data directory (`$DSH_HOME/dsh-ssh-session/`, which is `~/.dsh/dsh-ssh-session/` unless `DSH_HOME` is set; set `hostsFile` to keep it elsewhere) and fill in one entry per host:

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

2. Check how each host is entered. `port` defaults to 22 and `rootUsername` to `root`. `su` runs only when both `rootUsername` and `rootPassword` have a value; a host that is logged in to as root needs `username` and `password` only. To go through a proxy, add `proxy` to the entry:

```json
{
  "proxy": {
    "type": "socks5",
    "host": "127.0.0.1",
    "port": 7890,
    "username": "proxy-user",
    "password": "proxy-password"
  }
}
```

`type` may be omitted and is always `socks5`; `port` defaults to 1080; leaving out both `username` and `password` means no authentication. The proxy resolves the target hostname (socks5h), so local DNS and `/etc/hosts` do not apply to proxied targets.

3. Start a new session and ask, for example: “Open an SSH session to nas and show disk usage.”

## Limits

- Only configured hosts can be opened.
- Every command in a session runs as root on the host without further approval. Set `approval: always` to approve each session before it opens.
- A host without a `rootPassword` skips `su`, and the plugin does not check whether the login account is root. Such a session runs as the login account, so leave out `rootPassword` only for the root account or an account with UID 0.
- The DSH Host process makes the SSH connection, outside the session's local sandbox. Whatever the remote shell prints, including its prompt, is visible to the agent.
- On first contact a host key is trusted and recorded; a changed key is refused.
- Only SOCKS5 CONNECT is supported. The proxy sees the target hostname and the size of the traffic, but the SSH payload stays encrypted; use a trusted proxy, especially on the first TOFU connection. A proxy failure never echoes the proxy address, account or password.
- An older plugin version ignores `proxy`: after a downgrade those hosts try a direct connection, which may fail or bypass the proxy.
- Do not enable another composition that mounts `@deepseek-ai/dsh-tool-terminal` at the same time; the tool names would collide.
- While you edit in the **SSH hosts** panel, passwords are shown on the page. Save before you switch to another panel or leave the page; unsaved changes are lost. The file **Export** writes is plain text, like the host file.
