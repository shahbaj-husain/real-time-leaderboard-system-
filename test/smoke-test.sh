#!/usr/bin/env bash
# Starts a throwaway copy of the server on a test port, runs a battery of
# checks against every endpoint, then shuts it down. Run with `npm test`
# (builds first) or `bash test/smoke-test.sh` if dist/ is already built.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=4100
BASE="http://localhost:$PORT"
TEST_DATA_DIR="$(mktemp -d)"
jget() { node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{try{console.log(JSON.parse(d)$1)}catch(e){console.error('PARSE FAIL for $1:', d); process.exit(1)}})"; }

pass() { echo "  OK: $1"; }
fail() { echo "  FAIL: $1"; exit 1; }

if [ ! -f dist/server.js ]; then
  echo "dist/server.js not found — run 'npm run build' first." >&2
  exit 1
fi

# Run the server against a scratch data directory so this never touches
# your real data/db.json, and always stop it on exit (even on failure).
export PORT
export DATA_DIR_OVERRIDE="$TEST_DATA_DIR"
node dist/server.js > /tmp/leaderboard-smoke-test.log 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TEST_DATA_DIR" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 20); do
  curl -s -o /dev/null "$BASE/api/health" && break
  sleep 0.2
done

echo "== register alice =="
ALICE_RES=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' -d '{"username":"alice","password":"hunter22"}')
echo "$ALICE_RES"
ALICE_TOKEN=$(echo "$ALICE_RES" | jget '.token')
[ -n "$ALICE_TOKEN" ] && pass "alice got a token" || fail "no token for alice"

echo "== register bob =="
BOB_RES=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' -d '{"username":"bob","password":"hunter22"}')
echo "$BOB_RES"
BOB_TOKEN=$(echo "$BOB_RES" | jget '.token')
[ -n "$BOB_TOKEN" ] && pass "bob got a token" || fail "no token for bob"

echo "== duplicate username should 409 =="
DUP_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' -d '{"username":"alice","password":"whatever"}')
[ "$DUP_CODE" = "409" ] && pass "duplicate register -> 409" || fail "expected 409, got $DUP_CODE"

echo "== login as alice =="
LOGIN_RES=$(curl -s -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d '{"username":"alice","password":"hunter22"}')
echo "$LOGIN_RES"
[ "$(echo "$LOGIN_RES" | jget '.user.username')" = "alice" ] && pass "login returns alice" || fail "login payload wrong"

echo "== wrong password should 401 =="
BAD_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d '{"username":"alice","password":"nope"}')
[ "$BAD_CODE" = "401" ] && pass "wrong password -> 401" || fail "expected 401, got $BAD_CODE"

echo "== GET /api/me without token should 401 =="
ME_NOAUTH_CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/me")
[ "$ME_NOAUTH_CODE" = "401" ] && pass "/api/me with no token -> 401" || fail "expected 401, got $ME_NOAUTH_CODE"

echo "== GET /api/me with alice token =="
ME_RES=$(curl -s "$BASE/api/me" -H "Authorization: Bearer $ALICE_TOKEN")
echo "$ME_RES"
[ "$(echo "$ME_RES" | jget '.username')" = "alice" ] && pass "/api/me returns alice" || fail "/api/me payload wrong"

echo "== GET /api/games =="
curl -s "$BASE/api/games" | jget '.length'

echo "== submit scores for alice =="
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"reaction_time","score":250}'; echo
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"click_speed","score":40}'; echo
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"quick_math","score":12}'; echo

echo "== submit scores for bob (beats alice on reaction_time and quick_math) =="
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $BOB_TOKEN" -H 'Content-Type: application/json' -d '{"game":"reaction_time","score":180}'; echo
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $BOB_TOKEN" -H 'Content-Type: application/json' -d '{"game":"click_speed","score":30}'; echo
curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $BOB_TOKEN" -H 'Content-Type: application/json' -d '{"game":"quick_math","score":20}'; echo

echo "== unknown game should 400 =="
BADGAME_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"not_a_game","score":1}')
[ "$BADGAME_CODE" = "400" ] && pass "unknown game -> 400" || fail "expected 400, got $BADGAME_CODE"

echo "== negative reaction_time should 400 =="
NEG_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"reaction_time","score":-50}')
[ "$NEG_CODE" = "400" ] && pass "negative score -> 400" || fail "expected 400, got $NEG_CODE"

echo "== leaderboard: reaction_time, alltime (bob should be rank 1, faster time = more points) =="
RT_LB=$(curl -s "$BASE/api/leaderboard/reaction_time?period=alltime")
echo "$RT_LB"
[ "$(echo "$RT_LB" | jget '.entries[0].username')" = "bob" ] && pass "bob leads reaction_time" || fail "expected bob first"
[ "$(echo "$RT_LB" | jget '.entries[0].rawFormatted')" = "180 ms" ] && pass "raw score formatted correctly" || fail "rawFormatted wrong"

