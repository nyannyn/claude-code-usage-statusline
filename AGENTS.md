# Instructions for AI agents

If you are an AI coding agent (Claude Code, Cursor, etc.) helping a user set up
this status line, follow this flow so the user gets exactly the segments they
want and can **see a preview before installing**.

## 1. Offer the menu

Ask the user which segments to enable (multi-select). The order they pick is the
order shown, left to right:

| segment   | shows                                                        |
| --------- | ----------------------------------------------------------- |
| `model`   | model display name (e.g. `Opus 4.8`)                        |
| `effort`  | reasoning effort level — attaches to the model as `·high`. Higher effort burns quota faster, so it's worth watching |
| `5h`      | 5-hour quota remaining + reset countdown                    |
| `week`    | weekly quota remaining + reset countdown                    |
| `account` | account name (the part before `@` in the Claude login email) |
| `email`   | full account email                                          |
| `ctx`     | how full the context window is, in percent                  |
| `tokens`  | tokens this session has burned — output, and new input (input + cache creation; cache reads excluded). Subagent turns included |
| `cost`    | this session's cost in USD, as Claude Code reports it       |

Default if the user has no preference: `model,effort,5h,week`.
`all` is shorthand for `model,effort,5h,week,account,ctx,tokens,cost`.

Notes to relay:

- `effort` is omitted automatically for models that don't support the effort
  parameter (e.g. Haiku).
- `account` / `email` are read from `~/.claude.json` (the user's existing Claude
  login) — no extra setup, nothing is sent anywhere.
- Don't combine `account` and `email`; pick one.
- `ctx` and `cost` are free — Claude Code already puts both in the status line JSON.
- Language is the `zh` argument (English without it). `en` — as an argument or as
  `CLAUDE_SL_LANG=en` — overrides a `zh` already in the user's settings, so tell
  them `CLAUDE_SL_LANG=en claude` when they want one window in English.
- The line is colored: labels dimmed, numbers bright, and the quota / `ctx`
  percentages green→yellow→red as the room left shrinks. `NO_COLOR=1` opts out.
  Relay that quota percentages are what's **left** while `ctx` is what's **used**
  (the labels say so: `5h 剩 87%` vs `context 用 12%`).
- With `ctx` picked, the line splits in two when it's wider than the terminal:
  `ctx` and everything after it drop to a second row, and re-join when the window
  is widened (Claude Code refreshes `COLUMNS` on every render).
- `tokens` is the only segment that reads a file: Claude Code sends no running
  total, so it sums the session transcript and remembers how far it got in
  `<usage dir>/sessions/<session id>.json` (same dir as the dashboard snapshots,
  `CLAUDE_SL_USAGE_DIR` moves both). Later renders only read the new bytes.
