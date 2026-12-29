# SSH sessions

Persistent root shells on the hosts you configure, driven by the agent through the `terminal_*` tools, plus single-file uploads and downloads over the classic SCP protocol or SFTP, selected per host. The DSH Host process holds each session and transfer itself, so it also works in a confined sandbox mode; a host may connect through a SOCKS5 proxy.

## What it does

- `terminal_open` with type `ssh/<alias>` opens a session on that host. The session logs in with the configured account and switches to root with `su`; without a `rootPassword` it uses the login shell of that account instead.
- A host may use a SOCKS5 proxy: the CONNECT tunnel is opened first and the SSH handshake runs over it, with the same host-key check and `su` step.
- `file_transfer` moves one regular file between the session workspace and a configured host, in the direction its `direction` argument names, using the protocol in the host entry's `fileTransfer` setting (`scp` by default, or `sftp`). SCP runs remote `scp -f` / `scp -t -d` over an SSH `exec` channel; SFTP uses the SSH SFTP subsystem. Local paths are confined to the session workspace, existing targets are not replaced unless `overwrite: true`, and transfers run as the SSH login account rather than through `su`.
- The session keeps its working directory, environment variables and running processes across tool calls.
- No local terminal is opened. Connection details and passwords are read from a local host file; the agent sees the alias only.
- The **Test** button on a host card opens the same SSH session with the settings currently in the form (including unsaved changes), runs `id` and returns its output; a failure reports why without showing a password. When the host key differs from the recorded fingerprint (for example after the host was updated or reinstalled), the test shows both fingerprints and offers **Trust host key**; the trust store changes only after that explicit confirmation, then you can test or connect again.
- The plugin page's **Settings** tab has an **Automatically trust host keys** switch and three groups of numeric settings — **Read size**, **Timeouts**, and **Terminal size** — for `maxReadBytes`, `connectTimeoutMs`, `suPromptTimeoutMs`, `transferTimeoutMs`, `cols`, and `rows`; `maxReadBytes` is shown in KB and the three timeouts in seconds. Changes persist to the current profile and apply immediately without restarting the plugin: `maxReadBytes` applies to running sessions, timeouts apply to the next connection, `su` prompt or transfer, and `cols`/`rows` apply to sessions opened afterwards.
- Uninstalling does not delete the data directory. **Delete data…** in the **Settings** tab of the plugin's page asks for confirmation and then deletes the host configuration and known-host fingerprints in `$DSH_HOME/dsh-ssh-session`.

## Setup

Install the package, then open **SSH hosts** in the sidebar and add one entry per host; the editor checks every entry and creates `$DSH_HOME/dsh-ssh-session/ssh-hosts.json` when it does not exist yet. `port` defaults to 22, `rootUsername` to `root`, and `fileTransfer` to `scp` (the form offers `SCP` or `SFTP`); `su` runs only when both `rootUsername` and `rootPassword` have a value, so a host that is logged in to as root needs `username` and `password` only. An optional `proxy` object reaches the host through SOCKS5 CONNECT (type `socks5`, port 1080 by default, no authentication when both credentials are omitted).

The [README](../README.md#主机文件) has the complete host-file format, the proxy fields, the configuration table, the editor walkthrough and the uninstall steps.

## Limits

- Only configured hosts can be opened.
- File transfer handles one regular file at a time and runs as the login account, not root. With `scp`, the host needs a remote `scp` that accepts the OpenSSH `-f`/`-t`/`-d` options; with `sftp`, the SSH SFTP subsystem must be enabled. Uploads cannot be atomically replaced on the remote side under either protocol: an interrupted upload may leave a partial file, and the `overwrite: false` existence probe races with the write. Remote file names containing CR/LF are unsupported. Local files are limited to the session workspace, and there is no browser upload/download interface.
- Every command in a session runs as root on the host without further approval. Set `approval: always` to approve each session before it opens.
- A host without a `rootPassword` skips `su`, and the plugin does not check whether the login account is root. Such a session runs as the login account, so leave out `rootPassword` only for the root account or an account with UID 0.
- The DSH Host process makes the SSH connection, outside the session's local sandbox. Whatever the remote shell prints, including its prompt, is visible to the agent.
- On first contact a host key is trusted and recorded; a changed key is refused and both fingerprints are shown in the SSH hosts panel, where an explicit confirmation updates the trust store. When a running session or transfer meets a changed key (or an unknown host under `strict`), DSH's approval prompt asks whether to trust the new fingerprint; only **Allow once** updates the trust store and retries the connection. A rejection, no available approval UI, or an approval policy of `never` leaves the connection failed. The fingerprint is never updated automatically.
- Turning on **Automatically trust host keys** in the plugin's **Settings** tab (or setting `autoTrustHostKey: true`) trusts and records host keys automatically, including changed keys and unknown hosts under `strict`; it skips rejection and prompts entirely. This disables host-key verification as a defense and is only for trusted environments.
- Only SOCKS5 CONNECT is supported. The proxy sees the target hostname and the size of the traffic, but the SSH payload stays encrypted; use a trusted proxy, especially on the first TOFU connection. A proxy failure never echoes the proxy address, account or password.
- The jump host (`via`) was removed in 0.1.3: a `via` left in an older host file is ignored and the session connects to the host directly. Use a `proxy`, or forward a local port to the host and point `host` and `port` at it.
- An older plugin version ignores `proxy`: after a downgrade those hosts try a direct connection, which may fail or bypass the proxy.
- Do not enable another composition that mounts `@deepseek-ai/dsh-tool-terminal` at the same time; the tool names would collide.
- While you edit in the **SSH hosts** panel, passwords are shown on the page. Save before you switch to another panel or leave the page; unsaved changes are lost. The file **Export** writes is plain text, like the host file.
