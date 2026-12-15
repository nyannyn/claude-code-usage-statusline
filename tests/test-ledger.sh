#!/usr/bin/env bash
# Offline tests for token-ledger.mjs. Fake data only; HOME and every ledger env var
# point into a temp dir, so nothing under the real ~/.claude* is read or written.
# No jq (not installed here) — assertions read JSON with node.
set -u
export NO_COLOR=1

TL="$(cd "$(dirname "$0")/.." && pwd)/token-ledger.mjs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"; mkdir -p "$HOME"
unset CLAUDE_LEDGER_TZ CLAUDE_LEDGER_PRICES CLAUDE_LEDGER_ROOTS CLAUDE_SL_USAGE_DIR
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "  PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL  $1"; }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (want $3, got $2)"; fi; }
has()  { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing '$3' in: $(echo "$2" | head -c 300))" ;; esac; }
hasnt(){ case "$2" in *"$3"*) bad "$1 (unexpected '$3')" ;; *) ok "$1" ;; esac; }

# scenario helpers: R = config-dir parent, U = usage dir
scan() { CLAUDE_LEDGER_ROOTS="$R/.claude-a" CLAUDE_SL_USAGE_DIR="$U" node "$TL" scan "$@"; }
rep()  { CLAUDE_SL_USAGE_DIR="$U" node "$TL" report --days all --json; }
# J '<expr over j>' reads JSON on stdin
J()    { node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));const r=eval(process.argv[1]);console.log(typeof r==="object"?JSON.stringify(r):String(r))' "$1"; }
scn()  { R="$TMP/$1"; U="$TMP/$1-usage"; mkdir -p "$R/.claude-a/projects"; }

# --- fixture helpers ---------------------------------------------------------
cat > "$TMP/fx.mjs" <<'NODE'
import { writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
export const asst = (id, model, ts, u, twice = true) => {
  const l = JSON.stringify({ type: "assistant", timestamp: ts, requestId: "r" + id, message: { id, model, usage: u } });
  return twice ? [l, l] : [l];
};
export const u = (i, o, cr, cc, c5, c1) => ({
  input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: cc,
  ...(c5 === undefined ? {} : { cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: c1 } }),
});
export const put = (f, lines) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, lines.join("\n") + "\n"); };
export const add = (f, lines) => appendFileSync(f, lines.join("\n") + "\n");
export const j = (o) => JSON.stringify(o);
NODE

# The standard session: dup-written main, a subagent, a sidecar meta.json that must be ignored.
mkmain() { # $1 = config dir parent
node - "$1" "$TMP/fx.mjs" <<'NODE'
const [root, fx] = process.argv.slice(2);
const { asst, u, put, j } = await import(fx);
const P = root + "/.claude-a/projects/-home-x-proj";
const T = "2026-12-14T03:00:00.000Z";
put(P + "/sess1.jsonl", [
  j({ type: "custom-title", customTitle: "Custom T" }),
  j({ type: "user", timestamp: T, message: { content: "hello" } }),
  ...asst("m1", "claude-opus-5-5", T, u(10, 20, 1000, 300, 200, 100)),
  j({ type: "user", timestamp: T, message: { content: [{ type: "tool_result", content: "x" }] } }),
  j({ type: "user", timestamp: T, isMeta: true, message: { content: "meta" } }),
  j({ type: "system", subtype: "compact_boundary", timestamp: T }),
  j({ type: "ai-title", aiTitle: "AI T later" }),
  j({ type: "user", timestamp: T, message: { content: [{ type: "text", text: "again" }] } }),
  ...asst("m2", "claude-opus-5-5", T, u(1, 2, 3, 4)),          // old record: no cache_creation split
  ...asst("m3", "<synthetic>", T, u(5, 5, 5, 50, 50, 0)),
]);
put(P + "/sess2.jsonl", [
  j({ type: "ai-title", aiTitle: "first ai" }), j({ type: "ai-title", title: "AI only" }),
  ...asst("n1", "claude-opus-5-5", T, u(1, 1, 1, 1, 1, 0)),
]);
put(P + "/sess1/subagents/agent-x.jsonl", [
  ...asst("a1", "claude-haiku-4-5", T, u(2, 3, 100, 10, 10, 0)),
  ...asst("a2", "claude-haiku-4-5", T, u(4, 6, 200, 20, 0, 20)),
]);
// if this were read it would add 999999 to sess1's sub
put(P + "/sess1/subagents/agent-x.meta.json", asst("a9", "claude-haiku-4-5", T, u(999999, 0, 0, 0, 0, 0), false));
NODE
}
# oracle: independent sum of all five fields over one file, Set-dedup or not
cat > "$TMP/oracle.mjs" <<'NODE'
import { readFileSync } from "node:fs";
const [mode, file] = process.argv.slice(2);
let t = 0; const seen = new Set();
for (const l of readFileSync(file, "utf8").split("\n")) {
  if (!l) continue; const j = JSON.parse(l); const u = j.message?.usage;
  if (j.type !== "assistant" || !u) continue;
  if (mode === "set") { if (seen.has(j.message.id)) continue; seen.add(j.message.id); }
  t += (u.input_tokens||0)+(u.output_tokens||0)+(u.cache_read_input_tokens||0)+(u.cache_creation_input_tokens||0);
}
console.log(t);
NODE