echo "== leaderboard: global, alltime (bob should lead: 820+300+400=1520 vs alice 750+400+240=1390) =="
GLOBAL_LB=$(curl -s "$BASE/api/leaderboard/global?period=alltime")
echo "$GLOBAL_LB"
[ "$(echo "$GLOBAL_LB" | jget '.entries[0].username')" = "bob" ] && pass "bob leads global" || fail "expected bob first globally"
[ "$(echo "$GLOBAL_LB" | jget '.entries[0].points')" = "1520" ] && pass "bob global points = 1520" || fail "bob global points wrong"
[ "$(echo "$GLOBAL_LB" | jget '.entries[1].points')" = "1390" ] && pass "alice global points = 1390" || fail "alice global points wrong"

echo "== alice's rank: reaction_time (should be rank 2 of 2) =="
ALICE_RANK=$(curl -s "$BASE/api/rank/reaction_time?period=alltime" -H "Authorization: Bearer $ALICE_TOKEN")
echo "$ALICE_RANK"
[ "$(echo "$ALICE_RANK" | jget '.rank')" = "2" ] && pass "alice rank 2 in reaction_time" || fail "alice rank wrong"

echo "== alice's rank: global =="
ALICE_GLOBAL_RANK=$(curl -s "$BASE/api/rank/global?period=alltime" -H "Authorization: Bearer $ALICE_TOKEN")
echo "$ALICE_GLOBAL_RANK"
[ "$(echo "$ALICE_GLOBAL_RANK" | jget '.points')" = "1390" ] && pass "alice global points match" || fail "alice global rank points wrong"

echo "== alice's history =="
ALICE_HIST=$(curl -s "$BASE/api/history" -H "Authorization: Bearer $ALICE_TOKEN")
echo "$ALICE_HIST"
[ "$(echo "$ALICE_HIST" | jget '.length')" = "3" ] && pass "alice has 3 history entries" || fail "alice history length wrong"

echo "== new games accept valid scores =="
AIM_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"aim_trainer","score":20}' | jget '.points')
[ "$AIM_PTS" = "500" ] && pass "aim_trainer -> 500 pts" || fail "aim_trainer points wrong"
MEM_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"memory_sequence","score":5}' | jget '.points')
[ "$MEM_PTS" = "300" ] && pass "memory_sequence -> 300 pts" || fail "memory_sequence points wrong"
TYP_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"typing_sprint","score":60}' | jget '.points')
[ "$TYP_PTS" = "480" ] && pass "typing_sprint -> 480 pts" || fail "typing_sprint points wrong"
STR_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"stroop_rush","score":25}' | jget '.points')
[ "$STR_PTS" = "450" ] && pass "stroop_rush -> 450 pts" || fail "stroop_rush points wrong"
NUM_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"number_rush","score":15000}' | jget '.points')
[ "$NUM_PTS" = "600" ] && pass "number_rush -> 600 pts" || fail "number_rush points wrong"
DOD_PTS=$(curl -s -X POST "$BASE/api/scores" -H "Authorization: Bearer $ALICE_TOKEN" -H 'Content-Type: application/json' -d '{"game":"dodge_arena","score":250}' | jget '.points')
[ "$DOD_PTS" = "500" ] && pass "dodge_arena -> 500 pts" || fail "dodge_arena points wrong"

echo "== top-players report (daily, global) =="
curl -s "$BASE/api/reports/top-players?period=daily&limit=5"
echo

echo "== report history should have 1 auto-generated report (from server start) =="
HIST1=$(curl -s "$BASE/api/reports/history")
echo "$HIST1"
[ "$(echo "$HIST1" | jget '.length')" = "1" ] && pass "one scheduled report exists" || fail "expected 1 report"

echo "== manually trigger a report =="
GEN=$(curl -s -X POST "$BASE/api/reports/generate")
echo "$GEN"
[ "$(echo "$GEN" | jget '.trigger')" = "manual" ] && pass "manual report generated" || fail "manual trigger field wrong"

HIST2=$(curl -s "$BASE/api/reports/history")
[ "$(echo "$HIST2" | jget '.length')" = "2" ] && pass "report history now has 2" || fail "expected 2 reports"

echo "== SSE stream headers =="
curl -s -i -N --max-time 1 "$BASE/api/stream" | head -5 || true

echo "== static frontend is served =="
INDEX_CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")
[ "$INDEX_CODE" = "200" ] && pass "GET / -> 200" || fail "expected 200, got $INDEX_CODE"
APP_JS_TYPE=$(curl -s -o /dev/null -D - "$BASE/app.js" | grep -i '^content-type' | tr -d '\r')
echo "  $APP_JS_TYPE"

echo
echo "ALL CHECKS PASSED"
