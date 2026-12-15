#!/usr/bin/env node
// token-ledger — a per-file token ledger over Claude Code transcripts.
//
//   node token-ledger.mjs scan                      update the ledger (incremental)
//   node token-ledger.mjs report [--days N|all] [--json]
//   node token-ledger.mjs export [--days N|all]     CSV of every ledger bucket (default: all)
//   node token-ledger.mjs demo [--json]             built-in fake data, touches no file
//
// Zero dependencies, single file, usable without the dashboard. Importing this
// module has no side effects; the CLI only runs when it is the entry script.
//
// Environment:
//   CLAUDE_LEDGER_ROOTS    config dirs to scan (path.delimiter separated); default
//                          every $HOME/.claude* that has a projects/ directory
//   CLAUDE_SL_USAGE_DIR    usage dir holding ledger/files.jsonl (default ~/.claude-usage)
//   CLAUDE_LEDGER_TZ       time zone used to bucket days (default Asia/Taipei)
//   CLAUDE_LEDGER_PRICES   JSON file replacing PRICES wholesale
//
// Ledger: one JSON line per transcript file, keyed by absolute path. A file that
// later disappears keeps its row, so history survives Claude Code's cleanup.

import {
  readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, statSync,
  realpathSync, existsSync, createReadStream,
} from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join, basename, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

// USD per million tokens, Claude API first-party list prices
// (platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-15).
// Longest model-id prefix wins. Fast mode, US-only inference (1.1x) and the
// Haiku 5.5 over-100K-prompt tier are not modeled: estimates use the standard rate.
const PRICES = {
  "claude-fable-5-2":  { input: 8,    output: 40,  cacheRead: 0.20, cache5m: 10,    cache1h: 16 },
  "claude-fable-5-1":  { input: 10,   output: 50,  cacheRead: 0.25, cache5m: 12.5,  cache1h: 20 },
  "claude-fable-5":    { input: 10,   output: 50,  cacheRead: 1,    cache5m: 12.5,  cache1h: 20 },
  "claude-opus-5-5":   { input: 4,    output: 20,  cacheRead: 0.20, cache5m: 5,     cache1h: 8 },
  "claude-opus-5":     { input: 5,    output: 25,  cacheRead: 0.50, cache5m: 6.25,  cache1h: 10 },
  "claude-opus-4-8":   { input: 5,    output: 25,  cacheRead: 0.50, cache5m: 6.25,  cache1h: 10 },
  "claude-opus-4-7":   { input: 5,    output: 25,  cacheRead: 0.50, cache5m: 6.25,  cache1h: 10 },
  "claude-opus-4-6":   { input: 5,    output: 25,  cacheRead: 0.50, cache5m: 6.25,  cache1h: 10 },
  "claude-opus-4-5":   { input: 5,    output: 25,  cacheRead: 0.50, cache5m: 6.25,  cache1h: 10 },
  "claude-sonnet-5-5": { input: 2,    output: 10,  cacheRead: 0.10, cache5m: 2.5,   cache1h: 4 },
  "claude-sonnet-5":   { input: 2,    output: 10,  cacheRead: 0.20, cache5m: 2.5,   cache1h: 4 },
  "claude-sonnet-4-6": { input: 3,    output: 15,  cacheRead: 0.30, cache5m: 3.75,  cache1h: 6 },
  "claude-sonnet-4-5": { input: 3,    output: 15,  cacheRead: 0.30, cache5m: 3.75,  cache1h: 6 },
  "claude-haiku-5-5":  { input: 0.10, output: 0.5, cacheRead: 0.01, cache5m: 0.125, cache1h: 0.2 },
  "claude-haiku-4-5":  { input: 1,    output: 5,   cacheRead: 0.10, cache5m: 1.25,  cache1h: 2 },
};

const DEFAULT_TZ = "Asia/Taipei";
const KEYS = ["input", "output", "cacheRead", "cache5m", "cache1h"];

const home = () => process.env.HOME || process.env.USERPROFILE || homedir();
const usageDir = () => process.env.CLAUDE_SL_USAGE_DIR || join(home(), ".claude-usage");
const ledgerFile = (dir) => join(dir, "ledger", "files.jsonl");

// ---------------------------------------------------------------- dates