# --- AC1 / AC2 / titles ------------------------------------------------------
scn s1; mkmain "$R"
out="$(scan)"; rc=$?
check "AC0 scan exits 0" "$rc" "0"
has   "AC2 scan counts 3 files (agent-x.meta.json excluded)" "$out" "scanned 3 files"
A="$(rep)"
S1='j.sessions.find(s=>s.sessionId==="sess1")'
want="$(node "$TMP/oracle.mjs" set "$R/.claude-a/projects/-home-x-proj/sess1.jsonl")"
nodedup="$(node "$TMP/oracle.mjs" nodedup "$R/.claude-a/projects/-home-x-proj/sess1.jsonl")"
check "AC1 main total equals the deduped single-pass sum (oracle)" "$(echo "$A" | J "$S1.main.total")" "$want"
check "AC1 main total is 1405 (hand count)" "$(echo "$A" | J "$S1.main.total")" "1405"
if [ "$nodedup" != "$want" ]; then ok "AC1 negative control: non-dedup oracle ($nodedup) differs from deduped ($want)"; else bad "AC1 negative control: fixture has no duplicates"; fi
check "AC1 five token kinds (5m fallback for old record, 1h split)" "$(echo "$A" | J "[$S1.main.input,$S1.main.output,$S1.main.cacheRead,$S1.main.cache5m,$S1.main.cache1h].join()")" "16,27,1008,254,100"
check "AC2 sub total is 345 (meta.json 999999 not read)" "$(echo "$A" | J "$S1.sub.total")" "345"
check "AC2 sub attributed to parent session, not its own row" "$(echo "$A" | J "j.sessions.length")" "2"
check "AC2 total = main + sub" "$(echo "$A" | J "$S1.total")" "1750"
check "AC2 split.main (sess1 1405 + sess2 4) / split.sub" "$(echo "$A" | J "j.split.main.total+'/'+j.split.sub.total")" "1409/345"
check "AC2 sub split by model" "$(echo "$A" | J "Object.keys(j.split.subByModel).join()")" "claude-haiku-4-5"
check "AC2 synthetic model is bucketed too" "$(grep -c '<synthetic>' "$U/ledger/files.jsonl")" "1"
check "STAT turns = real user lines only (2)" "$(echo "$A" | J "$S1.turns")" "2"
check "STAT compactions = 1" "$(echo "$A" | J "$S1.compactions")" "1"
check "STAT ctxPeak = max single-line in+cr+cc (1310)" "$(echo "$A" | J "$S1.ctxPeak")" "1310"
check "TITLE custom-title beats a later ai-title" "$(echo "$A" | J "$S1.title")" "Custom T"
check "TITLE last ai-title wins (title field fallback)" "$(echo "$A" | J "j.sessions.find(s=>s.sessionId==='sess2').title")" "AI only"
check "TITLE subagent row carries no title yet session keeps parent's" "$(node -e 'const fs=require("fs");const r=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse).find(r=>r.sub);console.log(JSON.stringify(r.title))' "$U/ledger/files.jsonl")|$(echo "$A" | J "$S1.title")" '""|Custom T'
check "RANGE --days 14 drops buckets older than the window" "$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" report --days 1 --json | J "j.sessions.length")" "0"
CSV="$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" export)"
check "CSV starts with a UTF-8 BOM" "$(printf '%s' "$CSV" | head -c 3 | od -An -tx1 | tr -d ' ')" "efbbbf"
check "CSV total column sums to report total (main + sub + keep-warm)" "$(printf '%s' "$CSV" | node -e 'const l=require("fs").readFileSync(0,"utf8").slice(1).trim().split("\r\n").map(x=>x.split(","));const i=l[0].indexOf("total");console.log(l.slice(1).reduce((n,x)=>n+ +x[i],0))')" "$(echo "$A" | J "j.totalTokens+j.keepwarm.total")"
check "CSV sub line carries the parent session title" "$(printf '%s' "$CSV" | grep ',sub,' | head -1 | cut -d, -f5)" "Custom T"
check "CSV --days 1 keeps only the header" "$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" export --days 1 | wc -l | tr -d ' ')" "1"