- Warn the user before they compare `tokens` with another tool: it counts
  **output + new input**, leaves out cache reads (re-sending a cached prompt each
  turn isn't new work), and includes subagent turns. Tools that count cache reads
  will show a much bigger number for the same session.
- **Multi-window caveat:** `~/.claude.json` stores only the last login, so if the
  user keeps several windows on different accounts they'll all show the same one.
  Tell them to set `CLAUDE_SL_ACCOUNT` before launching that window (the script
  prefers it over the file), or to use a separate `CLAUDE_CONFIG_DIR` per account.

## 2. Render a preview (do this before installing)

The script has a `demo` flag that renders a sample line from fake data **without
needing real Claude Code input**, so you can show the user exactly what they'll
get. Run it once per candidate segment set:

```bash
node statusline-limits.mjs zh <segments> demo      # Traditional Chinese
node statusline-limits.mjs <segments> demo         # English
```

Examples (these are the actual outputs):

```
$ node statusline-limits.mjs zh model,effort,5h,week demo
Opus 4.8·high | 5h 剩 87% (3h12m) | 週 剩 62% (4d6h)

$ node statusline-limits.mjs zh all demo
Opus 4.8·high | 5h 剩 87% (3h12m) | 週 剩 62% (4d6h) | <account-name>

$ node statusline-limits.mjs model,effort,5h,week,email demo
Opus 4.8·high | 5h 87% left (3h12m) | week 62% left (4d6h) | you@example.com
```

For `account` / `email`, `demo` shows the user's real account if `~/.claude.json`
exists, otherwise a placeholder. Show the rendered line and confirm the choice.

## 3. Install with the chosen segments

Bake the confirmed selection into the install command:

```bash
# macOS / Linux / WSL
curl -fsSL https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.mjs | node - zh <segments>
```

```powershell
# Windows
$env:CLAUDE_SL_LANG="zh"; $env:CLAUDE_SL_SEGMENTS="<segments>"; irm https://raw.githubusercontent.com/nyannyn/claude-code-usage-statusline/main/install.ps1 | iex
```

The installer writes the `statusLine` command into `~/.claude/settings.json`.
Tell the user to **fully restart Claude Code** afterwards.

## 4. Multi-account dashboard (optional)

If the user runs several Claude accounts (separate `CLAUDE_CONFIG_DIR`s), offer
the dashboard — a zero-dependency local web page showing every account's
5-hour/weekly quota side by side. The installer already placed it at
`~/.claude/dashboard.mjs` and, on Windows, created a desktop shortcut
("Claude Usage Dashboard"). Preview it with fake data first, like the status
line's demo flag:

```bash
node ~/.claude/dashboard.mjs zh demo     # preview, reads nothing
node ~/.claude/dashboard.mjs zh          # snapshot mode: reads ~/.claude-usage/, no API calls
node ~/.claude/dashboard.mjs zh --live   # also polls Anthropic's OAuth usage endpoint per profile
node ~/.claude/dashboard.mjs zh --live --daemon   # detached; survives closing the terminal
node ~/.claude/dashboard.mjs --stop      # stop the daemon on that port (default 3777)
```

Without `--daemon` the dashboard dies with its terminal (`--daemon --takeover`
replaces a running instance). A daemon still ends on reboot / logout /
`wsl --shutdown`; there is no auto-start.

Snapshot mode needs the status line to have rendered at least once per account
(that's what writes `~/.claude-usage/<profile>.json`). `--live` reads each
profile's `.credentials.json` token locally; warn the user that the endpoint is
undocumented and heavily rate-limited (results are cached 60s). See
"Multi-account dashboard" in the README for env vars.

**Organizing multiple accounts.** Help the user decide each account's role:

- **Flex slot** — the default `~/.claude` (no `CLAUDE_CONFIG_DIR`). Disposable;
  `/login` swaps whoever's in it. Best for throwaway / short-lived accounts.
- **Fixed account** — its own dedicated `CLAUDE_CONFIG_DIR` (e.g. `~/.claude-work`),
  logged in once. Stable identity, so the dashboard can track its quota over time.

Rule of thumb: any account worth watching in the dashboard gets a fixed config
dir; temporary ones stay in the flex slot.

**Adding / removing accounts (the dashboard discovers them from files):**

- Add: `CLAUDE_CONFIG_DIR=~/.claude-<name> claude` → `/login`; the card appears
  once the status line renders in that window.
- Remove: delete the config dir **and** its snapshot `~/.claude-usage/<profile>.json`
  (basename of the config dir), or it lingers as a permanently stale grey card.
  To hide without deleting, set `CLAUDE_SL_IGNORE` (profile key, `;`-separated) or
  `CLAUDE_SL_MAX_AGE_DAYS` (drop snapshot-only cards older than N days).

## 4b. Token ledger (optional)

The installer also drops `~/.claude/token-ledger.mjs`. It totals tokens and an
*estimated* cost (API list prices, not what a subscription is billed) from the
local transcripts. It is optional — only bring it up if the user asks where their
tokens go. Preview with fake data first (reads and writes nothing):

```bash
node ~/.claude/token-ledger.mjs demo
```

If they want it, run `node ~/.claude/token-ledger.mjs scan` once, then **set up a
schedule** (hourly): Claude Code deletes transcripts after ~30 days and the ledger
only remembers what it has scanned. cron needs an absolute node path
(`command -v node`); on Windows use Task Scheduler. `report [--days N|all] [--json]`
prints the result; with the file next to `dashboard.mjs`, the dashboard gains a
`/tokens` page. Env vars and caveats are in the README section "Token ledger".

## 5. If the status line stays blank afterwards

A `statusLine` entry in a project's `.claude/settings.json` or
`.claude/settings.local.json` overrides the user-level one (project beats user;
`.local` beats everything). A command generated under a different OS (e.g. a WSL
`/home/.../node` path on native Windows) fails silently. Check those files first —
see the Troubleshooting section in the README.
