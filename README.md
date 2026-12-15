# Claude Code Usage Statusline

**English** · [繁體中文](README.zh-TW.md)

A status line for [Claude Code](https://claude.com/claude-code) that shows the current model, its **reasoning effort level**, and your subscription's **5-hour and weekly usage** with reset countdowns — at a glance, on every prompt.

```
Opus 4.8·high | 5h 87% left (3h12m) | week 62% left (4d6h)
```

The real thing, with every segment on (`all`) in a wide window:

![the status line running in Claude Code](docs/statusline-en.png)

Labels are dimmed and the numbers stay bright; the quota and context percentages
turn green → yellow → red as the room left shrinks. Narrow the window and
`context` onwards drops to a second row on its own.

The `·high` after the model name is the live reasoning effort (`low` / `medium` / `high` / `xhigh` / `max`) — handy because higher effort burns through your quota faster. It is omitted for models that don't support the effort parameter.

Usage data is read straight from the JSON that Claude Code passes to the status line (`rate_limits` and `effort`). **No API calls, no tokens, no keys.**

## Features

- **Native on Windows** — runs in CMD/PowerShell as well as macOS, Linux, and WSL. No bash or `jq` required.
- **Zero dependencies** — pure Node.js, nothing to `npm install`.
- **Single file** — the whole installer is one `install.mjs`, so it works as a `curl | node` one-liner.
- **Pick your segments** — choose which parts to show (model, effort, quota, account) and preview before installing. See [Customize segments](#customize-segments).
- **Non-destructive install** — merges into `~/.claude/settings.json`, preserving your existing settings.

## Install in 3 steps

**1.** Make sure [Node.js](https://nodejs.org) is installed (run `node --version` — if you see a version number, you're set).

**2.** Copy the one line for your system and paste it into your terminal, then press Enter:

- **macOS / Linux / WSL** — paste into Terminal:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.mjs | node -
  ```

- **Windows** — paste into PowerShell:

  ```powershell
  irm https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.ps1 | iex
  ```

**3.** Quit Claude Code completely and reopen it. Done — usage appears after your first message.

> Prefer a Traditional Chinese status line? Use the commands in the [繁體中文 README](README.zh-TW.md).

## Customize segments

You choose which parts appear, and in what order, by passing a comma-separated list:

| segment   | shows                                                                  |
| --------- | --------------------------------------------------------------------- |
| `model`   | model display name (e.g. `Opus 4.8`)                                  |
| `effort`  | reasoning effort level — appended to the model as `·high`. Higher effort burns quota faster |
| `5h`      | 5-hour quota remaining + reset countdown                              |
| `week`    | weekly quota remaining + reset countdown                              |
| `account` | account name (the part before `@` in your Claude login email) |
| `email`   | full account email                                          |
| `ctx`     | how full the context window is, in percent                  |
| `tokens`  | tokens this session has burned — output, and new input (input + cache creation; cache reads excluded). Subagent turns included |
| `cost`    | this session's cost in USD, as Claude Code reports it       |

Default is `model,effort,5h,week`. `all` means `model,effort,5h,week,account,ctx,tokens,cost`.
`account` / `email` are read from your existing `~/.claude.json` — nothing is sent anywhere.

**Language.** English by default; pass `zh` for Traditional Chinese. Both the argument
and `CLAUDE_SL_LANG` are read, and `en` wins over a `zh` that's already baked into
your `settings.json` — so one window can differ without editing settings or
restarting anything else: `CLAUDE_SL_LANG=en claude`.

**Two rows when it doesn't fit.** With `ctx` in the list, a line too wide for the
terminal moves `ctx` and everything after it to a second row; widen the window and
it goes back to one. Claude Code sets `COLUMNS` before every render, so this
follows a resize on its own — no configuration.

**Colors carry the urgency.** Labels are dimmed and the numbers stay bright, so the
line has a focal point instead of eight equally loud fields; the two percentages
are green / yellow / red by how much room is left (quota remaining, context still
free). They also run in opposite directions — quota is what's **left**, `ctx` is
what's **used** — so each says which it is. `NO_COLOR=1` turns color off, and
escape codes are stripped before the width check, so color never costs a column.

> **Heads-up on `account` / `email` with multiple windows.** The status line JSON
> contains no account field, and `~/.claude.json` stores only the **last login**, so
> if you run several windows on different accounts they'll all show that one account.
> For a correct per-window label, set `CLAUDE_SL_ACCOUNT` before launching Claude Code
> in that window (e.g. `CLAUDE_SL_ACCOUNT=work@acme.com claude`), or give each account
> its own `CLAUDE_CONFIG_DIR`. The script checks `CLAUDE_SL_ACCOUNT` first, then
> `.claude.json` under `CLAUDE_CONFIG_DIR`, then `~/.claude.json`.

> **What `tokens` counts.** Claude Code hands the status line only context-window
> snapshots, never a running total, so this segment adds up the session transcript
> itself and caches its progress in `<usage dir>/sessions/` — later renders read
> only the bytes that were appended since. It counts **output + new input**
> (input + cache creation) and deliberately skips cache reads, because re-sending
> the same cached prompt every turn isn't new work; subagent turns are included.
> Expect a smaller number than tools that count cache reads.

**Preview before you install.** The `demo` flag renders a sample line from fake data, no Claude Code needed:

```bash
node statusline-limits.mjs zh all demo
# Opus 4.8·high | 5h 剩 87% (3h12m) | 週 剩 62% (4d6h) | your-name

node statusline-limits.mjs model,effort,5h,week,email demo
# Opus 4.8·high | 5h 87% left (3h12m) | week 62% left (4d6h) | you@example.com
```

Install with your chosen segments by appending them:

```bash
# macOS / Linux / WSL
curl -fsSL https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.mjs | node - zh all
```

```powershell
# Windows
$env:CLAUDE_SL_LANG="zh"; $env:CLAUDE_SL_SEGMENTS="all"; irm https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.ps1 | iex
```

> **Using an AI agent to set this up?** Point it at [`AGENTS.md`](AGENTS.md) — it tells the agent to offer the segment menu, render a preview, and install your selection.

## Multi-account dashboard

Running several Claude subscriptions (e.g. one `CLAUDE_CONFIG_DIR` per account)? The dashboard shows **every account's 5-hour and weekly quota side by side** in your browser — one card per account, merged by email across machines, in a single flat list, with usage bars, reset countdowns, email/plan/model, and data freshness. If the same account is also logged in on another machine (or WSL), that copy doesn't get its own card — it shows up as an "others" status line under the main card instead. Auto-refreshes every 30 seconds.

**Try it right now** (fake data, reads nothing, no install):

```bash
curl -fsSL https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/dashboard.mjs | node - demo
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/dashboard.mjs | node - demo
```

### Organizing multiple accounts

Two roles, and it helps to decide which each account plays:

- **Flex slot** — the default `~/.claude` (no `CLAUDE_CONFIG_DIR` set). Disposable: `/login` swaps whoever's in it whenever you like. Good for a throwaway or short-lived account you don't want to track over time.
- **Fixed account** — its own dedicated `CLAUDE_CONFIG_DIR` (e.g. `~/.claude-work`), logged in once. Stable identity, so the dashboard can follow its quota across sessions.

Rule of thumb: give any account you want to **watch in the dashboard** a fixed config dir; leave temporary ones in the flex slot.

**Real usage in 3 steps:**

1. Give each account its own config dir and log in once per dir: `CLAUDE_CONFIG_DIR=~/.claude-b claude`
2. Install the status line (top of this README) — the installer now also drops `dashboard.mjs` into `~/.claude/` and, on Windows, puts a **"Claude Usage Dashboard" shortcut on your desktop**. On macOS/Linux it prints a ready-made `claude-usage` alias for your shell rc.
3. Launch it — double-click the shortcut, use the alias, or run the same one-liner as above without `demo` (add `--live` for idle accounts):

```bash
node ~/.claude/dashboard.mjs           # snapshots only, zero API calls
node ~/.claude/dashboard.mjs --live    # + query Anthropic for accounts with no open window
```

**Adding and removing accounts.** The dashboard discovers accounts from files, so there's nothing to register:

- **Add:** `CLAUDE_CONFIG_DIR=~/.claude-<name> claude`, then `/login`. Its card appears the first time the status line renders in that window.
- **Remove:** delete the config dir, then delete its snapshot `~/.claude-usage/<profile>.json` — otherwise the account lingers as a permanently stale (grey) card. The snapshot filename is the config dir's basename (`.claude-work.json`). To hide a card without deleting anything, use `CLAUDE_SL_IGNORE` (below), or set `CLAUDE_SL_MAX_AGE_DAYS` to drop cards you haven't used in a while.

**How it gets the data — two sources, merged per account:**

1. **Snapshots (default, zero API calls).** Whenever the status line renders, it also drops that profile's latest `rate_limits` into `~/.claude-usage/<profile>.json`. The dashboard reads those files — nothing else. Data is as fresh as the last prompt you sent in each account's window; a card goes `stale` after 15 minutes without one. On Windows the dashboard also scans every WSL distro's `~/.claude-usage`, so native and WSL windows land on the same page. Set `CLAUDE_SL_ACCOUNT` before launching a window to give its card a friendly display name instead of the dir name.

2. **Live mode (`--live`, opt-in).** Additionally reads each profile's OAuth token from `<config-dir>/.credentials.json` and queries Anthropic's usage endpoint directly — fresh numbers even for accounts with no open window. Tokens never leave your machine (the only request goes to `api.anthropic.com`), but note this endpoint is undocumented and rate-limits aggressively, so results are cached for 60 seconds. An expired token only shows as a red line when **no** copy of that account still has a working one — one healthy token proves the account is fine, and the dead copy refreshes the next time that machine opens Claude Code.

```bash
node dashboard.mjs zh --live          # snapshots + live polling
node dashboard.mjs --port 8080       # custom port
node dashboard.mjs --no-open         # don't auto-launch the browser
node dashboard.mjs --takeover        # if the port is taken, ask the running instance to shut down and take over
node dashboard.mjs --live --daemon   # run detached — survives closing the terminal
node dashboard.mjs --status          # is a daemon serving this port?
node dashboard.mjs --stop            # stop it
```

**Running it as a background/startup service.** `--takeover` lets you register the dashboard as a startup item without worrying about "port already in use" — the new instance POSTs `/api/shutdown` to whichever instance is already listening, waits for it to exit, and then binds the port itself. On Windows, a simple way to get this running at login: put a shortcut in your Startup folder (`shell:startup`) that runs `wscript.exe` against a tiny `.vbs` wrapper (so no console window flashes) invoking `node dashboard.mjs --takeover --no-open`; each login (or manual re-run after an upgrade) then cleanly replaces the previous instance instead of failing to bind.

**Keeping it alive without a startup item (`--daemon`).** Without `--daemon` the dashboard dies with its terminal. `--daemon` starts it detached and prints the pid; `--status` / `--stop` manage it later, and `--daemon --takeover` replaces whatever instance currently holds the port. A daemon still ends on reboot, logout or `wsl --shutdown` — for start-at-login, use the startup-item recipe above.

| env var | meaning |
| --- | --- |
| `CLAUDE_USAGE_DIRS` | extra snapshot dirs, `;`-separated |
| `CLAUDE_CONFIG_DIRS` | config dirs for `--live`, `;`-separated (default: every `~/.claude*` dir with a `.credentials.json`) |
| `CLAUDE_SL_SNAPSHOT=0` | stop the status line from writing snapshots |
| `CLAUDE_SL_USAGE_DIR` | where the status line writes snapshots (default `~/.claude-usage`) |
| `CLAUDE_SL_IGNORE` | profile keys to hide, `;`-separated; matches `key` (`.claude-c`) or `key\|host` |
| `CLAUDE_SL_MAX_AGE_DAYS` | hide snapshot-only cards not updated in N days (default `0` = keep forever; live cards are never aged out) |
| `CLAUDE_USAGE_DOCS_DIR` | local markdown dir to serve read-only at `/docs` (rendered, linked from the dashboard header). Unset = the route and the link don't exist. Lets you read private runbooks next to the dashboard without their content ever entering this repo |

Profiles are identified by **config dir name + host** underneath, because a Windows `.claude-b` and a WSL `.claude-b` can be different logins — but since quota belongs to the account, not the machine, entries sharing an email are merged into one card, and every other machine's copy is folded into that card's "others" list instead of getting a card of its own. Each card shows the account's email (best effort — `.claude.json` only records the last login), plan, model, usage bars with reset countdowns, and per-model weekly caps in live mode. After you `/login` a *new* account into an existing config dir, that email only refreshes once that account renders the status line at least once, so the dashboard (and status line) may briefly show the previous login's address.

### Windows + WSL on one page

Nothing to configure. Both sides write their own snapshots, and a dashboard **running on Windows** additionally reads every WSL distro's copy — the distros come from `wsl -l -q`, their homes from `\\wsl$\<distro>\home\<user>`:

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420}} }%%
flowchart TD
  subgraph WIN["Windows"]
    WCC["Claude Code · profile .claude-b"]
    WSNAP["%USERPROFILE%\.claude-usage\.claude-b.json<br/>host: DESKTOP (win32)<br/>email: you@example.com"]
    WCC -- "statusline writes" --> WSNAP
  end
  subgraph WSLD["WSL (any distro)"]
    LCC["Claude Code · profile .claude-b"]
    LSNAP["~/.claude-usage/.claude-b.json<br/>host: Ubuntu (wsl)<br/>email: you@example.com"]
    LCC -- "statusline writes" --> LSNAP
  end
  DASH["dashboard.mjs — running on Windows<br/>reads both dirs, merges entries by email"]
  WSNAP -- "own home dir" --> DASH
  LSNAP -- "wsl -l -q, then \\wsl$\distro\home\user" --> DASH
  CARD["ONE card per account, not per machine<br/>you@example.com<br/>5h 87% left · week 62% left<br/>others: Ubuntu (wsl) · updated 12m ago"]
  DASH --> CARD
```

Because cards are merged by email, one account logged in on both sides is **one card**, with the WSL copy folded into its "others" line. Two cards for what you think is one account means the two sides are logged into different accounts.

The scan only goes one way. To get the same page from a dashboard **running inside WSL**, point it at the Windows snapshot dir:

```bash
CLAUDE_USAGE_DIRS='/mnt/c/Users/<you>/.claude-usage' node ~/.claude/dashboard.mjs
```

That covers snapshot mode. Don't do the equivalent with `CLAUDE_CONFIG_DIRS` for `--live`: a Windows config dir opened through `/mnt/c` is labelled with the WSL distro's host name, so it collides with the WSL profile of the same dir name. Run `--live` on the Windows side instead.

## Token ledger (optional)

`token-ledger.mjs` scans the Claude Code transcripts on your machine (`~/.claude*/projects/**.jsonl`, subagents included) and totals tokens and an **estimated cost** by conversation topic, day, main conversation vs. dispatched subagents, model, project and profile. Keep-warm conversations (project directory name contains `-claude-keepwarm`) stay out of the rankings and are totalled separately.

**Why schedule `scan`:** Claude Code keeps transcripts for about 30 days by default. The ledger keeps one row per transcript file, so after a file is cleaned up its history stays in the ledger. If you don't scan regularly, whatever gets cleaned up in between is lost.

The installer (see Install above) puts the script at `~/.claude/token-ledger.mjs` next to the dashboard. Output labels are in Traditional Chinese for now.

```bash
node ~/.claude/token-ledger.mjs scan             # update the ledger (incremental)
node ~/.claude/token-ledger.mjs report [--days N|all] [--json]   # default: last 14 days
node ~/.claude/token-ledger.mjs export [--days N|all] > tokens.csv   # default: everything in the ledger
node ~/.claude/token-ledger.mjs demo [--json]    # built-in fake data, reads and writes nothing
```

`export` writes one CSV line per transcript file × day × model, the finest grain the ledger keeps: the five token kinds, total, estimated cost, the session title, main/sub, keep-warm flag and the file's turns, context peak, compactions and timestamps. Keep-warm lines are included and flagged. The file is UTF-8 with a BOM so Excel shows CJK titles correctly. The dashboard's token page has the same export as a link, for whichever range is selected (`/tokens.csv?days=N|all`).

| Env var | Meaning |
| --- | --- |
| `CLAUDE_SL_USAGE_DIR` | usage dir that holds `ledger/files.jsonl` (default `~/.claude-usage`) |
| `CLAUDE_LEDGER_ROOTS` | config dirs to scan, separated by the OS path delimiter (default: every `$HOME/.claude*` that has a `projects/` dir). Point at the config dir itself, e.g. `~/.claude:~/.claude-work`, not its parent |
| `CLAUDE_LEDGER_TZ` | time zone used to bucket days (default `Asia/Taipei` — set it if you live elsewhere, or days shift) |
| `CLAUDE_LEDGER_PRICES` | path to a JSON file that replaces the built-in price table wholesale |

**Run it hourly.** With cron, use an absolute node path (`command -v node` prints it). The `mkdir` matters: the log's directory must exist before the redirect opens it.

```cron
0 * * * * mkdir -p "$HOME/.claude-usage/ledger" && /abs/path/to/node "$HOME/.claude/token-ledger.mjs" scan >> "$HOME/.claude-usage/ledger/cron.log" 2>&1
```

On Windows, create an hourly task in Task Scheduler that runs `node.exe "%USERPROFILE%\.claude\token-ledger.mjs" scan` (not tested yet).

**Dashboard.** When `token-ledger.mjs` sits next to `dashboard.mjs`, the dashboard header gets a "Token usage" link. The page is `/tokens?days=7|14|30|90|all` and the JSON is `/api/tokens`. Without the file the feature doesn't appear. A dashboard running on Windows also reads each WSL distro's ledger.

**Limits.** Costs are estimated from Claude API list prices. Subscription plans aren't billed that way, so use the numbers to compare sizes, not as a bill. The price table lives in one place in the file and needs updating when official prices change. Fast mode, US-only inference (1.1x) and the Haiku 5.5 tier above 100K prompt tokens are not modeled. Advisor-tool tokens are counted under the advisor's own model. Runs that save no transcript (e.g. `claude -p --no-session-persistence`) never show up. A forked subagent can repeat one of its parent's messages, which is then counted twice — a rounding error in practice.

**Privacy.** Everything stays on your machine; the dashboard listens on 127.0.0.1 only.

## How it works

The installer:

1. Writes the status line script to `~/.claude/statusline-limits.mjs` (and `dashboard.mjs` and `token-ledger.mjs` next to it).
2. Detects the current Node.js path (`process.execPath`) and home directory, then builds a machine-specific command.
3. Merges a `statusLine` entry into `~/.claude/settings.json`, leaving your other settings untouched.

The status line script itself is embedded in `install.mjs` as base64, which is what makes the `curl | node` one-liner possible.

## Notes

- **When usage shows up:** `rate_limits` is provided only on **Claude Pro/Max** plans, and only **after the first response** in a session. Before that, the line reads `額度資訊待首次請求後顯示` ("usage shown after first request") — this is expected.
- **Why a full Node path with forward slashes:** on Windows, Claude Code launches the status line command through a bash-like shell. Backslashes get swallowed and `node` may not be on that shell's `PATH` (e.g. with nvm). The installer sidesteps both by writing an absolute, forward-slashed, quoted command.

## Troubleshooting

**The status line is blank / nothing shows up** — even though the install said it succeeded.

The usual cause is **another `statusLine` entry overriding the one the installer wrote.** Claude Code merges settings from several files, and the most specific wins:

```
~/.claude/settings.json            ← user level (the installer writes here)
<project>/.claude/settings.json    ← project, shared        (overrides user)
<project>/.claude/settings.local.json ← project, local      (overrides everything)
```

So if any project folder you open has a `statusLine` in its `.claude/settings.json` or `.claude/settings.local.json`, that one shadows the user-level command — the installer's entry is correct but never gets used.

This bites hardest **across operating systems.** A command generated under WSL/Linux looks like:

```json
"statusLine": {
  "type": "command",
  "command": "/home/<user>/.nvm/versions/node/v24.14.0/bin/node /home/<user>/.claude/statusline-limits.mjs"
}
```

That absolute Linux path does not exist on native Windows, so the command fails silently and the status line stays blank — restarting the shell never helps, because the broken entry is still there.

**Fix:** open the project's `.claude/settings.json` and `.claude/settings.local.json` and remove the `statusLine` block (so the user-level one applies again), **or** re-run the installer in the environment you actually use so the path matches. To confirm which command is live, check the `statusLine` value in each settings file from the most specific down.

**The status line shows up, but some segments are missing / the language is wrong** — e.g. no account, or English where you configured Traditional Chinese. Not blank, just half-right.

Same override as above, except this time the shadowing `statusLine` points at the *same script with stale arguments*. Say you later add arguments to the user-level command (e.g. `… statusline-limits.mjs zh all` to show Traditional Chinese + account), but some project's `.claude/settings.local.json` still holds the old argument-less command — that more specific entry wins, so the segments fall back to the default `model,effort,5h,week` (no account) and the language falls back to English. The command still runs, so nothing is blank; it's just missing pieces.

**Fix:** same as above — delete the leftover `statusLine` from the project's `.claude/settings.*.json` (to fall back to the user-level one), or bring its arguments back in sync with the user-level command.

## Uninstall

Remove the `statusLine` key from `~/.claude/settings.json` (and optionally delete `~/.claude/statusline-limits.mjs`).

## Development

The status line script, the dashboard and the token ledger are embedded in `install.mjs` as the `SCRIPT_B64`, `DASHBOARD_B64` and `LEDGER_B64` constants. After editing any of the three source files, re-embed all of them:

```bash
node -e "
const fs = require('fs');
let s = fs.readFileSync('install.mjs', 'utf8');
for (const [c, f] of [['SCRIPT_B64', 'statusline-limits.mjs'], ['DASHBOARD_B64', 'dashboard.mjs'], ['LEDGER_B64', 'token-ledger.mjs']])
  s = s.replace(new RegExp('const ' + c + ' =\\r?\\n  \"[A-Za-z0-9+/=]+\";'),
    'const ' + c + ' =\n  \"' + fs.readFileSync(f).toString('base64') + '\";');
fs.writeFileSync('install.mjs', s);
"
```

Forgetting that step is invisible — the repo looks fine, the tests pass, and
`curl | node` installs the previous version of the script. `node tests/check-embed.mjs`
decodes all three blobs and compares them with the sources; CI runs it on every push and
pull request together with `bash tests/test-statusline.sh`.

## Similar projects

- [hell0github/claude-statusline](https://github.com/hell0github/claude-statusline) — lightweight, tracks context/cost/reset (Bash; requires WSL or Git Bash on Windows)
- [Customize your status line — Claude Code Docs](https://code.claude.com/docs/en/statusline)

## License

[MIT](LICENSE)