# --- AC3b time zone ------------------------------------------------------------
scn s3; node - "$R" "$TMP/fx.mjs" <<'NODE'
const [root, fx] = process.argv.slice(2);
const { asst, u, put } = await import(fx);
put(root + "/.claude-a/projects/-p/t.jsonl", [
  ...asst("t1", "m", "2026-01-01T15:30:00Z", u(1, 0, 0, 0)),
  ...asst("t2", "m", "2026-01-01T16:30:00Z", u(1, 0, 0, 0)),
]);
NODE
scan >/dev/null
keys() { node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n")[0]);console.log(JSON.stringify(r.buckets))' "$U/ledger/files.jsonl"; }
check "AC3b Taipei: 15:30Z -> 01-01, 16:30Z -> 01-02 (different days)" "$(keys)" '{"2026-01-01|m":[1,0,0,0,0],"2026-01-02|m":[1,0,0,0,0]}'
U="$TMP/s3-usage-utc"; TZ=UTC scan >/dev/null
check "AC3b TZ=UTC environment gives the same buckets" "$(keys)" '{"2026-01-01|m":[1,0,0,0,0],"2026-01-02|m":[1,0,0,0,0]}'
U="$TMP/s3-usage-ny"; CLAUDE_LEDGER_TZ=UTC scan >/dev/null
check "AC3b negative control: CLAUDE_LEDGER_TZ=UTC does move both into 01-01" "$(keys)" '{"2026-01-01|m":[2,0,0,0,0]}'
U="$TMP/s3-usage"
check "RANGE default 14 days excludes January data (now is later)" "$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" report --json | J "j.sessions.length")" "0"

# --- AC3c prices ---------------------------------------------------------------
scn s5; node - "$R" "$TMP/fx.mjs" <<'NODE'
const [root, fx] = process.argv.slice(2);
const { asst, u, put } = await import(fx);
const T = "2026-12-14T03:00:00Z";
put(root + "/.claude-a/projects/-p/priced.jsonl", [
  ...asst("p1", "priced-m-1", T, u(0, 0, 0, 1000000, 1000000, 0)),
  ...asst("p2", "priced-m-1", T, u(0, 0, 0, 2000000, 0, 2000000)),
  ...asst("p3", "<synthetic>", T, u(0, 0, 0, 0, 0, 0)),
]);
put(root + "/.claude-a/projects/-p/nopr.jsonl", asst("q1", "nope-1", T, u(5, 5, 5, 5, 5, 0)));
NODE
echo '{"priced-m":{"input":3,"output":15,"cacheRead":0.3,"cache5m":3.75,"cache1h":6}}' > "$TMP/prices.json"
scan >/dev/null
A="$(CLAUDE_LEDGER_PRICES="$TMP/prices.json" rep)"
# 1M x 3.75 (5m) + 2M x 6 (1h) = 3.75 + 12 = 15.75 ; <synthetic> has 0 tokens -> costs 0
check "AC3c 5m and 1h cache writes priced separately (15.75)" "$(echo "$A" | J "j.sessions.find(s=>s.sessionId==='priced').cost")" "15.75"
check "AC3c model without a price -> cost null" "$(echo "$A" | J "j.sessions.find(s=>s.sessionId==='nopr').cost")" "null"
check "AC3c unpriced list names the model" "$(echo "$A" | J "j.unpriced.join()")" "nope-1"
R1="$(CLAUDE_LEDGER_PRICES="$TMP/prices.json" CLAUDE_SL_USAGE_DIR="$U" node "$TL" report --days all)"
has "AC3c report shows \$15.75" "$R1" '$15.75'
has "AC3c report shows — for the unpriced row" "$R1" "—"
has "AC3c report footnote 部分模型無價格" "$R1" "部分模型無價格"
check "AC3c empty built-in PRICES: everything null (no numbers invented)" "$(rep | J "j.sessions.every(s=>s.cost===null)")" "true"

