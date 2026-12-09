# pvoutput-mcp

A read-only [MCP](https://modelcontextprotocol.io) server for your own [PVOutput.org](https://pvoutput.org) solar data. It lets Claude Code, Codex, Cursor, Claude Desktop, VS Code and other MCP clients answer questions such as:

- "Did I use more power this December than last December?"
- "Is my solar less efficient this year than last year?"
- "What was my best day this month, and what was the weather?"
- "How did today's generation compare with yesterday's?"

It only reads data. It never uploads, edits or deletes anything in PVOutput, and it stays well inside PVOutput's rate limits.

## Requirements

- Node.js 22.13 or later.
- A PVOutput System Id and an API key. Log in to pvoutput.org and open Settings (https://pvoutput.org/account.jsp). Under API Settings, set API Access to Enabled, generate a read-only key, and click Save. Your System Id is listed on the same page under Registered Systems. A read-only key is recommended because this server never writes; a new key is rejected until you click Save.

## Quick start

```sh
npx pvoutput-mcp setup
```

While the package is unpublished, build it from a clone instead:

```sh
git clone <this repository>
cd pvoutput-mcp
npm ci
npm run build
node dist/cli.js setup
```

Setup asks for your System Id and read-only API key (the key is not shown as you type), checks them with one PVOutput call, and shows the system it found. It saves the key in your operating system's secret store (macOS Keychain, Windows Credential Manager, or a Secret Service such as gnome-keyring on Linux). If PVOutput has no time zone for the system, setup asks for one.

If `claude` or `codex` is on your PATH, setup offers to register the server with each one. The first system is registered as `pvoutput` and later ones as `pvoutput-<system id>`. If the name is already registered, setup asks before replacing it. From an npm install it registers `npx -y pvoutput-mcp@<version> --system <id>`, pinned to the version you ran; from a local build it registers the absolute paths of `node` and `dist/cli.js`, using the `node` on your PATH (such as `/opt/homebrew/bin/node`, which survives upgrades) when it is version 22.13 or later, and otherwise the `node` that ran setup.

Setup needs an interactive terminal, so run it in a normal terminal window, not through another program (such as Claude Code's `!` prefix).

Restart your MCP client afterwards. `pvoutput-mcp --help` lists every command and `pvoutput-mcp --version` prints the version.

## Manual registration

After `setup` has saved your key, any client can start the server with `--system <id>`. The examples use System Id `12345`; replace it with yours. For a local build, use the absolute path to `node` as the command and `["/abs/path/pvoutput-mcp/dist/cli.js", "--system", "12345"]` as the arguments.

**Claude Code**

```sh
claude mcp add --scope user pvoutput -- npx -y pvoutput-mcp --system 12345
```

**Codex**

```sh
codex mcp add pvoutput -- npx -y pvoutput-mcp --system 12345
```

**Cursor** (`~/.cursor/mcp.json`) and **Claude Desktop** (`claude_desktop_config.json`: on macOS in `~/Library/Application Support/Claude/`, on Windows in `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "pvoutput": {
      "command": "npx",
      "args": ["-y", "pvoutput-mcp", "--system", "12345"]
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`, or the user-level MCP configuration):

```json
{
  "servers": {
    "pvoutput": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "pvoutput-mcp", "--system", "12345"]
    }
  }
}
```

**Pinning a version.** `npx -y pvoutput-mcp` runs the latest release each time. To stay on one version, write `pvoutput-mcp@1.2.3` instead (setup does this for you).

**Windows.** Wrap the command in `cmd /c`: the command becomes `cmd` and the arguments start with `"/c", "npx", "-y", ...`. For Claude Code: `claude mcp add --scope user pvoutput -- cmd /c npx -y pvoutput-mcp --system 12345`.

## Environment variables (Docker, CI, headless Linux)

Where there is no secret store, for example in a container or on a headless Linux server, pass the credentials as environment variables and start the server without `--system`:

| Variable | Meaning |
|---|---|
| `PVOUTPUT_API_KEY` | The API key. |
| `PVOUTPUT_SYSTEM_ID` | The System Id. |
| `PVOUTPUT_TZ` | Optional. An IANA time zone (e.g. `Australia/Sydney`) that replaces the one PVOutput reports. Required if PVOutput's is blank. |

Both `PVOUTPUT_API_KEY` and `PVOUTPUT_SYSTEM_ID` must be set. They are plain text wherever you put them (shell profiles, client config files, container definitions), so use a dedicated read-only key. When the server is started with `--system`, these variables are ignored and only the secret store is used.

```sh
claude mcp add --scope user pvoutput -e PVOUTPUT_API_KEY=your-key -e PVOUTPUT_SYSTEM_ID=12345 -- npx -y pvoutput-mcp
```

## Multiple systems

Run `setup` once per system. Each one's key is stored under its System Id, and each is registered as its own server (`pvoutput`, then `pvoutput-<system id>`), started with its own `--system <id>`. Cached data and rate-limit budgets are kept separately per key and system.

## Tools

| Tool | Inputs | Returns |
|---|---|---|
| `get_system` | none | Name, size, panels, inverter, orientation, tilt, install date, location, time zone and donor status. |
| `get_periods` | `group`: `month` or `year`; `from?`, `to?` | Per month or year: generation, export, consumption, imports, number of days with output, and efficiency. The cheap way to compare months or years. A range that starts or ends mid-period (e.g. 1-10 December) is answered for exactly those dates. |
| `get_daily` | `from`, `to`; `refresh?` | Per day: generation, export, consumption, peak power and time, conditions, temperatures, imports and efficiency. |
| `get_statistics` | `from?`, `to?` (default: lifetime) | Totals, average/min/max daily generation, average efficiency, and record efficiency with its date; consumption totals when the system reports them. |
| `get_intraday` | `date?` (default: today); `detail?`: `summary` (default) or `readings`; `refresh?` | Summary: energy, peak power and time, first and last reading, reading interval. `readings` adds every reading with its time. |

Dates are `YYYY-MM-DD` in the system's time zone. Energy is in Wh, power in W, temperature in °C. Values PVOutput doesn't have are `null`, not zero; consumption and import fields are often `null` because many systems upload generation only.

Every result is JSON with `data` and `meta`:

| `meta` field | Meaning |
|---|---|
| `fetched_at` | When the oldest part of the answer was fetched from PVOutput. |
| `coverage` | The exact `from`/`to` the data covers and, for months and years, the days in each period and the days with output. |
| `complete` | `false` when part of the range could not be fetched; `remaining` lists the missing ranges. |
| `retry_after` | When the rate limit resets, in the system's local time, if a call was refused. |
| `stale` | `true` when some data is older than its freshness limit but was served because PVOutput couldn't be asked. |
| `warnings` | Plain-language notes, such as "current period is partial". |

## Rate limits

PVOutput allows 60 requests an hour (300 for donors), and `get_statistics` has its own limit of 12 an hour (60 for donors). Every request goes through one budget shared by all servers using the same key on this machine, and the server keeps a reserve of 10 requests for your other tools, such as your uploader. Set `PVOUTPUT_RESERVE` to change it. The reserve is best effort when another app uses the same key, because that app's use only shows up in PVOutput's next reply.

When the budget runs out, tools answer from what is stored, with `complete: false` and a `retry_after` time. They never wait or retry on their own.

## Caching and freshness

Answers are stored locally so repeat questions cost no requests. Data that can still change is re-fetched sooner:

| Data | Re-fetched after |
|---|---|
| Days: today and the 3 days before | 1 hour |
| Days: empty days in the last 30 days | 24 hours |
| Days: older | 30 days |
| Months and years: current, or ended 3 days ago or less | 1 hour |
| Months and years: older | 7 days |
| Statistics: range reaching the last 3 days | 1 hour (otherwise 7 days) |
| Readings: today | 5 minutes |
| Readings: the 3 days before today | 1 hour |
| Readings: older | Kept until `refresh` |
| System details | 24 hours |

If you correct or upload old data in PVOutput, ask for it again with `refresh: true` (`get_daily` and `get_intraday`, up to 366 days at a time), or clear the cache:

```sh
npx pvoutput-mcp cache clear                 # all systems
npx pvoutput-mcp cache clear --system 12345  # one system
```

Clearing the cache keeps the rate-limit state, so it never resets the budget.

Where data lives:

| | macOS | Windows | Linux |
|---|---|---|---|
| State (rate-limit budget, system list, time zone overrides) | `~/Library/Application Support/pvoutput-mcp` | `%APPDATA%\pvoutput-mcp` | `$XDG_STATE_HOME/pvoutput-mcp` (default `~/.local/state`) |
| Cache (PVOutput data, safe to delete) | `~/Library/Caches/pvoutput-mcp` | `%LOCALAPPDATA%\pvoutput-mcp` | `$XDG_CACHE_HOME/pvoutput-mcp` (default `~/.cache`) |

Set `PVOUTPUT_MCP_STATE_DIR` or `PVOUTPUT_MCP_CACHE_DIR` to use other directories.

## Troubleshooting

- **"PVOutput rejected the API key" (HTTP 401).** Check that API Access is on in PVOutput's Settings, that you clicked Save after creating the key, and that the key belongs to the System Id you entered. Then run `setup` again.
- **"PVOutput did not return a time zone".** Run `setup` again and enter one when asked, or set `PVOUTPUT_TZ`.
- **"No persistent secret store" on Linux.** Setup needs a Secret Service (gnome-keyring, KWallet or KeePassXC) and refuses to use the kernel keyring, which forgets keys on reboot. On a headless server, use the environment variables instead.
- **Tools say PVOutput is not set up.** Run `npx pvoutput-mcp setup`, or check that the `--system` id in your client's configuration matches a system you set up.
- **`complete: false` with `retry_after`.** The hourly budget is used up. Ask again after that time.

## Privacy and security

- The API key is kept in your operating system's secret store (or the environment variables you set). It is sent only to `https://pvoutput.org`, only in request headers, and never written to logs, errors, the local databases or file names.
- Your data stays on your machine, in the directories above. Nothing is sent anywhere except PVOutput.

## Licence

MIT. See [LICENSE](LICENSE).
