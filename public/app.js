// @ts-check
(function () {
  'use strict';

  const state = {
    token: localStorage.getItem('rta_token') || null,
    uid: null,
    username: localStorage.getItem('rta_username') || null,
    games: /** @type {Array<{id:string,label:string,unit:string,rawIsBetterWhen?:string}>} */ ([]),
    activeTab: 'leaderboard',
    es: /** @type {EventSource|null} */ (null),
    bc: /** @type {BroadcastChannel|null} */ (null),
    fbUnsub: /** @type {(() => void)|null} */ (null),
    firebaseMode: false,
    staticMode: false,
    modalSession: 0,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // ---------- Static / GitHub Pages Local Engine ----------
  const STATIC_DB_KEY = 'rta_static_db_v1';
  const STATIC_GAMES = {
    reaction_time: {
      id: 'reaction_time',
      label: 'Reaction Time',
      unit: 'ms',
      rawIsBetterWhen: 'lower',
      minScore: 1,
      maxScore: 60000,
      toPoints: (ms) => Math.max(0, Math.round(1000 - ms)),
      formatRaw: (ms) => `${Math.round(ms)} ms`,
    },
    click_speed: {
      id: 'click_speed',
      label: 'Click Speed',
      unit: 'clicks / 5s',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 250,
      toPoints: (clicks) => Math.round(clicks * 10),
      formatRaw: (clicks) => `${Math.round(clicks)} clicks`,
    },
    quick_math: {
      id: 'quick_math',
      label: 'Quick Math Sprint',
      unit: 'correct / 30s',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 150,
      toPoints: (correct) => Math.round(correct * 20),
      formatRaw: (correct) => `${Math.round(correct)} correct`,
    },
    aim_trainer: {
      id: 'aim_trainer',
      label: 'Aim Trainer',
      unit: 'hits / 15s',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 150,
      toPoints: (hits) => Math.round(hits * 25),
      formatRaw: (hits) => `${Math.round(hits)} hits`,
    },
    memory_sequence: {
      id: 'memory_sequence',
      label: 'Memory Grid',
      unit: 'level',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 50,
      toPoints: (level) => Math.round(level * 60),
      formatRaw: (level) => `Level ${Math.round(level)}`,
    },
    typing_sprint: {
      id: 'typing_sprint',
      label: 'Typing Sprint',
      unit: 'WPM',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 300,
      toPoints: (wpm) => Math.round(wpm * 8),
      formatRaw: (wpm) => `${Math.round(wpm)} WPM`,
    },
    stroop_rush: {
      id: 'stroop_rush',
      label: 'Color Clash',
      unit: 'score / 25s',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 200,
      toPoints: (hits) => Math.round(hits * 18),
      formatRaw: (hits) => `${Math.round(hits)} hits`,
    },
    number_rush: {
      id: 'number_rush',
      label: '1-to-25 Grid',
      unit: 'ms',
      rawIsBetterWhen: 'lower',
      minScore: 2000,
      maxScore: 180000,
      toPoints: (ms) => Math.max(0, Math.round(1200 - ms / 25)),
      formatRaw: (ms) => `${(ms / 1000).toFixed(2)}s`,
    },
    dodge_arena: {
      id: 'dodge_arena',
      label: 'Orbital Dodge',
      unit: 'score',
      rawIsBetterWhen: 'higher',
      minScore: 0,
      maxScore: 3000,
      toPoints: (score) => Math.round(score * 2),
      formatRaw: (score) => `${Math.round(score)} pts`,
    },
  };

  function pad2(n) { return String(n).padStart(2, '0'); }
  function staticBucketFor(period, d = new Date()) {
    if (period === 'daily') return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    if (period === 'monthly') return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
    if (period === 'weekly') {
      const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      const dayNum = (date.getUTCDay() + 6) % 7;
      date.setUTCDate(date.getUTCDate() - dayNum + 3);
      const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
      const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
      firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
      const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86400000));
      return `${date.getUTCFullYear()}-W${pad2(week)}`;
    }
    return 'alltime';
  }

  function hashStaticPassword(pw) {
    let h = 2166136261;
    for (let i = 0; i < pw.length; i += 1) {
      h ^= pw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `fnv1a:${(h >>> 0).toString(16)}`;
  }

  function makeStaticId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return `u_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function loadStaticDb() {
    const raw = localStorage.getItem(STATIC_DB_KEY);
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch { /* fall through to fresh init */ }
    }
    const db = {
      users: [],
      sets: {},
      rawScores: {},
      history: [],
      reports: [],
    };
    const rivals = [
      { username: 'aria', scores: { reaction_time: 205, click_speed: 48, quick_math: 21, aim_trainer: 24, memory_sequence: 7, typing_sprint: 74, stroop_rush: 28, number_rush: 14200, dodge_arena: 340 } },
      { username: 'kael', scores: { reaction_time: 230, click_speed: 42, quick_math: 18, aim_trainer: 21, memory_sequence: 6, typing_sprint: 66, stroop_rush: 24, number_rush: 17100, dodge_arena: 275 } },
      { username: 'mira', scores: { reaction_time: 258, click_speed: 37, quick_math: 15, aim_trainer: 18, memory_sequence: 5, typing_sprint: 58, stroop_rush: 19, number_rush: 21400, dodge_arena: 210 } },
    ];
    for (const r of rivals) {
      const uid = makeStaticId();
      db.users.push({ id: uid, username: r.username, passwordHash: hashStaticPassword('arena-rival'), createdAt: new Date().toISOString() });
      for (const [gid, val] of Object.entries(r.scores)) {
        applyStaticScore(db, uid, r.username, gid, val, false);
      }
    }
    const initialSnap = buildStaticLeaderboard(db, 'global', 'daily', 10);
    db.reports.push({ id: makeStaticId(), trigger: 'scheduled', ...initialSnap });
    saveStaticDb(db, false);
    return db;
  }

  function saveStaticDb(db, notify = true) {
    localStorage.setItem(STATIC_DB_KEY, JSON.stringify(db));
    if (notify) {
      try { state.bc?.postMessage({ type: 'leaderboard-update' }); } catch { /* ignore */ }
    }
  }

  function applyStaticScore(db, userId, username, gameId, rawScore, recordHistory = true) {
    const game = STATIC_GAMES[gameId];
    if (!game) throw Object.assign(new Error(`Unknown game "${gameId}"`), { status: 400 });
    if (!Number.isFinite(rawScore) || rawScore < game.minScore || rawScore > game.maxScore) {
      throw Object.assign(new Error(`Score for "${gameId}" must be between ${game.minScore} and ${game.maxScore}`), { status: 400 });
    }
    const points = game.toPoints(rawScore);
    const now = new Date();
    let isNewBestAllTime = false;
    for (const period of ['daily', 'weekly', 'monthly', 'alltime']) {
      const bucket = staticBucketFor(period, now);
      const gameKey = `game:${gameId}|${period}|${bucket}`;
      db.sets[gameKey] = db.sets[gameKey] || {};
      db.rawScores[gameKey] = db.rawScores[gameKey] || {};
      const prev = db.sets[gameKey][userId] ?? null;
      if (prev === null || points > prev) {
        db.sets[gameKey][userId] = points;
        db.rawScores[gameKey][userId] = rawScore;
        const delta = points - (prev ?? 0);
        const globalKey = `global|${period}|${bucket}`;
        db.sets[globalKey] = db.sets[globalKey] || {};
        db.sets[globalKey][userId] = (db.sets[globalKey][userId] ?? 0) + delta;
        if (period === 'alltime') isNewBestAllTime = true;
      }
    }
    if (recordHistory) {
      db.history.push({ userId, username, game: gameId, raw: rawScore, points, timestamp: now.toISOString() });
    }
    return { points, isNewBestAllTime };
  }

  function sortedStaticEntries(db, scope, period) {
    const bucket = staticBucketFor(period);
    const key = `${scope === 'global' ? 'global' : `game:${scope}`}|${period}|${bucket}`;
    const map = db.sets[key] || {};
    const rawMap = db.rawScores[key] || {};
    const rows = Object.entries(map).map(([uid, points]) => {
      const user = db.users.find((u) => u.id === uid);
      return { userId: uid, username: user?.username ?? 'unknown', points, raw: rawMap[uid] };
    });
    rows.sort((a, b) => (b.points - a.points) || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
    return { bucket, rows };
  }

  function buildStaticLeaderboard(db, scope, period, limit) {
    const game = scope === 'global' ? null : STATIC_GAMES[scope];
    if (scope !== 'global' && !game) throw Object.assign(new Error(`Unknown game "${scope}"`), { status: 400 });
    const { bucket, rows } = sortedStaticEntries(db, scope, period);
    const entries = rows.slice(0, limit).map((r, i) => {
      const entry = { rank: i + 1, userId: r.userId, username: r.username, points: r.points };
      if (game && r.raw !== undefined) {
        entry.raw = r.raw;
        entry.rawFormatted = game.formatRaw(r.raw);
      }
      return entry;
    });
    return { scope, period, bucket, generatedAt: new Date().toISOString(), entries };
  }

  function staticApi(path, options = {}) {
    const url = new URL(path, 'https://local.arena');
    const pathname = url.pathname.replace(/^\/+/, '/');
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const db = loadStaticDb();

    const requireStaticUser = () => {
      if (!state.token || !state.token.startsWith('local:')) {
        throw Object.assign(new Error('Invalid or expired token'), { status: 401 });
      }
      const userId = state.token.slice('local:'.length);
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw Object.assign(new Error('Invalid or expired token'), { status: 401 });
      return user;
    };

    if (pathname === '/api/games' && method === 'GET') {
      return Object.values(STATIC_GAMES).map(({ id, label, unit, rawIsBetterWhen }) => ({ id, label, unit, rawIsBetterWhen }));
    }
    if (pathname === '/api/auth/register' && method === 'POST') {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (username.length < 3 || username.length > 24) throw Object.assign(new Error('Username must be 3-24 characters'), { status: 400 });
      if (!/^[a-zA-Z0-9_]+$/.test(username)) throw Object.assign(new Error('Username may only contain letters, numbers, and underscores'), { status: 400 });
      if (password.length < 4) throw Object.assign(new Error('Password must be at least 4 characters'), { status: 400 });
      if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
        throw Object.assign(new Error('That username is already taken'), { status: 409 });
      }
      const user = { id: makeStaticId(), username, passwordHash: hashStaticPassword(password), createdAt: new Date().toISOString() };
      db.users.push(user);
      saveStaticDb(db, false);
      return { token: `local:${user.id}`, user: { id: user.id, username: user.username } };
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const user = db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!user || user.passwordHash !== hashStaticPassword(password)) {
        throw Object.assign(new Error('Invalid username or password'), { status: 401 });
      }
      return { token: `local:${user.id}`, user: { id: user.id, username: user.username } };
    }
    if (pathname === '/api/me' && method === 'GET') {
      const user = requireStaticUser();
      return { id: user.id, username: user.username, createdAt: user.createdAt };
    }
    if (pathname === '/api/scores' && method === 'POST') {
      const user = requireStaticUser();
      const result = applyStaticScore(db, user.id, user.username, body.game, Number(body.score), true);
      saveStaticDb(db, true);
      if (state.activeTab === 'leaderboard') loadLeaderboard(true);
      return result;
    }
    if (pathname === '/api/history' && method === 'GET') {
      const user = requireStaticUser();
      const game = url.searchParams.get('game');
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 50)), 100);
      return db.history.filter((h) => h.userId === user.id && (!game || h.game === game)).slice(-limit).reverse();
    }
    if (pathname.startsWith('/api/leaderboard/') && method === 'GET') {
      const scope = decodeURIComponent(pathname.slice('/api/leaderboard/'.length));
      const period = url.searchParams.get('period') || 'alltime';
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 10)), 100);
      return buildStaticLeaderboard(db, scope, period, limit);
    }
    if (pathname.startsWith('/api/rank/') && method === 'GET') {
      const user = requireStaticUser();
      const scope = decodeURIComponent(pathname.slice('/api/rank/'.length));
      const period = url.searchParams.get('period') || 'alltime';
      const game = scope === 'global' ? null : STATIC_GAMES[scope];
      const { rows } = sortedStaticEntries(db, scope, period);
      const idx = rows.findIndex((r) => r.userId === user.id);
      if (idx === -1) return { ranked: false };
      const r = rows[idx];
      const res = { ranked: true, rank: idx + 1, points: r.points, totalRanked: rows.length };
      if (game && r.raw !== undefined) {
        res.raw = r.raw;
        res.rawFormatted = game.formatRaw(r.raw);
      }
      return res;
    }
    if (pathname === '/api/reports/top-players' && method === 'GET') {
      const scope = url.searchParams.get('scope') || 'global';
      const period = url.searchParams.get('period') || 'daily';
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 10)), 100);
      return buildStaticLeaderboard(db, scope, period, limit);
    }
    if (pathname === '/api/reports/history' && method === 'GET') {
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 20)), 100);
      return db.reports.slice(-limit).reverse();
    }
    if (pathname === '/api/reports/generate' && method === 'POST') {
      const snap = buildStaticLeaderboard(db, 'global', 'daily', 10);
      const rec = { id: makeStaticId(), trigger: 'manual', ...snap };
      db.reports.push(rec);
      saveStaticDb(db, false);
      return rec;
    }
    throw Object.assign(new Error(`Unknown route ${pathname}`), { status: 404 });
  }

  // ---------- API helper ----------
  async function firebaseApi(path, options = {}) {
    const fb = window.RealtimeFirebase;
    const url = new URL(path, 'https://local.arena');
    const pathname = url.pathname.replace(/^\/+/, '/');
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};

    if (pathname === '/api/games' && method === 'GET') {
      return fb.listGames();
    }
    if (pathname === '/api/scores' && method === 'POST') {
      return fb.submitScore(body.game, Number(body.score));
    }
    if (pathname === '/api/history' && method === 'GET') {
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 50)), 100);
      const game = url.searchParams.get('game') || undefined;
      return fb.getHistory(limit, game);
    }
    if (pathname.startsWith('/api/leaderboard/') && method === 'GET') {
      const scope = decodeURIComponent(pathname.slice('/api/leaderboard/'.length));
      const period = url.searchParams.get('period') || 'alltime';
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 20)), 100);
      return fb.getLeaderboard(scope, period, limit);
    }
    if (pathname.startsWith('/api/rank/') && method === 'GET') {
      const scope = decodeURIComponent(pathname.slice('/api/rank/'.length));
      const period = url.searchParams.get('period') || 'alltime';
      return fb.getRank(scope, period);
    }
    if (pathname === '/api/reports/top-players' && method === 'GET') {
      const scope = url.searchParams.get('scope') || 'global';
      const period = url.searchParams.get('period') || 'daily';
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 10)), 100);
      return fb.getLeaderboard(scope, period, limit);
    }
    if (pathname === '/api/reports/history' && method === 'GET') {
      const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit') || 10)), 100);
      return fb.getReportsHistory(limit);
    }
    if (pathname === '/api/reports/generate' && method === 'POST') {
      return fb.generateReport(body.period || 'daily');
    }
    throw new Error(`Unsupported Firebase route ${pathname}`);
  }

  async function api(path, options = {}) {
    if (state.firebaseMode && window.RealtimeFirebase) {
      return firebaseApi(path, options);
    }
    if (state.staticMode) {
      return staticApi(path, options);
    }
    const cleanPath = path.startsWith('/') ? `.${path}` : path;
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    const res = await fetch(cleanPath, Object.assign({}, options, { headers }));
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (res.status === 401 && state.token) {
      clearSession();
    }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  let toastTimer = null;
  function toast(message, tone = 'info') {
    const el = $('#toast');
    el.textContent = message;
    el.className = `toast toast-${tone}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  // ---------- auth ----------
  function isLoggedIn() {
    if (state.firebaseMode) return Boolean(state.uid);
    return Boolean(state.token);
  }

  function setSession(token, username) {
    state.token = token;
    state.username = username;
    localStorage.setItem('rta_token', token);
    localStorage.setItem('rta_username', username);
    renderAuthStatus();
    showApp();
  }

  async function clearSession() {
    if (state.firebaseMode && window.RealtimeFirebase) {
      try {
        await window.RealtimeFirebase.signOutUser();
      } catch (err) {
        toast(err.message || 'Sign out failed', 'error');
        return;
      }
      state.uid = null;
      state.username = null;
      state.token = null;
      state.activeTab = 'leaderboard';
      renderAuthStatus();
      showApp();
      toast('Signed out', 'info');
      return;
    }
    state.token = null;
    state.username = null;
    localStorage.removeItem('rta_token');
    localStorage.removeItem('rta_username');
    state.activeTab = 'leaderboard';
    renderAuthStatus();
    showApp();
  }

  function renderAuthStatus() {
    const el = $('#authStatus');
    if (isLoggedIn()) {
      el.innerHTML = `<span class="who">Playing as <strong>${escapeHtml(state.username || 'player')}</strong></span><button id="logoutBtn" class="ghost-btn" type="button">Log out</button>`;
      $('#logoutBtn').addEventListener('click', clearSession);
    } else {
      el.innerHTML = `<button id="loginLinkBtn" class="ghost-btn" type="button">${state.firebaseMode ? 'Sign in' : 'Log in'}</button>`;
      $('#loginLinkBtn').addEventListener('click', () => {
        state.activeTab = 'play';
        showApp();
      });
    }
  }

  async function handleGoogleSignIn() {
    if (!window.RealtimeFirebase) return;
    const btn = $('#googleSignInBtn');
    const note = $('#firebaseAuthNote');
    note.textContent = '';
    btn.disabled = true;
    try {
      const user = await window.RealtimeFirebase.signInWithGoogle();
      state.uid = user.uid;
      state.username = user.username;
      state.token = 'firebase';
      renderAuthStatus();
      showApp();
      toast(`Welcome, ${user.username}!`, 'success');
    } catch (err) {
      const code = err && err.code ? String(err.code) : '';
      const msg = err && err.message ? String(err.message) : 'Sign-in failed';
      if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        note.textContent = `Add "${location.hostname}" under Firebase Console → Authentication → Settings → Authorized domains to enable Google Sign-In here.`;
      } else if (code === 'auth/popup-closed-by-user') {
        note.textContent = 'Sign-in popup closed. Click Continue with Google to try again.';
      } else {
        note.textContent = msg;
      }
    } finally {
      btn.disabled = false;
    }
  }

  async function handleLogin(e) {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.target);
    const username = form.username.value.trim();
    const password = form.password.value;
    $('#loginNote').textContent = '';
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      setSession(data.token, data.user.username);
      toast(`Welcome back, ${data.user.username}!`, 'success');
      form.reset();
    } catch (err) {
      $('#loginNote').textContent = err.message;
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    const form = /** @type {HTMLFormElement} */ (e.target);
    const username = form.username.value.trim();
    const password = form.password.value;
    $('#registerNote').textContent = '';
    try {
      const data = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) });
      setSession(data.token, data.user.username);
      toast(`Account created — welcome, ${data.user.username}!`, 'success');
      form.reset();
    } catch (err) {
      $('#registerNote').textContent = err.message;
    }
  }

  function wireAuthForms() {
    $('#googleSignInBtn').addEventListener('click', handleGoogleSignIn);
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#registerForm').addEventListener('submit', handleRegister);
    $$('.auth-switch-btn').forEach((btn) => btn.addEventListener('click', () => {
      const mode = btn.dataset.auth;
      $$('.auth-switch-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      $('#loginForm').hidden = mode !== 'login';
      $('#registerForm').hidden = mode !== 'register';
    }));
  }

  // ---------- tabs / layout ----------
  function showApp() {
    const guestTabs = new Set(['leaderboard', 'reports']);
    const needsAuth = !isLoggedIn() && !guestTabs.has(state.activeTab);

    if ((needsAuth || state.activeTab !== 'leaderboard') && state.fbUnsub) {
      state.fbUnsub();
      state.fbUnsub = null;
    }

    $('#authPanel').hidden = !needsAuth;
    for (const tab of ['play', 'leaderboard', 'stats', 'reports']) {
      $(`#${tab}Tab`).hidden = needsAuth || state.activeTab !== tab;
    }
    $$('.tab').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.tab === state.activeTab));

    if (!needsAuth) onTabShown(state.activeTab);
  }

  function onTabShown(tab) {
    if (tab === 'play') renderGameGrid();
    if (tab === 'leaderboard') loadLeaderboard();
    if (tab === 'stats') loadStats();
    if (tab === 'reports') loadReports();
  }

  function wireTabs() {
    $$('.tab').forEach((btn) => btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (!isLoggedIn() && (tab === 'play' || tab === 'stats')) {
        toast('Log in to access this tab', 'info');
      }
      state.activeTab = tab;
      showApp();
    }));
  }

  // ---------- game modal shell ----------
  let activeCleanup = null;

  const GAME_RENDERERS = {
    reaction_time: renderReactionGame,
    click_speed: renderClickSpeedGame,
    quick_math: renderQuickMathGame,
    aim_trainer: renderAimTrainerGame,
    memory_sequence: renderMemoryGridGame,
    typing_sprint: renderTypingSprintGame,
    stroop_rush: renderStroopRushGame,
    number_rush: renderNumberRushGame,
    dodge_arena: renderDodgeArenaGame,
  };

  function openGameModal(gameId) {
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    state.modalSession += 1;
    const session = state.modalSession;
    $('#gameModal').hidden = false;
    const renderer = GAME_RENDERERS[gameId];
    activeCleanup = renderer ? renderer($('#gameModalBody'), session) || null : null;
  }

  function closeGameModal() {
    state.modalSession += 1;
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    $('#gameModal').hidden = true;
    $('#gameModalBody').innerHTML = '';
  }

  function wireModal() {
    $('#closeModal').addEventListener('click', closeGameModal);
    $('#gameModal').addEventListener('click', (e) => {
      if (e.target.id === 'gameModal') closeGameModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#gameModal').hidden) closeGameModal();
    });
  }

  async function finishGame(gameId, rawScore, displayText, session) {
    if (session !== state.modalSession) return;
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    const body = $('#gameModalBody');
    body.innerHTML = '<div class="result-block"><p>Submitting score...</p></div>';
    try {
      const result = await api('/api/scores', { method: 'POST', body: JSON.stringify({ game: gameId, score: rawScore }) });
      if (session !== state.modalSession) return;
      body.innerHTML = `
        <div class="result-block">
          <div class="headline">${escapeHtml(displayText)}</div>
          <p>${result.points} points</p>
          ${result.isNewBestAllTime ? '<div class="best-badge">New personal best!</div>' : ''}
          <div class="result-actions">
            <button class="primary" id="modalPlayAgain" type="button">Play again</button>
            <button class="ghost-btn" id="modalDone" type="button">Done</button>
          </div>
        </div>`;
      $('#modalPlayAgain').addEventListener('click', () => openGameModal(gameId));
      $('#modalDone').addEventListener('click', closeGameModal);
      toast('Score submitted!', 'success');
      if (state.activeTab === 'play') renderGameGrid();
    } catch (err) {
      if (session !== state.modalSession) return;
      body.innerHTML = `
        <div class="result-block">
          <p>Could not submit score: ${escapeHtml(err.message)}</p>
          <div class="result-actions">
            <button class="primary" id="modalDone" type="button">Close</button>
          </div>
        </div>`;
      $('#modalDone').addEventListener('click', closeGameModal);
    }
  }

  // ---------- game 1: reaction time ----------
  function renderReactionGame(container, session) {
    let phase = 'idle'; // idle -> waiting -> go -> done
    let timeoutId = null;
    let goAt = 0;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Reaction Time</h3>
        <p class="instructions">Click the box (or press Space) when it turns green as fast as you can.</p>
        <div class="reaction-box" id="reactionBox" role="button" tabindex="0">Click here or Start to begin</div>
        <button class="primary" id="reactionStart" type="button">Start</button>
      </div>`;
    const box = container.querySelector('#reactionBox');
    const startBtn = container.querySelector('#reactionStart');

    function startRound() {
      if (phase === 'waiting' || phase === 'go') return;
      phase = 'waiting';
      box.className = 'reaction-box wait';
      box.textContent = 'Wait for green...';
      startBtn.hidden = true;
      const delay = 1000 + Math.random() * 2600;
      timeoutId = setTimeout(() => {
        phase = 'go';
        goAt = performance.now();
        box.className = 'reaction-box go';
        box.textContent = 'Click now!';
      }, delay);
    }

    function triggerReaction() {
      if (phase === 'idle') {
        startRound();
      } else if (phase === 'waiting') {
        clearTimeout(timeoutId);
        box.className = 'reaction-box';
        box.textContent = 'Too soon — click to retry';
        startBtn.hidden = false;
        phase = 'idle';
      } else if (phase === 'go') {
        const elapsed = Math.max(1, Math.round(performance.now() - goAt));
        phase = 'done';
        finishGame('reaction_time', elapsed, `${elapsed} ms`, session);
      }
    }

    const onKeyDown = (e) => {
      if (e.code === 'Space') {
        e.preventDefault();
        triggerReaction();
      }
    };

    startBtn.addEventListener('click', startRound);
    box.addEventListener('click', triggerReaction);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- game 2: click speed ----------
  function renderClickSpeedGame(container, session) {
    let clicks = 0;
    let started = false;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Click Speed</h3>
        <p class="instructions">Click the button as many times as you can in 5 seconds.</p>
        <div class="big-count" id="clickCount">0</div>
        <div class="timer-readout" id="clickTimer">5.0s</div>
        <button class="click-target" id="clickTarget" type="button">Click me!</button>
      </div>`;
    const countEl = container.querySelector('#clickCount');
    const timerEl = container.querySelector('#clickTimer');
    const target = container.querySelector('#clickTarget');

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      if (remaining <= 0) {
        target.disabled = true;
        finishGame('click_speed', clicks, `${clicks} clicks`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    target.addEventListener('click', () => {
      if (target.disabled) return;
      clicks += 1;
      countEl.textContent = String(clicks);
      if (!started) {
        started = true;
        endTime = performance.now() + 5000;
        rafId = requestAnimationFrame(tick);
      }
    });

    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- game 3: quick math sprint ----------
  function renderQuickMathGame(container, session) {
    let correct = 0;
    let current = null;
    let locked = false;
    const endTime = performance.now() + 30000;
    let rafId = null;
    let nextTimer = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Quick Math Sprint</h3>
        <p class="instructions">Solve as many as you can in 30 seconds. Keys 1–4 also work.</p>
        <div class="timer-readout" id="mathTimer">30.0s</div>
        <div class="math-question" id="mathQuestion"></div>
        <div class="math-answers" id="mathAnswers"></div>
        <p class="hint">Correct so far: <strong id="mathCorrect">0</strong></p>
      </div>`;
    const timerEl = container.querySelector('#mathTimer');
    const qEl = container.querySelector('#mathQuestion');
    const answersEl = container.querySelector('#mathAnswers');
    const correctEl = container.querySelector('#mathCorrect');

    function handleChoice(btn, value) {
      if (locked) return;
      locked = true;
      if (value === current) {
        correct += 1;
        correctEl.textContent = String(correct);
        btn.classList.add('is-right');
      } else {
        btn.classList.add('is-wrong');
      }
      nextTimer = setTimeout(() => {
        locked = false;
        nextQuestion();
      }, 110);
    }

    function nextQuestion() {
      const a = 1 + Math.floor(Math.random() * 12);
      const b = 1 + Math.floor(Math.random() * 12);
      const ops = ['+', '-', '\u00d7'];
      const op = ops[Math.floor(Math.random() * ops.length)];
      const answer = op === '+' ? a + b : op === '-' ? a - b : a * b;
      current = answer;
      qEl.textContent = `${a} ${op} ${b}`;

      const options = new Set([answer]);
      let guard = 0;
      while (options.size < 4 && guard < 50) {
        guard += 1;
        const offset = Math.floor(Math.random() * 9) - 4;
        options.add(answer + (offset === 0 ? 5 : offset));
      }
      const shuffled = shuffleArray(Array.from(options));
      answersEl.innerHTML = '';
      shuffled.forEach((value) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = String(value);
        btn.addEventListener('click', () => handleChoice(btn, value));
        answersEl.appendChild(btn);
      });
    }

    const onKeyDown = (e) => {
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < 4) {
        const btns = answersEl.querySelectorAll('button');
        if (btns[idx]) btns[idx].click();
      }
    };

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      if (remaining <= 0) {
        answersEl.innerHTML = '';
        qEl.textContent = "Time's up!";
        finishGame('quick_math', correct, `${correct} correct`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    document.addEventListener('keydown', onKeyDown);
    nextQuestion();
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (nextTimer) clearTimeout(nextTimer);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- game 4: aim trainer ----------
  function renderAimTrainerGame(container, session) {
    let hits = 0;
    let shots = 0;
    let started = false;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Aim Trainer</h3>
        <p class="instructions">Hit as many targets as you can in 15 seconds. Timer starts on your first hit.</p>
        <div class="aim-hud">
          <span>Hits: <strong id="aimHits">0</strong></span>
          <span id="aimTimer">15.0s</span>
          <span>Acc: <strong id="aimAcc">100%</strong></span>
        </div>
        <div class="aim-arena" id="aimArena"></div>
      </div>`;

    const hitsEl = container.querySelector('#aimHits');
    const timerEl = container.querySelector('#aimTimer');
    const accEl = container.querySelector('#aimAcc');
    const arena = container.querySelector('#aimArena');

    function updateAccuracy() {
      const acc = shots === 0 ? 100 : Math.round((hits / shots) * 100);
      accEl.textContent = `${acc}%`;
    }

    function spawnTarget() {
      arena.innerHTML = '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aim-target';
      btn.setAttribute('aria-label', 'Target');
      const xPct = 12 + Math.random() * 76;
      const yPct = 16 + Math.random() * 68;
      btn.style.left = `${xPct}%`;
      btn.style.top = `${yPct}%`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!started) {
          started = true;
          endTime = performance.now() + 15000;
          rafId = requestAnimationFrame(tick);
        }
        hits += 1;
        shots += 1;
        hitsEl.textContent = String(hits);
        updateAccuracy();
        spawnTarget();
      });
      arena.appendChild(btn);
    }

    arena.addEventListener('click', () => {
      if (!started) return;
      shots += 1;
      updateAccuracy();
    });

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      if (remaining <= 0) {
        arena.innerHTML = '';
        finishGame('aim_trainer', hits, `${hits} hits`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    spawnTarget();
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- game 5: memory grid ----------
  function renderMemoryGridGame(container, session) {
    let sequence = [];
    let userStep = 0;
    let completedLevel = 0;
    let acceptingInput = false;
    const timers = [];

    container.innerHTML = `
      <div class="game-stage">
        <h3>Memory Grid</h3>
        <p class="instructions">Watch the glowing sequence, then repeat it. One wrong tile ends the run.</p>
        <div class="timer-readout" id="memStatus">Level 1 — Watch carefully</div>
        <div class="memory-grid" id="memGrid"></div>
      </div>`;

    const statusEl = container.querySelector('#memStatus');
    const grid = container.querySelector('#memGrid');
    const cells = [];

    for (let i = 0; i < 9; i += 1) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'memory-cell';
      cell.setAttribute('aria-label', `Tile ${i + 1}`);
      cell.addEventListener('click', () => handleCellClick(i));
      grid.appendChild(cell);
      cells.push(cell);
    }

    function schedule(fn, ms) {
      const id = setTimeout(fn, ms);
      timers.push(id);
      return id;
    }

    function setCellsDisabled(disabled) {
      cells.forEach((c) => { c.disabled = disabled; });
    }

    function playNextRound() {
      acceptingInput = false;
      setCellsDisabled(true);
      userStep = 0;
      sequence.push(Math.floor(Math.random() * 9));
      statusEl.textContent = `Level ${sequence.length} — Watch carefully`;

      sequence.forEach((cellIdx, stepIdx) => {
        const startAt = 450 + stepIdx * 540;
        schedule(() => {
          cells[cellIdx].classList.add('is-lit');
          schedule(() => cells[cellIdx].classList.remove('is-lit'), 320);
        }, startAt);
      });

      schedule(() => {
        acceptingInput = true;
        setCellsDisabled(false);
        statusEl.textContent = `Level ${sequence.length} — Your turn (${sequence.length})`;
      }, 450 + sequence.length * 540 + 120);
    }

    function handleCellClick(idx) {
      if (!acceptingInput) return;
      if (idx === sequence[userStep]) {
        cells[idx].classList.add('is-lit');
        schedule(() => cells[idx].classList.remove('is-lit'), 180);
        userStep += 1;
        if (userStep === sequence.length) {
          completedLevel = sequence.length;
          acceptingInput = false;
          setCellsDisabled(true);
          statusEl.textContent = `Level ${completedLevel} cleared!`;
          schedule(playNextRound, 550);
        }
      } else {
        acceptingInput = false;
        setCellsDisabled(true);
        cells[idx].classList.add('is-wrong');
        statusEl.textContent = `Missed on level ${sequence.length}`;
        schedule(() => {
          finishGame('memory_sequence', completedLevel, `Level ${completedLevel}`, session);
        }, 450);
      }
    }

    playNextRound();
    return () => { timers.forEach(clearTimeout); };
  }

  // ---------- game 6: typing sprint ----------
  function renderTypingSprintGame(container, session) {
    const PHRASES = [
      'fast servers keep rankings fresh',
      'sorted sets track every high score',
      'clean code ships faster every sprint',
      'practice sharpens reaction and speed',
      'real time updates keep players focused',
      'build small tools that work reliably',
      'stay calm and hit every single key',
    ];
    const deck = shuffleArray(PHRASES);
    let deckIdx = 0;
    let phrase = deck[deckIdx];
    let totalCorrectChars = 0;
    let totalTypedChars = 0;
    let started = false;
    let startTime = 0;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Typing Sprint</h3>
        <p class="instructions">Type each phrase accurately for 20 seconds. Timer starts on your first keystroke.</p>
        <div class="typing-hud">
          <span>WPM: <strong id="typeWpm">0</strong></span>
          <span id="typeTimer">20.0s</span>
          <span>Acc: <strong id="typeAcc">100%</strong></span>
        </div>
        <div class="typing-prompt" id="typePrompt"></div>
        <input class="typing-input" id="typeInput" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Start typing here..." />
      </div>`;

    const wpmEl = container.querySelector('#typeWpm');
    const timerEl = container.querySelector('#typeTimer');
    const accEl = container.querySelector('#typeAcc');
    const promptEl = container.querySelector('#typePrompt');
    const input = /** @type {HTMLInputElement} */ (container.querySelector('#typeInput'));

    function computeStats(currentTyped) {
      let curCorrect = 0;
      for (let i = 0; i < currentTyped.length && i < phrase.length; i += 1) {
        if (currentTyped[i] === phrase[i]) curCorrect += 1;
      }
      const correctTotal = totalCorrectChars + curCorrect;
      const typedTotal = totalTypedChars + currentTyped.length;
      const elapsedMin = started ? Math.max((performance.now() - startTime) / 60000, 1 / 60) : 1 / 60;
      const wpm = started ? Math.round((correctTotal / 5) / elapsedMin) : 0;
      const acc = typedTotal === 0 ? 100 : Math.round((correctTotal / typedTotal) * 100);
      return { wpm, acc };
    }

    function renderPrompt(typed) {
      let html = '';
      for (let i = 0; i < phrase.length; i += 1) {
        const ch = escapeHtml(phrase[i]);
        if (i < typed.length) {
          html += `<span class="${typed[i] === phrase[i] ? 'ch-ok' : 'ch-bad'}">${ch}</span>`;
        } else if (i === typed.length) {
          html += `<span class="ch-cur">${ch}</span>`;
        } else {
          html += `<span class="ch-rest">${ch}</span>`;
        }
      }
      promptEl.innerHTML = html;
      const stats = computeStats(typed);
      wpmEl.textContent = String(stats.wpm);
      accEl.textContent = `${stats.acc}%`;
    }

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      const stats = computeStats(input.value);
      wpmEl.textContent = String(stats.wpm);
      if (remaining <= 0) {
        input.disabled = true;
        finishGame('typing_sprint', stats.wpm, `${stats.wpm} WPM`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    input.addEventListener('input', () => {
      if (!started) {
        started = true;
        startTime = performance.now();
        endTime = startTime + 20000;
        rafId = requestAnimationFrame(tick);
      }
      const val = input.value;
      if (val === phrase) {
        totalCorrectChars += phrase.length;
        totalTypedChars += phrase.length;
        deckIdx = (deckIdx + 1) % deck.length;
        phrase = deck[deckIdx];
        input.value = '';
        renderPrompt('');
        return;
      }
      renderPrompt(val);
    });

    renderPrompt('');
    setTimeout(() => input.focus(), 40);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- game 7: color clash (stroop reflex) ----------
  function renderStroopRushGame(container, session) {
    const COLORS = [
      { name: 'RED', hex: '#ef6461' },
      { name: 'TEAL', hex: '#2fbfa4' },
      { name: 'GOLD', hex: '#f2b134' },
      { name: 'BLUE', hex: '#58a6ff' },
    ];
    let score = 0;
    let streak = 0;
    let targetColor = COLORS[0];
    let started = false;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Color Clash</h3>
        <p class="instructions">Pick the <strong>INK COLOR</strong> of the word — ignore what the word says! Wrong hits cost 1 point.</p>
        <div class="aim-hud">
          <span>Score: <strong id="stroopScore">0</strong></span>
          <span id="stroopTimer">25.0s</span>
          <span>Streak: <strong id="stroopStreak">0</strong></span>
        </div>
        <div class="stroop-word" id="stroopWord">READY</div>
        <div class="stroop-options" id="stroopOptions"></div>
      </div>`;

    const scoreEl = container.querySelector('#stroopScore');
    const timerEl = container.querySelector('#stroopTimer');
    const streakEl = container.querySelector('#stroopStreak');
    const wordEl = container.querySelector('#stroopWord');
    const optsEl = container.querySelector('#stroopOptions');

    function nextRound() {
      const wordItem = COLORS[Math.floor(Math.random() * COLORS.length)];
      const others = COLORS.filter((c) => c.name !== wordItem.name);
      targetColor = Math.random() < 0.8 ? others[Math.floor(Math.random() * others.length)] : wordItem;
      wordEl.textContent = wordItem.name;
      wordEl.style.color = targetColor.hex;

      const shuffled = shuffleArray(COLORS);
      optsEl.innerHTML = '';
      for (const c of shuffled) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stroop-btn';
        btn.textContent = c.name;
        btn.addEventListener('click', () => {
          if (!started) {
            started = true;
            endTime = performance.now() + 25000;
            rafId = requestAnimationFrame(tick);
          }
          if (c.name === targetColor.name) {
            streak += 1;
            score += streak >= 5 ? 2 : 1;
          } else {
            streak = 0;
            score = Math.max(0, score - 1);
            btn.classList.add('is-wrong');
          }
          scoreEl.textContent = String(score);
          streakEl.textContent = String(streak);
          nextRound();
        });
        optsEl.appendChild(btn);
      }
    }

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      if (remaining <= 0) {
        optsEl.innerHTML = '';
        finishGame('stroop_rush', score, `${score} hits`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    nextRound();
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- game 8: 1-to-25 grid (schulte speedrun) ----------
  function renderNumberRushGame(container, session) {
    const nums = shuffleArray(Array.from({ length: 25 }, (_, i) => i + 1));
    let nextNum = 1;
    let started = false;
    let startTime = 0;
    let rafId = null;
    let done = false;

    container.innerHTML = `
      <div class="game-stage">
        <h3>1-to-25 Grid</h3>
        <p class="instructions">Tap numbers <strong>1 through 25</strong> in order as fast as possible. Timer starts on 1.</p>
        <div class="aim-hud">
          <span>Next: <strong id="rushNext">1</strong></span>
          <span id="rushTimer">0.00s</span>
          <span>25 total</span>
        </div>
        <div class="rush-grid" id="rushGrid"></div>
      </div>`;

    const nextEl = container.querySelector('#rushNext');
    const timerEl = container.querySelector('#rushTimer');
    const grid = container.querySelector('#rushGrid');

    function tick() {
      if (done) return;
      const elapsed = performance.now() - startTime;
      timerEl.textContent = `${(elapsed / 1000).toFixed(2)}s`;
      rafId = requestAnimationFrame(tick);
    }

    for (const n of nums) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'rush-cell';
      cell.textContent = String(n);
      cell.addEventListener('click', () => {
        if (done || cell.disabled) return;
        if (n === nextNum) {
          if (!started && n === 1) {
            started = true;
            startTime = performance.now();
            rafId = requestAnimationFrame(tick);
          }
          cell.classList.add('is-done');
          cell.disabled = true;
          nextNum += 1;
          if (nextNum > 25) {
            done = true;
            if (rafId) cancelAnimationFrame(rafId);
            const elapsedMs = Math.max(2000, Math.round(performance.now() - startTime));
            finishGame('number_rush', elapsedMs, `${(elapsedMs / 1000).toFixed(2)}s`, session);
          } else {
            nextEl.textContent = String(nextNum);
          }
        } else {
          cell.classList.add('is-wrong');
          setTimeout(() => cell.classList.remove('is-wrong'), 180);
        }
      });
      grid.appendChild(cell);
    }

    return () => {
      done = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }

  // ---------- game 9: orbital dodge (canvas survival) ----------
  function renderDodgeArenaGame(container, session) {
    container.innerHTML = `
      <div class="game-stage">
        <h3>Orbital Dodge</h3>
        <p class="instructions">Steer with mouse, touch, or WASD/Arrows. Dodge red hazards and grab gold orbs (+20).</p>
        <div class="aim-hud">
          <span>Score: <strong id="dodgeScore">0</strong></span>
          <span id="dodgeTime">0.0s</span>
          <span>Orbs: <strong id="dodgeOrbs">0</strong></span>
        </div>
        <canvas class="dodge-canvas" id="dodgeCanvas" width="380" height="260"></canvas>
      </div>`;

    const scoreEl = container.querySelector('#dodgeScore');
    const timeEl = container.querySelector('#dodgeTime');
    const orbsEl = container.querySelector('#dodgeOrbs');
    const canvas = /** @type {HTMLCanvasElement} */ (container.querySelector('#dodgeCanvas'));
    const ctx = canvas.getContext('2d');

    const W = canvas.width;
    const H = canvas.height;
    const player = { x: W / 2, y: H / 2, r: 10, targetX: W / 2, targetY: H / 2 };
    const keys = new Set();
    let pointerActive = false;

    const hazards = [];
    function spawnHazard(minSpeed) {
      const side = Math.floor(Math.random() * 4);
      let x = 0; let y = 0;
      if (side === 0) { x = Math.random() * W; y = -12; }
      else if (side === 1) { x = W + 12; y = Math.random() * H; }
      else if (side === 2) { x = Math.random() * W; y = H + 12; }
      else { x = -12; y = Math.random() * H; }
      const angle = Math.atan2(player.y - y, player.x - x) + (Math.random() - 0.5) * 0.55;
      const speed = minSpeed + Math.random() * 65;
      hazards.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, r: 8 + Math.random() * 4 });
    }

    let orb = { x: 60 + Math.random() * (W - 120), y: 50 + Math.random() * (H - 100), r: 8 };
    let bonusPts = 0;
    let orbsCollected = 0;
    const startAt = performance.now();
    let lastAt = startAt;
    let nextSpawnAt = 1.2;
    let rafId = null;
    let finished = false;

    spawnHazard(95);
    spawnHazard(105);
    spawnHazard(115);

    const setPointer = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      player.targetX = ((clientX - rect.left) / rect.width) * W;
      player.targetY = ((clientY - rect.top) / rect.height) * H;
      pointerActive = true;
    };

    const onPointerDown = (e) => { setPointer(e.clientX, e.clientY); };
    const onPointerMove = (e) => {
      if (e.pointerType === 'mouse' || e.buttons > 0) setPointer(e.clientX, e.clientY);
    };
    const onTouchMove = (e) => {
      if (e.touches[0]) {
        e.preventDefault();
        setPointer(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onKeyDown = (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
        e.preventDefault();
        pointerActive = false;
        keys.add(e.code);
      }
    };
    const onKeyUp = (e) => { keys.delete(e.code); };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);

    function step(now) {
      if (finished) return;
      const dt = Math.min(0.05, (now - lastAt) / 1000);
      lastAt = now;
      const elapsedSec = (now - startAt) / 1000;

      if (pointerActive) {
        player.x += (player.targetX - player.x) * Math.min(1, dt * 15);
        player.y += (player.targetY - player.y) * Math.min(1, dt * 15);
      } else {
        const moveSpeed = 220;
        let dx = 0; let dy = 0;
        if (keys.has('ArrowLeft') || keys.has('KeyA')) dx -= 1;
        if (keys.has('ArrowRight') || keys.has('KeyD')) dx += 1;
        if (keys.has('ArrowUp') || keys.has('KeyW')) dy -= 1;
        if (keys.has('ArrowDown') || keys.has('KeyS')) dy += 1;
        if (dx !== 0 || dy !== 0) {
          const len = Math.hypot(dx, dy);
          player.x += (dx / len) * moveSpeed * dt;
          player.y += (dy / len) * moveSpeed * dt;
        }
      }
      player.x = Math.max(player.r, Math.min(W - player.r, player.x));
      player.y = Math.max(player.r, Math.min(H - player.r, player.y));

      if (elapsedSec >= nextSpawnAt && hazards.length < 14) {
        spawnHazard(95 + elapsedSec * 4.5);
        nextSpawnAt += Math.max(1.1, 2.8 - elapsedSec * 0.04);
      }

      for (const h of hazards) {
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        if (h.x < h.r && h.vx < 0) h.vx *= -1;
        if (h.x > W - h.r && h.vx > 0) h.vx *= -1;
        if (h.y < h.r && h.vy < 0) h.vy *= -1;
        if (h.y > H - h.r && h.vy > 0) h.vy *= -1;

        if (Math.hypot(h.x - player.x, h.y - player.y) < h.r + player.r - 2) {
          finished = true;
          const finalScore = Math.min(3000, Math.round(elapsedSec * 10 + bonusPts));
          finishGame('dodge_arena', finalScore, `${finalScore} pts (${elapsedSec.toFixed(1)}s)`, session);
          return;
        }
      }

      if (Math.hypot(orb.x - player.x, orb.y - player.y) < orb.r + player.r + 3) {
        orbsCollected += 1;
        bonusPts += 20;
        orbsEl.textContent = String(orbsCollected);
        orb = { x: 28 + Math.random() * (W - 56), y: 28 + Math.random() * (H - 56), r: 8 };
      }

      const liveScore = Math.round(elapsedSec * 10 + bonusPts);
      scoreEl.textContent = String(liveScore);
      timeEl.textContent = `${elapsedSec.toFixed(1)}s`;

      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = '#242b4a';
      ctx.lineWidth = 1;
      for (let gx = 40; gx < W; gx += 40) {
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke();
      }
      for (let gy = 40; gy < H; gy += 40) {
        ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
      }

      ctx.fillStyle = '#f2b134';
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ef6461';
      for (const h of hazards) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = '#2fbfa4';
      ctx.beginPath();
      ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();

      rafId = requestAnimationFrame(step);
    }

    rafId = requestAnimationFrame(step);
    return () => {
      finished = true;
      if (rafId) cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
    };
  }

  // ---------- play tab: game grid ----------
  const GAME_META = {
    reaction_time: { accent: 'var(--coral)', blurb: 'How fast can you react once the signal turns green?' },
    click_speed: { accent: 'var(--teal)', blurb: 'Mash the target — most clicks in 5 seconds wins.' },
    quick_math: { accent: 'var(--gold)', blurb: 'Rapid arithmetic — solve as many as you can in 30 seconds.' },
    aim_trainer: { accent: 'var(--sky)', blurb: 'Snap onto moving targets for 15 seconds straight.' },
    memory_sequence: { accent: 'var(--violet)', blurb: 'Repeat an ever-longer tile pattern from memory.' },
    typing_sprint: { accent: 'var(--emerald)', blurb: 'Type clean phrases at top speed for 20 seconds.' },
    stroop_rush: { accent: 'var(--coral)', blurb: 'Match the ink color, not the word — 25s reflex clash.' },
    number_rush: { accent: 'var(--gold)', blurb: 'Tap numbers 1 to 25 in order as fast as possible.' },
    dodge_arena: { accent: 'var(--teal)', blurb: 'Survive bouncing hazards and collect gold energy orbs.' },
  };

  async function ensureGamesLoaded() {
    if (state.games.length === 0) {
      state.games = await api('/api/games');
    }
    return state.games;
  }

  async function renderGameGrid() {
    const grid = $('#gameGrid');
    grid.innerHTML = '<p class="hint">Loading games...</p>';
    try {
      const games = await ensureGamesLoaded();
      const bestMap = new Map();
      if (isLoggedIn()) {
        const ranks = await Promise.all(
          games.map((g) => api(`/api/rank/${encodeURIComponent(g.id)}?period=alltime`).then((r) => [g.id, r]).catch(() => [g.id, null]))
        );
        for (const [id, r] of ranks) bestMap.set(id, r);
      }
      grid.innerHTML = '';
      for (const game of games) {
        const meta = GAME_META[game.id] || {};
        const best = bestMap.get(game.id);
        const bestText = best && best.ranked
          ? `Best: ${best.rawFormatted || best.points} (${best.points} pts · #${best.rank})`
          : 'No personal best yet';
        const card = document.createElement('div');
        card.className = 'game-card';
        card.style.setProperty('--accent', meta.accent || 'var(--gold)');
        card.innerHTML = `
          <h3>${escapeHtml(game.label)}</h3>
          <p>${escapeHtml(meta.blurb || '')}</p>
          <div class="best">${escapeHtml(bestText)}</div>
          <button type="button">Play</button>`;
        card.querySelector('button').addEventListener('click', () => openGameModal(game.id));
        grid.appendChild(card);
      }
    } catch (err) {
      grid.innerHTML = `<p class="hint">Could not load games: ${escapeHtml(err.message)}</p>`;
    }
  }

  // ---------- shared ledger renderer ----------
  function renderLedger(container, entries, { flash = false } = {}) {
    if (!entries.length) {
      container.innerHTML = '<p class="ledger-empty">No scores yet for this period — be the first!</p>';
      return;
    }
    container.innerHTML = '';
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'ledger-row' + (flash ? ' flash' : '');
      row.dataset.rank = String(entry.rank);
      const isYou = state.uid
        ? entry.userId === state.uid
        : Boolean(state.username && entry.username === state.username);
      row.innerHTML = `
        <span class="ledger-rank">${entry.rank}</span>
        <span class="ledger-name">${escapeHtml(entry.username)}${isYou ? '<span class="you-tag">you</span>' : ''}</span>
        <span class="ledger-score">
          <span class="points">${entry.points} pts</span>
          ${entry.rawFormatted ? `<span class="raw">${escapeHtml(entry.rawFormatted)}</span>` : ''}
        </span>`;
      container.appendChild(row);
    }
    if (flash) {
      setTimeout(() => container.querySelectorAll('.ledger-row.flash').forEach((r) => r.classList.remove('flash')), 700);
    }
  }

  // ---------- leaderboard tab ----------
  function populateScopeOptions(games) {
    const select = $('#lbScope');
    if (select.options.length > 0) return;
    const optGlobal = document.createElement('option');
    optGlobal.value = 'global';
    optGlobal.textContent = 'Global (all games)';
    select.appendChild(optGlobal);
    for (const game of games) {
      const opt = document.createElement('option');
      opt.value = game.id;
      opt.textContent = game.label;
      select.appendChild(opt);
    }
  }

  async function updateRankBanner(scope, period) {
    const banner = $('#myLbRank');
    if (!isLoggedIn()) {
      banner.hidden = true;
      return;
    }
    try {
      const myRank = await api(`/api/rank/${encodeURIComponent(scope)}?period=${period}`);
      if (myRank.ranked) {
        const rawPart = myRank.rawFormatted ? ` · ${escapeHtml(myRank.rawFormatted)}` : '';
        banner.innerHTML = `<span>Your standing (${escapeHtml(period)})</span><strong>#${myRank.rank} of ${myRank.totalRanked} · ${myRank.points} pts${rawPart}</strong>`;
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    } catch {
      banner.hidden = true;
    }
  }

  async function loadLeaderboard(liveUpdate = false) {
    try {
      populateScopeOptions(await ensureGamesLoaded());
    } catch { /* ignore */ }
    const scope = $('#lbScope').value || 'global';
    const period = $('#lbPeriod').value;
    const table = $('#lbTable');
    const banner = $('#myLbRank');
    const liveEl = $('#lbLive');

    if (state.firebaseMode && window.RealtimeFirebase) {
      if (state.fbUnsub) {
        state.fbUnsub();
        state.fbUnsub = null;
      }
      table.innerHTML = '<p class="hint">Loading live standings...</p>';
      liveEl.textContent = 'Live Cloud Firestore updates active';
      liveEl.hidden = false;

      let firstSnapshot = true;
      state.fbUnsub = window.RealtimeFirebase.subscribeLeaderboard(
        scope,
        period,
        20,
        (snapshot) => {
          renderLedger(table, snapshot.entries, { flash: !firstSnapshot });
          firstSnapshot = false;
          void updateRankBanner(scope, period);
        },
        (err) => {
          table.innerHTML = `<p class="ledger-empty">Could not load live standings: ${escapeHtml(err.message)}</p>`;
          banner.hidden = true;
        }
      );
      return;
    }

    if (!liveUpdate) table.innerHTML = '<p class="hint">Loading...</p>';
    try {
      const snapshot = await api(`/api/leaderboard/${encodeURIComponent(scope)}?period=${period}&limit=20`);
      renderLedger(table, snapshot.entries, { flash: liveUpdate });
      liveEl.textContent = state.staticMode ? 'Live tab sync active (browser storage mode)' : 'Live SSE updates active';
      liveEl.hidden = false;
      await updateRankBanner(scope, period);
    } catch (err) {
      table.innerHTML = `<p class="ledger-empty">${escapeHtml(err.message)}</p>`;
      banner.hidden = true;
    }
  }

  function wireLeaderboardControls() {
    $('#lbScope').addEventListener('change', () => loadLeaderboard());
    $('#lbPeriod').addEventListener('change', () => loadLeaderboard());
  }

  // ---------- stats tab ----------
  async function loadStats() {
    const ranksEl = $('#myRanks');
    const historyEl = $('#myHistory');
    const handleForm = $('#handleForm');
    if (state.firebaseMode) {
      handleForm.hidden = false;
      $('#handleInput').value = state.username || '';
    } else {
      handleForm.hidden = true;
    }
    ranksEl.innerHTML = '<p class="hint">Loading...</p>';
    historyEl.innerHTML = '';
    try {
      const games = await ensureGamesLoaded();
      const scopes = [{ id: 'global', label: 'Global' }, ...games];
      const results = await Promise.all(
        scopes.map((s) => api(`/api/rank/${encodeURIComponent(s.id)}?period=alltime`).then((r) => Object.assign({}, r, { label: s.label })))
      );
      ranksEl.innerHTML = '';
      for (const r of results) {
        const card = document.createElement('div');
        card.className = 'rank-card';
        const subLine = r.ranked
          ? `${r.points} pts${r.rawFormatted ? ` · ${r.rawFormatted}` : ''}`
          : 'Unranked';
        card.innerHTML = `
          <div class="label">${escapeHtml(r.label)}</div>
          <div class="value">${r.ranked ? `#${r.rank} <span class="of">of ${r.totalRanked}</span>` : '\u2014'}</div>
          <div class="sub">${escapeHtml(subLine)}</div>`;
        ranksEl.appendChild(card);
      }

      const history = await api('/api/history?limit=15');
      if (!history.length) {
        historyEl.innerHTML = '<p class="ledger-empty">No scores submitted yet — play a game!</p>';
      } else {
        historyEl.innerHTML = '';
        for (const h of history) {
          const game = games.find((g) => g.id === h.game);
          const row = document.createElement('div');
          row.className = 'ledger-row';
          row.innerHTML = `
            <span class="ledger-rank">&#9670;</span>
            <span class="ledger-name">${escapeHtml(game ? game.label : h.game)}</span>
            <span class="ledger-score"><span class="points">${h.points} pts</span><span class="raw">${new Date(h.timestamp).toLocaleString()}</span></span>`;
          historyEl.appendChild(row);
        }
      }
    } catch (err) {
      ranksEl.innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
    }
  }

  // ---------- reports tab ----------
  async function loadReports() {
    const period = $('#repPeriod').value;
    const table = $('#repTable');
    table.innerHTML = '<p class="hint">Loading...</p>';
    try {
      const snapshot = await api(`/api/reports/top-players?period=${period}&limit=10`);
      renderLedger(table, snapshot.entries);
    } catch (err) {
      table.innerHTML = `<p class="ledger-empty">${escapeHtml(err.message)}</p>`;
    }
    loadReportHistory();
  }

  async function loadReportHistory() {
    const el = $('#repHistory');
    try {
      const history = await api('/api/reports/history?limit=10');
      if (!history.length) {
        el.innerHTML = '<p class="hint">No reports generated yet.</p>';
        return;
      }
      el.innerHTML = '';
      for (const report of history) {
        const details = document.createElement('details');
        details.className = 'report-item';
        const when = new Date(report.generatedAt).toLocaleString();
        details.innerHTML = `
          <summary><span>${when} \u2014 ${escapeHtml(report.period)}</span><span class="trigger-tag">${escapeHtml(report.trigger)}</span></summary>
          <div class="ledger"></div>`;
        renderLedger(details.querySelector('.ledger'), report.entries);
        el.appendChild(details);
      }
    } catch (err) {
      el.innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
    }
  }

  function wireReportsControls() {
    $('#repPeriod').addEventListener('change', loadReports);
    $('#genReport').addEventListener('click', async () => {
      if (state.firebaseMode && !isLoggedIn()) {
        toast('Sign in with Google to generate and archive a report', 'info');
        return;
      }
      try {
        const period = $('#repPeriod').value;
        await api('/api/reports/generate', { method: 'POST', body: JSON.stringify({ period }) });
        toast('Report generated', 'success');
        loadReports();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function wireStatsControls() {
    $('#handleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.firebaseMode || !window.RealtimeFirebase) return;
      const nextName = $('#handleInput').value.trim();
      try {
        const updated = await window.RealtimeFirebase.updateUsername(nextName);
        state.username = updated.username;
        renderAuthStatus();
        toast(`Handle updated to ${updated.username}`, 'success');
      } catch (err) {
        toast(err.message || 'Could not update handle', 'error');
      }
    });
  }

  // ---------- live updates ----------
  function connectLiveUpdates() {
    if (state.firebaseMode) return;
    if (state.staticMode) {
      if (typeof BroadcastChannel !== 'undefined' && !state.bc) {
        state.bc = new BroadcastChannel('rta_live');
        state.bc.onmessage = (ev) => {
          if (ev.data && ev.data.type === 'leaderboard-update' && state.activeTab === 'leaderboard') {
            loadLeaderboard(true);
          }
        };
      }
      window.addEventListener('storage', (e) => {
        if (e.key === STATIC_DB_KEY && state.activeTab === 'leaderboard') {
          loadLeaderboard(true);
        }
      });
      return;
    }

    if (state.es) return;
    state.es = new EventSource('./api/stream');
    state.es.addEventListener('leaderboard-update', () => {
      if (state.activeTab === 'leaderboard') loadLeaderboard(true);
    });
  }

  // ---------- environment detection & boot ----------
  async function detectBackend() {
    if (location.protocol === 'file:' || location.hostname.endsWith('.github.io')) {
      return false;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch('./api/health', { cache: 'no-store', signal: controller.signal });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) return false;
      const data = await res.json();
      return Boolean(data && data.status === 'ok');
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function boot() {
    if (window.RealtimeFirebase) {
      state.firebaseMode = true;
      $('#firebaseAuthWrap').hidden = false;
      $('#legacyAuthWrap').hidden = true;
      $('#authHint').textContent = 'Google Sign-In keeps your rank synced live across laptop, phone, and every browser.';

      wireAuthForms();
      wireTabs();
      wireModal();
      wireLeaderboardControls();
      wireReportsControls();
      wireStatsControls();

      let initialResolved = false;
      window.RealtimeFirebase.onAuthChange((fbUser) => {
        if (fbUser) {
          state.uid = fbUser.uid;
          state.username = fbUser.username;
          state.token = 'firebase';
        } else {
          state.uid = null;
          state.username = null;
          state.token = null;
        }
        renderAuthStatus();
        if (!initialResolved) {
          initialResolved = true;
          showApp();
        } else if (state.activeTab === 'leaderboard') {
          void updateRankBanner($('#lbScope').value || 'global', $('#lbPeriod').value);
        }
      });
      return;
    }

    const hasBackend = await detectBackend();
    state.staticMode = !hasBackend;
    $('#firebaseAuthWrap').hidden = true;
    $('#legacyAuthWrap').hidden = false;
    if (state.staticMode) {
      $('#authHint').textContent = 'Static browser mode — accounts and scores save locally and sync across open tabs.';
    } else {
      $('#authHint').textContent = 'No email needed — pick any username to start competing.';
    }

    if (state.token) {
      try {
        await api('/api/me');
      } catch {
        state.token = null;
        state.username = null;
        localStorage.removeItem('rta_token');
        localStorage.removeItem('rta_username');
      }
    }

    renderAuthStatus();
    wireAuthForms();
    wireTabs();
    wireModal();
    wireLeaderboardControls();
    wireReportsControls();
    wireStatsControls();
    connectLiveUpdates();
    showApp();
  }

  boot();
})();