# --- ADV advisor requests: iterations are the source of truth -------------------
# Shape copied from a real transcript: top level carries only the executor's
# input/output, and its 5m/1h split covers just the first iteration.
scn sadv; node - "$R" "$TMP/fx.mjs" <<'NODE'
const [root, fx] = process.argv.slice(2);
const { asst, put } = await import(fx);
const it = (i, o, cr, cc, c5, c1, extra = {}) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: cc, cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: c1 }, type: "message", ...extra });
const usage = {
  input_tokens: 4, output_tokens: 300, cache_read_input_tokens: 1500, cache_creation_input_tokens: 70,
  cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 0 },
  iterations: [it(2, 100, 500, 20, 20, 0), it(9000, 40, 0, 0, 0, 0, { type: "advisor_message", model: "adv-m" }), it(2, 200, 1000, 50, 0, 50)],
};
put(root + "/.claude-a/projects/-p/adv.jsonl", asst("a1", "exec-m", "2026-12-14T03:00:00Z", usage));
// workflow runs nest their agents one level deeper
put(root + "/.claude-a/projects/-p/adv/subagents/workflows/wf_1/agent-w.jsonl", asst("w1", "exec-m", "2026-12-14T03:00:00Z", { input_tokens: 7, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }));
NODE
scan >/dev/null
check "WF nested workflow agent counted as sub of its session" "$(rep | J "j.sessions[0].sub.total")" "7"
keysA() { node -e 'const fs=require("fs");const r=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse).find(r=>!r.sub);console.log(JSON.stringify(r.buckets))' "$U/ledger/files.jsonl"; }
check "ADV ctxPeak is the largest single executor call (2+1000+50), not the summed top level" "$(rep | J "j.sessions[0].ctxPeak")" "1052"
check "ADV executor and advisor tokens bucketed per model, 5m/1h from each iteration" "$(keysA)" '{"2026-12-14|exec-m":[4,300,1500,20,50],"2026-12-14|adv-m":[9000,40,0,0,0]}'

# --- AC4 history survives deletion ------------------------------------------------
scn s4; mkmain "$R"; scan >/dev/null
before="$(rep | J "j.sessions")"
rm "$R/.claude-a/projects/-home-x-proj/sess1.jsonl"
out="$(scan)"
after="$(rep)"
check "AC4 main row still in the ledger after the file is deleted" "$(grep -c 'proj/sess1.jsonl"' "$U/ledger/files.jsonl")" "1"
check "AC4 sessions (main, sub, title) unchanged after deletion" "$(echo "$after" | J "j.sessions")" "$before"
has "AC4 only the remaining files were scanned" "$out" "scanned 2 files"
check "AC4 title still parent's with only the subagent file on disk" "$(echo "$after" | J "$S1.title")" "Custom T"

# --- AC4 positive control + no-reread -----------------------------------------------
scn s6; mkmain "$R"; scan >/dev/null
M="$R/.claude-a/projects/-home-x-proj/sess1.jsonl"
b="$(rep | J "$S1.main.total")"
node - "$M" "$TMP/fx.mjs" <<'NODE'
const [f, fx] = process.argv.slice(2);
const { asst, u, add } = await import(fx);
// one new message (7 tokens), plus a re-written old id that must not count again
add(f, [...asst("m_new", "claude-opus-5-5", "2026-12-14T04:00:00Z", u(7, 0, 0, 0)), ...asst("m1", "claude-opus-5-5", "2026-12-14T03:00:00Z", u(10, 20, 1000, 300, 200, 100), false)]);
NODE
out="$(scan)"
check "AC4 positive: appended message adds exactly 7, old id not double counted" "$(( $(rep | J "$S1.main.total") - b ))" "7"
has "AC4 positive: only the changed file was re-read" "$out" "re-read 1,"
b="$(rep | J "$S1.main.total")"
cp -p "$M" "$TMP/ref"; size=$(wc -c < "$M")
head -c "$size" /dev/zero | tr '\0' 'x' > "$M"; touch -r "$TMP/ref" "$M"
out="$(scan)"
has   "AC4 same mtime+size: file not re-read" "$out" "re-read 0,"
check "AC4 same mtime+size: ledger numbers unchanged" "$(rep | J "$S1.main.total")" "$b"
touch "$M"   # control: a new mtime does trigger a re-read (garbage -> no valid lines)
scan >/dev/null
check "AC4 control: changed mtime re-reads (garbage file now counts 0)" "$(rep | J "$S1.main.total")" "0"