const fmtCache = new Map();
// YYYY-MM-DD of an instant in the given IANA zone; independent of process TZ.
export function dayOf(ts, tz = DEFAULT_TZ) {
  const t = typeof ts === "number" ? ts : Date.parse(ts);
  if (!Number.isFinite(t)) return null;
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    fmtCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
}

// ---------------------------------------------------------------- scan

function listRoots() {
  const env = process.env.CLAUDE_LEDGER_ROOTS;
  let cands;
  if (env !== undefined && env !== "") cands = env.split(delimiter).filter(Boolean);
  else {
    const h = home();
    let names = [];
    try { names = readdirSync(h); } catch { /* no home */ }
    cands = names
      .filter((n) => n.startsWith(".claude") && n !== ".claude-usage" && n !== ".claude-keepwarm")
      .map((n) => join(h, n));
  }
  const seen = new Set();
  const out = [];
  for (const c of cands) {
    let real;
    try {
      real = realpathSync(c);
      if (!statSync(join(real, "projects")).isDirectory()) continue;
    } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(real);
  }
  return out;
}

// Bump when the parser changes what it counts: rows from an older parser are
// re-read if their file still exists (deleted files keep their old numbers).
const PARSER = 3;

const safeDir = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };

// Every transcript file under a config dir. Only *.jsonl: the agent-*.meta.json
// sidecars next to subagent transcripts never match.
function listFiles(root) {
  const profile = basename(root);
  const files = [];
  for (const pd of safeDir(join(root, "projects"))) {
    if (!pd.isDirectory()) continue;
    const pdir = join(root, "projects", pd.name);
    for (const e of safeDir(pdir)) {
      if (e.isFile() && e.name.endsWith(".jsonl")) {
        files.push({ path: join(pdir, e.name), profile, project: pd.name, sessionId: e.name.slice(0, -6), sub: false });
      } else if (e.isDirectory()) {
        // workflow runs nest their agents deeper: subagents/workflows/<run>/agent-*.jsonl
        const walk = (d) => {
          for (const s of safeDir(d)) {
            if (s.isDirectory()) walk(join(d, s.name));
            else if (s.isFile() && s.name.startsWith("agent-") && s.name.endsWith(".jsonl")) {
              files.push({ path: join(d, s.name), profile, project: pd.name, sessionId: e.name, sub: true });
            }
          }
        };
        walk(join(pdir, e.name, "subagents"));
      }
    }
  }
  return files;
}

const isRealUserTurn = (j) => {
  if (j.type !== "user" || j.isMeta === true) return false;
  const c = j.message?.content;
  if (typeof c === "string") return true;
  if (Array.isArray(c)) return !c.some((x) => x?.type === "tool_result");
  return false;
};

