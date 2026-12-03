# Realtime Arena — Real-Time Leaderboard System

A full-stack real-time arcade leaderboard system featuring 9 competitive browser skill games, Google Sign-In accounts, live Cloud Firestore ranking updates across devices, score history tracking, and top-player reports.

Runs seamlessly across environments:
- **Firebase Cloud Mode (GitHub Pages & Web)**: Uses Firebase Authentication (Google Sign-In) and Cloud Firestore (`onSnapshot`) so players on laptops, phones, and any browser share the exact same live leaderboard in real time.
- **Full-Stack Node.js API Mode**: Includes a zero-dependency TypeScript HTTP server, `data/db.json` persistence, Server-Sent Events (`/api/stream`), and scheduled report snapshots.

---

## Games Included (9 Arcade Challenges)

| Game | Objective | Raw Score | Points Formula |
|---|---|---|---|
| **Reaction Time** | Click or press `Space` the instant the signal turns green | milliseconds (lower is better) | `max(0, 1000 − ms)` |
| **Click Speed** | Click the target as many times as possible in 5s | clicks (higher is better) | `clicks × 10` |
| **Quick Math Sprint** | Solve arithmetic questions under a 30s timer | correct answers | `correct × 20` |
| **Aim Trainer** | Hit moving targets inside the arena for 15s | hits | `hits × 25` |
| **Memory Grid** | Repeat an expanding 3×3 tile sequence from memory | highest level | `level × 60` |
| **Typing Sprint** | Type accuracy-checked phrases at top speed for 20s | WPM | `WPM × 8` |
| **Color Clash** | Match the ink color while ignoring the word text (25s) | net hits | `hits × 18` |
| **1-to-25 Grid** | Tap numbers `1` through `25` in order as fast as possible | milliseconds (lower is better) | `max(0, 1200 − ms / 25)` |
| **Orbital Dodge** | Steer your orb to dodge hazards and collect gold orbs | survival score | `score × 2` |

---

## Key Features

- **Real-Time Multi-Device Sync**: Live Cloud Firestore `onSnapshot` listeners push rank updates instantly across desktop and mobile browsers (even when hosted statically on GitHub Pages).
- **Multi-Period Leaderboards**: Tracks **Daily**, **Weekly** (ISO week), **Monthly**, and **All-Time** rankings separately for each game plus a **Global** leaderboard combining your personal best across all 9 games.
- **Google Auth & Custom Handle**: Sign in once with Google and customize your 3–24 character arcade handle inside **My stats**.
- **Top-Player Reports**: View top-10 global snapshots and generate archived reports on demand.

---

## Deploying to GitHub Pages

The `docs/` folder contains the compact pre-bundled static site (`index.html`, `styles.css`, `app.js`, `firebase-bridge.js`, `.nojekyll`) ready for GitHub Pages.

1. Make sure your GitHub repository visibility is **Public** (required for free GitHub Pages).
2. In your GitHub repo, go to **Settings → Pages** and set **Source** to **GitHub Actions** (or **Deploy from a branch** → `main` → `/docs`).
3. Push your code to `main` (or `master`) so `.github/workflows/deploy-pages.yml` deploys `docs/`.
4. **Enable Google Sign-In on your GitHub Pages domain**: Open [Firebase Console → Authentication → Settings → Authorized domains](https://console.firebase.google.com/project/graphite-force-fg33w/authentication/settings) and add `<your-username>.github.io`.

Whenever you edit `client/` or `public/`, run `npm run build` (which compiles TypeScript, bundles `public/firebase-bridge.js`, and refreshes `docs/`).

---

## Running Locally (Full-Stack Node.js)

Requires **Node.js 18+**.

```bash
npm install
npm run dev      # development server with auto-reload on port 3000
```

Or build and run compiled output:

```bash
npm run build    # compiles TypeScript -> dist/ and syncs docs/
npm start        # runs node dist/server.js on http://0.0.0.0:3000
```

Run end-to-end API & static verification tests:

```bash
npm test
```

---

## Project Structure

```
src/
  types.ts                 Shared interfaces and HttpError
  config/games.ts          9 game definitions, bounds validation, and scoring formulas
  store/
    sortedSet.ts           Sorted-set data structure (ZADD, ZINCRBY, ZREVRANK, ZREVRANGE)
    persistence.ts         Debounced JSON persistence (data/db.json)
  auth/
    password.ts            scrypt password hashing
    token.ts               HMAC-SHA256 token signing and verification
    middleware.ts          requireAuth() route guard
  realtime/sseHub.ts       SSE client hub with heartbeat pings
  services/
    userService.ts         Account registration and login
    leaderboardService.ts  Multi-period leaderboard and global ranking engine
    reportScheduler.ts     Scheduled and on-demand top-player snapshots
  http/                    Lightweight HTTP router, JSON body parser, static server
  routes/                  REST route handlers (auth, scores, leaderboard, reports)
  server.ts                Application entry point
public/                    Frontend source (index.html, styles.css, app.js)
docs/                      Compact static bundle for GitHub Pages
.github/workflows/         GitHub Pages deployment workflow
test/smoke-test.sh         End-to-end HTTP verification suite
```

---

## API Reference

| Method & Path | Auth | Purpose |
|---|---|---|
| `POST /api/auth/register` | No | Create account (`{ username, password }`) |
| `POST /api/auth/login` | No | Log in (`{ username, password }`) |
| `GET /api/me` | Yes | Current user profile |
| `GET /api/games` | No | List all 9 games and scoring metadata |
| `POST /api/scores` | Yes | Submit score (`{ game, score }`) |
| `GET /api/history?game=&limit=` | Yes | Personal score history |
| `GET /api/leaderboard/:scope?period=&limit=` | No | Leaderboard for a game ID or `global` |
| `GET /api/rank/:scope?period=` | Yes | Authenticated user's rank and best score |
| `GET /api/reports/top-players?scope=&period=&limit=` | No | Top players snapshot for a period |
| `GET /api/reports/history?limit=` | No | Historical scheduled/manual reports |
| `POST /api/reports/generate` | No | Trigger a report snapshot immediately |
| `GET /api/stream` | No | Server-Sent Events stream (`leaderboard-update`) |
| `GET /api/health` | No | Server health check |