# --- AC4b keep-warm --------------------------------------------------------------------
scn s7; node - "$R" "$TMP/fx.mjs" <<'NODE'
const [root, fx] = process.argv.slice(2);
const { asst, u, put } = await import(fx);
const T = "2026-12-14T03:00:00Z";
put(root + "/.claude-a/projects/-home-x--claude-keepwarm/kw.jsonl", asst("k1", "m", T, u(40, 60, 0, 0)));
put(root + "/.claude-a/projects/-home-x-real/real.jsonl", asst("r1", "m", T, u(1, 1, 1, 1)));
NODE
scan >/dev/null; A="$(rep)"
check "AC4b keep-warm session absent from sessions" "$(echo "$A" | J "j.sessions.map(s=>s.sessionId).join()")" "real"
check "AC4b keepwarm total = its tokens (100), 1 session" "$(echo "$A" | J "j.keepwarm.total+'/'+j.keepwarm.sessions")" "100/1"
check "AC4b ledger row flagged keepwarm" "$(grep -c '"keepwarm":true' "$U/ledger/files.jsonl")" "1"
has "AC4b report prints the 保溫排程 line" "$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" report --days all)" "保溫排程"

# --- empty ledger / page / escape -----------------------------------------------------
U="$TMP/none-usage"
out="$(CLAUDE_SL_USAGE_DIR="$U" node "$TL" report)"; rc=$?
check "EMPTY report without a ledger exits 0" "$rc" "0"
has   "EMPTY report prints the scan hint" "$out" "尚無帳本，先跑 node token-ledger.mjs scan"
cat > "$TMP/page.mjs" <<NODE
import { renderPage, aggregate } from "$TL";
const rows = process.argv[2] ? JSON.parse(process.argv[2]) : [];
process.stdout.write(renderPage(aggregate(rows, { days: null }), { lang: "zh" }));
NODE
page() { node "$TMP/page.mjs" "${1:-}"; }
has "EMPTY renderPage says 先跑" "$(page)" "先跑"
rows='[{"path":"/x","profile":"p<u>x","project":"-x-<script>alert(2)</script>","sessionId":"s","sub":false,"title":"<script>alert(1)</script>","firstTs":"","lastTs":"","turns":1,"ctxPeak":0,"compactions":0,"keepwarm":false,"buckets":{"2026-12-14|m":[1,2,3,4,5]}}]'
P="$(page "$rows")"
hasnt "ESC renderPage output has no raw <script>" "$P" "<script>"
has   "ESC title is present, escaped" "$P" "&lt;script&gt;alert(1)"
hasnt "ESC project and profile escaped too" "$P" "<u>"
has   "PAGE contains the four blocks (bars + split)" "$P" 'class="bars"'
has   "PAGE has the CSV export link for the shown range" "$P" 'href="/tokens.csv?days=all"'
cat > "$TMP/csv.mjs" <<NODE
import { exportCsv } from "$TL";
process.stdout.write(exportCsv([{ path: "/x", profile: "p", project: "-x", sessionId: "s", sub: false, title: '=HYPERLINK("a,b")', buckets: { "2026-12-14|m": [1, 2, 3, 4, 5] } }]));
NODE
C="$(node "$TMP/csv.mjs")"
has   "CSV formula-looking title is defused and quoted" "$C" ",\"'=HYPERLINK(\"\"a,b\"\")\","
has   "CSV unpriced model leaves cost empty" "$C" ",15,12,,"

# --- demo / import / help -----------------------------------------------------------------
mkdir -p "$TMP/emptyhome"
out="$(HOME="$TMP/emptyhome" node "$TL" demo)"; rc=$?
check "DEMO exits 0" "$rc" "0"
has   "DEMO prints the ranking" "$out" "主題排行"
check "DEMO --json: 3 sessions, 1 keep-warm" "$(HOME="$TMP/emptyhome" node "$TL" demo --json | J "j.sessions.length+'/'+j.keepwarm.sessions")" "3/1"
check "DEMO writes nothing" "$(ls -A "$TMP/emptyhome" | wc -l | tr -d ' ')" "0"
echo "import(\"$TL\")" > "$TMP/imp.mjs"
check "IMPORT has no side effects (importing from another script prints nothing)" "$(node "$TMP/imp.mjs" | wc -c | tr -d ' ')" "0"
has "HELP no-arg prints usage" "$(node "$TL")" "report [--days"

echo
echo "passed $PASS, failed $FAIL"
[ "$FAIL" -eq 0 ]