async function readTranscript(meta, st, tz) {
  const row = {
    v: PARSER, path: meta.path, mtimeMs: st.mtimeMs, size: st.size, profile: meta.profile, project: meta.project,
    sessionId: meta.sessionId, sub: meta.sub, title: "", firstTs: "", lastTs: "", turns: 0, ctxPeak: 0,
    compactions: 0, keepwarm: meta.project.includes("-claude-keepwarm"), buckets: {},
  };
  const seen = new Set(); // message.id, whole file: each message is written twice
  let custom = "", ai = "";
  const rl = createInterface({ input: createReadStream(meta.path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let j;
    try { j = JSON.parse(line); } catch { continue; } // half-written tail line
    if (j.timestamp) {
      if (!row.firstTs || j.timestamp < row.firstTs) row.firstTs = j.timestamp;
      if (j.timestamp > row.lastTs) row.lastTs = j.timestamp;
    }
    if (j.type === "custom-title") custom = j.customTitle || j.title || custom;
    else if (j.type === "ai-title") ai = j.aiTitle || j.title || ai;
    else if (j.type === "system" && j.subtype === "compact_boundary") row.compactions++;
    else if (isRealUserTurn(j)) row.turns++;
    else if (j.type === "assistant" && j.message?.usage) {
      const id = j.message.id;
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      const u = j.message.usage;
      const day = dayOf(j.timestamp, tz) || dayOf(st.mtimeMs, tz);
      // A request that called the advisor tool reports only the executor's tokens
      // at the top level; the advisor's own (billed at its own model) live only in
      // usage.iterations, and the top-level 5m/1h split covers just the first
      // iteration. So when iterations exist, they are the source of truth.
      const parts = Array.isArray(u.iterations) && u.iterations.length ? u.iterations : [u];
      for (const p of parts) {
        const cc = p.cache_creation_input_tokens || 0;
        const c1h = Math.min(cc, p.cache_creation?.ephemeral_1h_input_tokens || 0);
        const k = `${day}|${p.model || j.message.model || "unknown"}`;
        const b = (row.buckets[k] ||= [0, 0, 0, 0, 0]);
        // whatever the split doesn't name as 1h is priced as 5m (older records have no split)
        b[0] += p.input_tokens || 0; b[1] += p.output_tokens || 0; b[2] += p.cache_read_input_tokens || 0; b[3] += cc - c1h; b[4] += c1h;
      }
      // context size = one executor call's prompt; the top level sums several calls when an advisor ran
      if (!meta.sub) for (const p of parts) if (!p.type || p.type === "message") row.ctxPeak = Math.max(row.ctxPeak, (p.input_tokens || 0) + (p.cache_read_input_tokens || 0) + (p.cache_creation_input_tokens || 0));
    }
  }
  row.title = custom || ai;
  return row;
}

function readRows(file) {
  const rows = [];
  let text;
  try { text = readFileSync(file, "utf8"); } catch { return rows; }
  for (const l of text.split("\n")) {
    if (!l) continue;
    try { const r = JSON.parse(l); if (r?.path) rows.push(r); } catch { /* skip bad line */ }
  }
  return rows;
}

export async function scan({ log = console.log } = {}) {
  const tz = process.env.CLAUDE_LEDGER_TZ || DEFAULT_TZ;
  const dir = usageDir();
  const file = ledgerFile(dir);
  const map = new Map(readRows(file).map((r) => [r.path, r]));
  let scanned = 0, reread = 0;
  for (const root of listRoots()) {
    for (const meta of listFiles(root)) {
      scanned++;
      try {
        const st = statSync(meta.path);
        const old = map.get(meta.path);
        if (old && old.v === PARSER && old.mtimeMs === st.mtimeMs && old.size === st.size) continue;
        map.set(meta.path, await readTranscript(meta, st, tz));
        reread++;
      } catch (e) {
        console.error(`token-ledger: skip ${meta.path}: ${e.message}`); // old row, if any, stays
      }
    }
  }
  mkdirSync(join(dir, "ledger"), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, [...map.values()].map((r) => JSON.stringify(r)).join("\n") + (map.size ? "\n" : ""));
  renameSync(tmp, file); // readers (Windows especially) never see a half-written ledger
  log(`scanned ${scanned} files, re-read ${reread}, ledger ${map.size} rows`);
  return { scanned, reread, rows: map.size };
}

// ---------------------------------------------------------------- load + aggregate

export function loadLedger(usageDirs) {
  const dirs = Array.isArray(usageDirs) ? usageDirs : [usageDirs];
  const map = new Map();
  for (const d of dirs) {
    if (!d) continue;
    for (const r of readRows(ledgerFile(d))) {
      const o = map.get(r.path);
      if (!o || (r.lastTs || "") > (o.lastTs || "")) map.set(r.path, r);
    }
  }
  return [...map.values()];
}

function loadPrices() {
  const f = process.env.CLAUDE_LEDGER_PRICES;
  if (f) {
    try { return JSON.parse(readFileSync(f, "utf8")); } catch (e) {
      console.error(`token-ledger: cannot read prices ${f}: ${e.message}`);
    }
  }
  return PRICES;
}

function priceFor(prices, model) {
  let best = null;
  for (const p of Object.keys(prices)) if (model.startsWith(p) && (best === null || p.length > best.length)) best = p;
  return best === null ? null : prices[best];
}

function bucketCost(prices, model, b) {
  if (b.every((x) => x === 0)) return 0; // nothing to price (e.g. <synthetic>)
  const p = priceFor(prices, model);
  return p ? (b[0] * p.input + b[1] * p.output + b[2] * p.cacheRead + b[3] * p.cache5m + b[4] * p.cache1h) / 1e6 : null;
}

const emptyTok = () => ({ input: 0, output: 0, cacheRead: 0, cache5m: 0, cache1h: 0, total: 0, totalNoCacheRead: 0, cost: 0 });
const addCost = (a, b) => (a === null || b === null ? null : a + b);

function addBucket(t, b, cost) {
  for (let i = 0; i < 5; i++) t[KEYS[i]] += b[i];
  const sum = b[0] + b[1] + b[2] + b[3] + b[4];
  t.total += sum;
  t.totalNoCacheRead += sum - b[2];
  t.cost = addCost(t.cost, cost);
}

function addTok(t, o) {
  for (const k of [...KEYS, "total", "totalNoCacheRead"]) t[k] += o[k];
  t.cost = addCost(t.cost, o.cost);
}

export function aggregate(rows, { days = null, now = Date.now(), tz = DEFAULT_TZ } = {}) {
  const prices = loadPrices();
  const cutoff = days == null ? null : dayOf(now - (days - 1) * 86400000, tz);
  const unpriced = new Set();
  const sessions = new Map();
  const keepwarm = { sessions: 0, ...emptyTok() };
  const daily = new Map();
  const split = { main: emptyTok(), sub: emptyTok(), subByModel: {} };
  const byProject = new Map(), byProfile = new Map();
  const bump = (m, key, tok) => { let t = m.get(key); if (!t) m.set(key, (t = emptyTok())); addTok(t, tok); };

  for (const r of rows) {
    const skey = `${r.profile}\u0000${r.sessionId}`;
    let s = sessions.get(skey);
    if (!s) {
      s = {
        title: "", project: r.project, profile: r.profile, sessionId: r.sessionId, turns: 0, ctxPeak: 0,
        compactions: 0, firstTs: "", lastTs: "", keepwarm: !!r.keepwarm, main: emptyTok(), sub: emptyTok(), _hit: false,
      };
      sessions.set(skey, s);
    }
    if (r.sub) { if (!s.title && r.title) s.title = r.title; } // main's title (below) wins
    else {
      if (r.title) s.title = r.title;
      s.turns += r.turns || 0;
      s.ctxPeak = Math.max(s.ctxPeak, r.ctxPeak || 0);
      s.compactions += r.compactions || 0;
      s.project = r.project;
    }
    if (r.firstTs && (!s.firstTs || r.firstTs < s.firstTs)) s.firstTs = r.firstTs;
    if (r.lastTs && r.lastTs > s.lastTs) s.lastTs = r.lastTs;

    for (const [k, b] of Object.entries(r.buckets || {})) {
      const bar = k.indexOf("|");
      const date = k.slice(0, bar), model = k.slice(bar + 1);
      if (cutoff !== null && date < cutoff) continue;
      s._hit = true;
      const cost = bucketCost(prices, model, b);
      if (cost === null) unpriced.add(model);
      addBucket(r.sub ? s.sub : s.main, b, cost);
      if (s.keepwarm) continue;
      const one = emptyTok();
      addBucket(one, b, cost);
      const side = r.sub ? "sub" : "main";
      addTok(split[side], one);
      if (r.sub) {
        const m = (split.subByModel[model] ||= emptyTok());
        addTok(m, one);
      }
      let d = daily.get(date);
      if (!d) daily.set(date, (d = { date, main: emptyTok(), sub: emptyTok() }));
      addTok(d[side], one);
      bump(byProject, r.project, one);
      bump(byProfile, r.profile, one);
    }
  }

  const list = [];
  for (const s of sessions.values()) {
    if (!s._hit) continue;
    delete s._hit;
    s.total = s.main.total + s.sub.total;
    s.totalNoCacheRead = s.main.totalNoCacheRead + s.sub.totalNoCacheRead;
    s.cost = addCost(s.main.cost, s.sub.cost);
    if (s.keepwarm) {
      keepwarm.sessions++;
      addTok(keepwarm, { ...emptyTok(), ...Object.fromEntries(KEYS.map((k) => [k, s.main[k] + s.sub[k]])), total: s.total, totalNoCacheRead: s.totalNoCacheRead, cost: s.cost });
    } else list.push(s);
  }
  list.sort((a, b) => b.total - a.total);
  const grand = list.reduce((n, s) => n + s.total, 0);
  for (const s of list) s.share = grand ? s.total / grand : 0;
  const rank = (m, name) => [...m].map(([k, t]) => ({ [name]: k, ...t })).sort((a, b) => b.total - a.total);
  return {
    days, tz, generatedAt: new Date(now).toISOString(), totalTokens: grand,
    sessions: list, keepwarm,
    daily: [...daily.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    split, byProject: rank(byProject, "project"), byProfile: rank(byProfile, "profile"),
    unpriced: [...unpriced].sort(),
  };
}

// ---------------------------------------------------------------- export

// Everything the ledger holds, one CSV line per transcript file x day x model
// (the finest grain kept), keep-warm included and flagged. UTF-8 with BOM so
// Excel opens CJK titles correctly.
export function exportCsv(rows, { days = null, now = Date.now(), tz = DEFAULT_TZ } = {}) {
  const prices = loadPrices();
  const cutoff = days == null ? null : dayOf(now - (days - 1) * 86400000, tz);
  const titles = new Map(); // a session's title comes from its main file
  for (const r of rows) if (!r.sub && r.title) titles.set(`${r.profile}\u0000${r.sessionId}`, r.title);
  const q = (v) => {
    let x = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(x)) x = "'" + x; // keep Excel from running a title as a formula
    return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
  };
  const out = [[
    "date", "profile", "project", "sessionId", "sessionTitle", "kind", "agentFile", "keepwarm", "model",
    ...KEYS, "total", "totalNoCacheRead", "costUSD", "fileTitle", "fileTurns", "fileCtxPeak", "fileCompactions",
    "fileFirstTs", "fileLastTs", "path",
  ]];
  for (const r of rows) {
    for (const [k, b] of Object.entries(r.buckets || {})) {
      const bar = k.indexOf("|");
      const date = k.slice(0, bar), model = k.slice(bar + 1);
      if (cutoff !== null && date < cutoff) continue;
      const sum = b[0] + b[1] + b[2] + b[3] + b[4];
      const cost = bucketCost(prices, model, b);
      out.push([
        date, r.profile, r.project, r.sessionId, titles.get(`${r.profile}\u0000${r.sessionId}`) || "", r.sub ? "sub" : "main",
        r.sub ? basename(r.path) : "", r.keepwarm ? 1 : 0, model, ...b, sum, sum - b[2], cost === null ? "" : cost.toFixed(6),
        r.title || "", r.turns || 0, r.ctxPeak || 0, r.compactions || 0, r.firstTs || "", r.lastTs || "", r.path,
      ]);
    }
  }
  const [hdr, ...body] = out;
  body.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return "﻿" + [hdr, ...body].map((l) => l.map(q).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- report

// Same idea as statusline-limits.mjs cells(): CJK glyphs take two terminal cells.
function cells(s) {
  const wide = s.match(/[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/g);
  return s.length + (wide ? wide.length : 0);
}
function clip(s, w) {
  s = String(s || "").replace(/\s+/g, " ");
  if (cells(s) <= w) return s;
  let out = "";
  for (const ch of s) { if (cells(out + ch) > w - 1) break; out += ch; }
  return out + "…";
}
const padR = (s, w) => s + " ".repeat(Math.max(0, w - cells(s)));
const padL = (s, w) => " ".repeat(Math.max(0, w - cells(s))) + s;

function fmtNum(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "G";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return Math.round(n / 1e3) + "k";
  return String(n);
}
const fmtCost = (c) => (c === null || c === undefined ? "—" : "$" + c.toFixed(2));
const fmtPct = (x) => (x * 100).toFixed(1) + "%";

function table(head, rows, aligns) {
  const w = head.map((h, i) => Math.max(cells(h), ...rows.map((r) => cells(r[i]))));
  const fmt = (r) => r.map((c, i) => (aligns[i] === "l" ? padR(c, w[i]) : padL(c, w[i]))).join("  ").trimEnd();
  return [fmt(head), ...rows.map(fmt)].join("\n");
}

export function renderReport(agg) {
  const out = [];
  const range = agg.days == null ? "全部" : `近 ${agg.days} 天`;
  out.push(`Token 帳本（${range}，時區 ${agg.tz}）  總 token ${fmtNum(agg.totalTokens)}`);
  out.push("總 token＝input+output+cacheRead+cache5m+cache1h；「不含讀快取」欄為扣掉 cacheRead 的對照");
  out.push("");
  out.push("【主題排行 前 20】");
  const top = agg.sessions.slice(0, 20).map((s) => [
    clip(s.title || "(無主題)", 40), clip(s.project, 28), String(s.turns), fmtNum(s.main.total), fmtNum(s.sub.total),
    fmtNum(s.totalNoCacheRead), fmtCost(s.cost), fmtPct(s.share),
  ]);
  out.push(table(["主題", "專案", "輪數", "main", "sub", "不含讀快取", "金額", "佔比"], top, ["l", "l", "r", "r", "r", "r", "r", "r"]));
  const k = agg.keepwarm;
  out.push(`保溫排程：${k.sessions} 個 session  ${fmtNum(k.total)} token（不含讀快取 ${fmtNum(k.totalNoCacheRead)}）  ${fmtCost(k.cost)}`);
  out.push("");
  out.push("【每日】");
  out.push(table(["日期", "main", "sub", "不含讀快取"],
    agg.daily.map((d) => [d.date, fmtNum(d.main.total), fmtNum(d.sub.total), fmtNum(d.main.totalNoCacheRead + d.sub.totalNoCacheRead)]),
    ["l", "r", "r", "r"]));
  out.push("");
  out.push("【main / sub】");
  const sp = [["main", agg.split.main], ["sub", agg.split.sub], ...Object.entries(agg.split.subByModel).map(([m, t]) => [`  sub · ${m}`, t])];
  out.push(table(["類別", "token", "不含讀快取", "金額"], sp.map(([n, t]) => [n, fmtNum(t.total), fmtNum(t.totalNoCacheRead), fmtCost(t.cost)]), ["l", "r", "r", "r"]));
  out.push("");
  out.push("【專案】");
  out.push(table(["專案", "token", "不含讀快取", "金額"], agg.byProject.slice(0, 10).map((t) => [clip(t.project, 40), fmtNum(t.total), fmtNum(t.totalNoCacheRead), fmtCost(t.cost)]), ["l", "r", "r", "r"]));
  out.push("");
  out.push("【Profile】");
  out.push(table(["profile", "token", "不含讀快取", "金額"], agg.byProfile.map((t) => [t.profile, fmtNum(t.total), fmtNum(t.totalNoCacheRead), fmtCost(t.cost)]), ["l", "r", "r", "r"]));
  if (agg.unpriced.length) {
    out.push("");
    out.push(`註：部分模型無價格（${agg.unpriced.join(", ")}），含它們的金額顯示「—」`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- page

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const L = {
  zh: {
    title: "Token 帳本", empty: "尚無資料。先跑 node token-ledger.mjs scan", top: "主題排行", daily: "每日用量", split: "main / sub 佔比",
    proj: "專案", prof: "Profile", topic: "主題", turns: "輪數", share: "佔比", cost: "金額", noCr: "不含讀快取",
    kw: "保溫排程", sess: "個 session", csv: "匯出 CSV（此區間全部明細）", unpriced: "部分模型無價格", none: "(無主題)",
  },
  en: {
    title: "Token ledger", empty: "No data yet. Run node token-ledger.mjs scan first", top: "Top sessions", daily: "Daily usage", split: "main / sub split",
    proj: "Projects", prof: "Profiles", topic: "Title", turns: "Turns", share: "Share", cost: "Cost", noCr: "excl. cache read",
    kw: "Keep-warm schedules", sess: "sessions", csv: "Export CSV (all detail in this range)", unpriced: "some models have no price", none: "(untitled)",
  },
};

export function renderPage(agg, { lang = "zh" } = {}) {
  const t = L[lang] || L.zh;
  const head = `<!doctype html><html lang="${lang === "en" ? "en" : "zh-Hant"}"><head><meta charset="utf-8"><title>${esc(t.title)}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#222}table{border-collapse:collapse;margin:8px 0 24px}td,th{padding:3px 10px;border-bottom:1px solid #ddd;text-align:left}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}.bars{display:flex;align-items:flex-end;gap:3px;height:160px;margin:8px 0 24px}.bar small{font-size:10px;color:#888;text-align:center;white-space:nowrap}
.bar{flex:1;display:flex;flex-direction:column-reverse;min-width:6px}.m{background:#4c78a8}.s{background:#f58518}.lg i{display:inline-block;width:10px;height:10px;margin:0 4px 0 12px}</style></head><body><p><a href="/">${lang === "en" ? "← Dashboard" : "← 儀表板"}</a></p><h1>${esc(t.title)}</h1><p>${[7, 14, 30, 90, "all"].map((d) => { const lb = d === "all" ? (lang === "en" ? "All" : "全部") : d; return (agg && (agg.days ?? "all") === d) ? `<b>${lb}</b>` : `<a href="/tokens?days=${d}">${lb}</a>`; }).join(" · ")} · <a href="/tokens.csv?days=${agg?.days ?? "all"}" download>${esc(t.csv)}</a></p>`;
  if (!agg || !agg.sessions.length && !agg.daily.length && !agg.keepwarm?.sessions) {
    return `${head}<p>${esc(t.empty)}</p></body></html>`;
  }
  const n = (v) => `<td class="n">${esc(fmtNum(v))}</td>`;
  const c = (v) => `<td class="n">${esc(fmtCost(v))}</td>`;
  let h = head;
  h += `<h2>${esc(t.top)}</h2><table><tr><th>${esc(t.topic)}</th><th>${esc(t.proj)}</th><th class="n">${esc(t.turns)}</th><th class="n">main</th><th class="n">sub</th><th class="n">${esc(t.noCr)}</th><th class="n">${esc(t.cost)}</th><th class="n">${esc(t.share)}</th></tr>`;
  for (const s of agg.sessions.slice(0, 20)) {
    h += `<tr><td>${esc(s.title || t.none)}</td><td>${esc(s.project)}</td><td class="n">${s.turns}</td>${n(s.main.total)}${n(s.sub.total)}${n(s.totalNoCacheRead)}${c(s.cost)}<td class="n">${esc(fmtPct(s.share))}</td></tr>`;
  }
  const k = agg.keepwarm;
  h += `<tr><td><b>${esc(t.kw)}</b></td><td>${k.sessions} ${esc(t.sess)}</td><td></td>${n(k.total)}<td></td>${n(k.totalNoCacheRead)}${c(k.cost)}<td></td></tr></table>`;
  const max = Math.max(1, ...agg.daily.map((d) => d.main.total + d.sub.total));
  h += `<h2>${esc(t.daily)}</h2><div class="lg"><i class="m"></i>main<i class="s"></i>sub</div><div class="bars">`;
  for (const d of agg.daily) {
    h += `<div class="bar" title="${esc(d.date)} main ${esc(fmtNum(d.main.total))} / sub ${esc(fmtNum(d.sub.total))}"><small>${esc(d.date.slice(5))}</small><div class="m" style="height:${(d.main.total / max) * 140}px"></div><div class="s" style="height:${(d.sub.total / max) * 140}px"></div></div>`;
  }
  h += `</div><h2>${esc(t.split)}</h2><table><tr><th></th><th class="n">token</th><th class="n">${esc(t.noCr)}</th><th class="n">${esc(t.cost)}</th></tr>`;
  const sp = [["main", agg.split.main], ["sub", agg.split.sub], ...Object.entries(agg.split.subByModel).map(([m, x]) => [`sub · ${m}`, x])];
  for (const [name, x] of sp) h += `<tr><td>${esc(name)}</td>${n(x.total)}${n(x.totalNoCacheRead)}${c(x.cost)}</tr>`;
  h += `</table>`;
  for (const [label, list, key] of [[t.proj, agg.byProject, "project"], [t.prof, agg.byProfile, "profile"]]) {
    h += `<h2>${esc(label)}</h2><table><tr><th></th><th class="n">token</th><th class="n">${esc(t.noCr)}</th><th class="n">${esc(t.cost)}</th></tr>`;
    for (const x of list) h += `<tr><td>${esc(x[key])}</td>${n(x.total)}${n(x.totalNoCacheRead)}${c(x.cost)}</tr>`;
    h += `</table>`;
  }
  if (agg.unpriced?.length) h += `<p>${esc(t.unpriced)}: ${esc(agg.unpriced.join(", "))}</p>`;
  return h + `</body></html>`;
}

// ---------------------------------------------------------------- demo

function demoRows(now, tz) {
  const rows = [];
  const mk = (profile, project, sid, sub, title, turns, spec, kw = false) => {
    const buckets = {};
    for (const [ago, model, b] of spec) {
      const k = `${dayOf(now - ago * 86400000, tz)}|${model}`;
      buckets[k] = (buckets[k] || [0, 0, 0, 0, 0]).map((x, i) => x + b[i]);
    }
    const iso = (a) => new Date(now - a * 86400000).toISOString();
    rows.push({
      path: `/demo/${profile}/${project}/${sid}${sub ? "/subagents/agent-1" : ""}.jsonl`, mtimeMs: 0, size: 0, profile, project,
      sessionId: sid, sub, title: sub ? "" : title, firstTs: iso(Math.max(...spec.map((s) => s[0]))), lastTs: iso(Math.min(...spec.map((s) => s[0]))),
      turns: sub ? 0 : turns, ctxPeak: 150000, compactions: 1, keepwarm: kw, buckets,
    });
  };
  mk(".claude-a", "-home-x-web-app", "s1", false, "重構登入流程 Refactor login flow", 42, [[0, "claude-opus-5-5", [900, 52000, 8200000, 310000, 0]], [3, "claude-opus-5-5", [400, 30000, 4100000, 150000, 90000]]]);
  mk(".claude-a", "-home-x-web-app", "s1", true, "", 0, [[0, "claude-sonnet-5-5", [300, 21000, 1500000, 90000, 0]]]);
  mk(".claude-a", "-home-x-docs", "s2", false, "Write the README 撰寫說明文件", 15, [[1, "claude-opus-5-5", [200, 9000, 1200000, 60000, 0]]]);
  mk(".claude-b", "-home-x-data", "s3", false, "資料管線除錯", 28, [[2, "claude-opus-5-5", [500, 40000, 5000000, 200000, 0]], [2, "<synthetic>", [0, 0, 0, 0, 0]]]);
  mk(".claude-b", "-home-x-data", "s3", true, "", 0, [[2, "claude-sonnet-5-5", [100, 8000, 700000, 40000, 0]]]);
  mk(".claude-b", "-home-x--claude-keepwarm", "kw1", false, "", 60, [[0, "claude-sonnet-5-5", [10, 20, 400000, 5000, 0]], [1, "claude-sonnet-5-5", [10, 20, 400000, 5000, 0]]], true);
  return rows;
}

// ---------------------------------------------------------------- CLI

const USAGE = `token-ledger — per-file token ledger for Claude Code transcripts

  node token-ledger.mjs scan                            update the ledger
  node token-ledger.mjs report [--days N|all] [--json]  default: 14 days
  node token-ledger.mjs export [--days N|all]           CSV of every ledger bucket; default: all
  node token-ledger.mjs demo [--json]                   fake data, touches no file
  node token-ledger.mjs help
`;

function parseDays(args, def = 14) {
  const i = args.indexOf("--days");
  if (i < 0) return def;
  const v = args[i + 1];
  if (v === "all") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) { console.error("token-ledger: --days needs a positive integer or 'all'"); process.exit(2); }
  return n;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const tz = process.env.CLAUDE_LEDGER_TZ || DEFAULT_TZ;
  if (cmd === "scan") { await scan(); return; }
  if (cmd === "report") {
    const file = ledgerFile(usageDir());
    if (!existsSync(file)) { console.log("尚無帳本，先跑 node token-ledger.mjs scan"); return; }
    const agg = aggregate(loadLedger(usageDir()), { days: parseDays(rest), now: Date.now(), tz });
    console.log(rest.includes("--json") ? JSON.stringify(agg, null, 2) : renderReport(agg));
    return;
  }
  if (cmd === "export") {
    process.stdout.write(exportCsv(loadLedger(usageDir()), { days: parseDays(rest, null), now: Date.now(), tz }));
    return;
  }
  if (cmd === "demo") {
    const now = Date.now();
    const agg = aggregate(demoRows(now, tz), { days: 14, now, tz });
    console.log(rest.includes("--json") ? JSON.stringify(agg, null, 2) : renderReport(agg));
    return;
  }
  process.stdout.write(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSafe(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.error(`token-ledger: ${e.message}`); process.exit(1); });
}

function realpathSafe(p) { try { return realpathSync(p); } catch { return p; } }
