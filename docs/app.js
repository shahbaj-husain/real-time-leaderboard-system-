// @ts-check
(function () {
  'use strict';

  const state = {
    token: localStorage.getItem('rta_token') || null,
    uid: null,
    username: localStorage.getItem('rta_username') || null,
    authResolved: false,
    games: /** @type {Array<{id:string,label:string,unit:string,rawIsBetterWhen?:string}>} */ ([]),
    activeTab: 'leaderboard',
    activeCategory: 'all',
    soundEnabled: localStorage.getItem('rta_sound') !== '0',
    es: /** @type {EventSource|null} */ (null),
    bc: /** @type {BroadcastChannel|null} */ (null),
    fbUnsub: /** @type {(() => void)|null} */ (null),
    firebaseMode: false,
    staticMode: false,
    modalSession: 0,
    pendingLudoCode: null,
    rankCache: new Map(), // key -> { ts, data }
  };

  const RANK_CACHE_TTL_MS = 20000;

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

  // Persistent no-repeat shuffle bag so content never repeats until the full bank is played
  function createPersistentBag(storageKey, items) {
    function readOrder() {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((i) => typeof i === 'number' && i >= 0 && i < items.length)) {
            return parsed;
          }
        }
      } catch { /* ignore */ }
      return [];
    }
    function writeOrder(order) {
      try { localStorage.setItem(storageKey, JSON.stringify(order)); } catch { /* ignore */ }
    }
    return {
      next() {
        let order = readOrder();
        if (order.length === 0) {
          order = shuffleArray(Array.from({ length: items.length }, (_, i) => i));
        }
        const idx = order.shift();
        writeOrder(order);
        return items[idx];
      },
    };
  }

  function invalidateRankCache() {
    state.rankCache.clear();
  }

  async function fetchRankCached(scope, period = 'alltime') {
    const key = `${scope}|${period}|${state.uid || state.token || 'anon'}`;
    const hit = state.rankCache.get(key);
    if (hit && Date.now() - hit.ts < RANK_CACHE_TTL_MS) {
      return hit.data;
    }
    const data = await api(`/api/rank/${encodeURIComponent(scope)}?period=${period}`);
    state.rankCache.set(key, { ts: Date.now(), data });
    return data;
  }

  function shakeEl(el) {
    if (!el) return;
    el.classList.remove('is-shaking');
    void el.offsetWidth;
    el.classList.add('is-shaking');
  }

  // ---------- Subtle Web Audio Synth ----------
  let audioCtx = null;
  function getAudio() {
    if (!state.soundEnabled) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, dur = 0.08, type = 'sine', gainVal = 0.06, slideTo = null) {
    const ctx = getAudio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), now + dur);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    } catch { /* ignore */ }
  }

  const PENTATONIC = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99];
  const sfx = {
    tap: () => playTone(520, 0.045, 'triangle', 0.04, 420),
    pop: () => playTone(640, 0.065, 'sine', 0.055, 860),
    good: () => playTone(587.33, 0.09, 'triangle', 0.06, 783.99),
    bad: () => playTone(190, 0.16, 'sawtooth', 0.045, 115),
    chime: (i) => playTone(PENTATONIC[i % PENTATONIC.length], 0.22, 'sine', 0.07),
    go: () => playTone(880, 0.12, 'triangle', 0.06),
    win: () => {
      playTone(523.25, 0.12, 'triangle', 0.06);
      setTimeout(() => playTone(659.25, 0.12, 'triangle', 0.06), 70);
      setTimeout(() => playTone(783.99, 0.22, 'triangle', 0.065), 140);
    },
    over: () => {
      playTone(320, 0.12, 'triangle', 0.05, 220);
      setTimeout(() => playTone(210, 0.22, 'triangle', 0.05, 140), 90);
    },
    // Original tabletop-inspired synthesized sound effects
    ludoDiceRoll: () => {
      const ctx = getAudio();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        const hits = [0, 0.065, 0.125, 0.185, 0.255, 0.33, 0.41];
        hits.forEach((t, idx) => {
          const bufLen = Math.floor(ctx.sampleRate * 0.028);
          const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < bufLen; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / bufLen);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const filt = ctx.createBiquadFilter();
          filt.type = 'bandpass';
          filt.frequency.value = 1100 + (idx % 3) * 320 + Math.random() * 250;
          filt.Q.value = 2.6;
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.16 - idx * 0.012, now + t);
          gain.gain.exponentialRampToValueAtTime(0.001, now + t + 0.032);
          src.connect(filt);
          filt.connect(gain);
          gain.connect(ctx.destination);
          src.start(now + t);
        });
        setTimeout(() => playTone(590, 0.055, 'triangle', 0.026, 390), 490);
      } catch { /* ignore */ }
    },
    ludoHop: () => {
      // Crisp bubbly woody step pop matching Ludo King goti movement
      playTone(430, 0.055, 'sine', 0.095, 760);
      setTimeout(() => playTone(280, 0.035, 'triangle', 0.04, 180), 18);
    },
    ludoOut: () => {
      playTone(440, 0.07, 'triangle', 0.08, 660);
      setTimeout(() => playTone(660, 0.11, 'sine', 0.09, 880), 55);
    },
    ludoSix: () => {
      playTone(523.25, 0.09, 'triangle', 0.08);
      setTimeout(() => playTone(659.25, 0.09, 'triangle', 0.08), 75);
      setTimeout(() => playTone(783.99, 0.16, 'sine', 0.095), 150);
    },
    ludoSafe: () => {
      playTone(783.99, 0.14, 'sine', 0.07, 1046.5);
      setTimeout(() => playTone(1046.5, 0.18, 'sine', 0.05), 80);
    },
    ludoHome: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        setTimeout(() => playTone(f, i === 3 ? 0.28 : 0.11, 'triangle', 0.09), i * 70);
      });
    },
    ludoHammer: () => {
      // Short swing, warm impact, and a bright metal tick.
      const ctx = getAudio();
      if (!ctx) return;
      try {
        const now = ctx.currentTime;
        playTone(340, 0.19, 'sine', 0.028, 115);
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(145, now + 0.18);
        osc.frequency.exponentialRampToValueAtTime(42, now + 0.43);
        g.gain.setValueAtTime(0.25, now + 0.18);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.47);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + 0.18);
        osc.stop(now + 0.48);
        const len = Math.floor(ctx.sampleRate * 0.1);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < len; i += 1) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.8);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = 2200;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.16, now + 0.18);
        ng.gain.exponentialRampToValueAtTime(0.001, now + 0.31);
        src.connect(filt);
        filt.connect(ng);
        ng.connect(ctx.destination);
        src.start(now + 0.18);
        setTimeout(() => playTone(870, 0.07, 'triangle', 0.022, 510), 215);
      } catch { /* ignore */ }
    },
    ludoWin: () => {
      [523.25, 659.25, 783.99, 659.25, 1046.5].forEach((f, i) => {
        setTimeout(() => playTone(f, i === 4 ? 0.42 : 0.12, 'triangle', 0.095), i * 105);
      });
    },
  };

  function syncSoundUI() {
    const onIcon = $('#soundIconOn');
    const offIcon = $('#soundIconOff');
    const topBtn = $('#soundToggle');
    const modalBtn = $('#modalSoundToggle');
    if (onIcon) onIcon.hidden = !state.soundEnabled;
    if (offIcon) offIcon.hidden = state.soundEnabled;
    if (topBtn) topBtn.setAttribute('aria-pressed', String(state.soundEnabled));
    if (modalBtn) modalBtn.classList.toggle('is-muted', !state.soundEnabled);
  }

  function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    try { localStorage.setItem('rta_sound', state.soundEnabled ? '1' : '0'); } catch { /* ignore */ }
    syncSoundUI();
    if (state.soundEnabled) sfx.pop();
  }

  // ---------- Static / GitHub Pages Local Engine ----------
  const STATIC_DB_KEY = 'rta_static_db_v2';
  const STATIC_GAMES = {
    reaction_time: {
      id: 'reaction_time', label: 'Reaction Time', unit: 'ms (avg of 3)', rawIsBetterWhen: 'lower',
      minScore: 1, maxScore: 60000,
      toPoints: (ms) => Math.max(0, Math.round(1000 - ms)),
      formatRaw: (ms) => `${Math.round(ms)} ms`,
    },
    click_speed: {
      id: 'click_speed', label: 'Click Speed', unit: 'clicks / 5s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 250,
      toPoints: (clicks) => Math.round(clicks * 10),
      formatRaw: (clicks) => `${Math.round(clicks)} clicks`,
    },
    quick_math: {
      id: 'quick_math', label: 'Quick Math Sprint', unit: 'correct / 30s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 150,
      toPoints: (correct) => Math.round(correct * 20),
      formatRaw: (correct) => `${Math.round(correct)} correct`,
    },
    aim_trainer: {
      id: 'aim_trainer', label: 'Aim Trainer', unit: 'hits / 15s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 150,
      toPoints: (hits) => Math.round(hits * 25),
      formatRaw: (hits) => `${Math.round(hits)} hits`,
    },
    memory_sequence: {
      id: 'memory_sequence', label: 'Memory Grid', unit: 'level', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 50,
      toPoints: (level) => Math.round(level * 60),
      formatRaw: (level) => `Level ${Math.round(level)}`,
    },
    typing_sprint: {
      id: 'typing_sprint', label: 'Typing Sprint', unit: 'WPM', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 300,
      toPoints: (wpm) => Math.round(wpm * 8),
      formatRaw: (wpm) => `${Math.round(wpm)} WPM`,
    },
    stroop_rush: {
      id: 'stroop_rush', label: 'Color Clash', unit: 'score / 25s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 200,
      toPoints: (hits) => Math.round(hits * 18),
      formatRaw: (hits) => `${Math.round(hits)} hits`,
    },
    number_rush: {
      id: 'number_rush', label: '1-to-25 Grid', unit: 'ms', rawIsBetterWhen: 'lower',
      minScore: 2000, maxScore: 180000,
      toPoints: (ms) => Math.max(0, Math.round(1200 - ms / 25)),
      formatRaw: (ms) => `${(ms / 1000).toFixed(2)}s`,
    },
    dodge_arena: {
      id: 'dodge_arena', label: 'Orbital Dodge', unit: 'score', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 3000,
      toPoints: (score) => Math.min(5000, Math.round(score * 2)),
      formatRaw: (score) => `${Math.round(score)} pts`,
    },
    chroma_spot: {
      id: 'chroma_spot', label: 'Chroma Spot', unit: 'spots / 30s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 120,
      toPoints: (spots) => Math.min(5000, Math.round(spots * 45)),
      formatRaw: (spots) => `${Math.round(spots)} spots`,
    },
    word_dash: {
      id: 'word_dash', label: 'Word Dash', unit: 'words / 45s', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 80,
      toPoints: (words) => Math.min(5000, Math.round(words * 65)),
      formatRaw: (words) => `${Math.round(words)} words`,
    },
    vector_snake: {
      id: 'vector_snake', label: 'Vector Snake', unit: 'score', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 2500,
      toPoints: (score) => Math.min(5000, Math.round(score * 2)),
      formatRaw: (score) => `${Math.round(score)} pts`,
    },
    ludo_king: {
      id: 'ludo_king', label: 'Ludo King', unit: 'match pts', rawIsBetterWhen: 'higher',
      minScore: 0, maxScore: 500,
      toPoints: (score) => Math.min(5000, Math.round(score * 3)),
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
      try { return JSON.parse(raw); } catch { /* re-init */ }
    }
    const db = { users: [], sets: {}, rawScores: {}, history: [], reports: [] };
    const rivals = [
      { username: 'aria', scores: { reaction_time: 205, click_speed: 48, quick_math: 21, aim_trainer: 24, memory_sequence: 7, typing_sprint: 74, stroop_rush: 28, number_rush: 14200, dodge_arena: 340, chroma_spot: 19, word_dash: 11, vector_snake: 280, ludo_king: 380 } },
      { username: 'kael', scores: { reaction_time: 230, click_speed: 42, quick_math: 18, aim_trainer: 21, memory_sequence: 6, typing_sprint: 66, stroop_rush: 24, number_rush: 17100, dodge_arena: 275, chroma_spot: 15, word_dash: 9, vector_snake: 220, ludo_king: 315 } },
      { username: 'mira', scores: { reaction_time: 258, click_speed: 37, quick_math: 15, aim_trainer: 18, memory_sequence: 5, typing_sprint: 58, stroop_rush: 19, number_rush: 21400, dodge_arena: 210, chroma_spot: 12, word_dash: 7, vector_snake: 170, ludo_king: 260 } },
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
      db.history.push({ userId, username, game: gameId, raw: rawScore, rawFormatted: game.formatRaw(rawScore), points, timestamp: now.toISOString() });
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
      const period = body.period || 'daily';
      const snap = buildStaticLeaderboard(db, 'global', period, 10);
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

    if (pathname === '/api/games' && method === 'GET') return fb.listGames();
    if (pathname === '/api/scores' && method === 'POST') return fb.submitScore(body.game, Number(body.score));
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
    if (state.firebaseMode && window.RealtimeFirebase) return firebaseApi(path, options);
    if (state.staticMode) return staticApi(path, options);
    const cleanPath = path.startsWith('/') ? `.${path}` : path;
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    const res = await fetch(cleanPath, Object.assign({}, options, { headers }));
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (res.status === 401 && state.token) clearSession();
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

  // ---------- Auth ----------
  function isLoggedIn() {
    if (state.firebaseMode) return Boolean(state.uid);
    return Boolean(state.token);
  }

  function setSession(token, username) {
    state.token = token;
    state.username = username;
    invalidateRankCache();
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
      invalidateRankCache();
      state.activeTab = 'leaderboard';
      renderAuthStatus();
      showApp();
      toast('Signed out', 'info');
      return;
    }
    state.token = null;
    state.username = null;
    invalidateRankCache();
    localStorage.removeItem('rta_token');
    localStorage.removeItem('rta_username');
    state.activeTab = 'leaderboard';
    renderAuthStatus();
    showApp();
  }

  function renderAuthStatus() {
    const el = $('#authStatus');
    if (state.firebaseMode && !state.authResolved) {
      el.innerHTML = '<span class="auth-loading-pill">Syncing...</span>';
      return;
    }
    if (isLoggedIn()) {
      const name = state.username || 'player';
      const initial = name.replace(/[^a-zA-Z0-9]/g, '').charAt(0) || 'P';
      el.innerHTML = `
        <span class="player-chip" title="Signed in as ${escapeHtml(name)}">
          <span class="player-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
          <span class="player-name">${escapeHtml(name)}</span>
        </span>
        <button id="logoutBtn" class="ghost-btn" type="button">Log out</button>`;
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
      const changed = state.uid !== user.uid;
      state.uid = user.uid;
      state.username = user.username;
      state.token = 'firebase';
      state.authResolved = true;
      if (changed) invalidateRankCache();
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

  // ---------- Tabs / Layout ----------
  function showApp() {
    const guestTabs = new Set(['leaderboard', 'reports']);
    const waitingAuth = state.firebaseMode && !state.authResolved && !guestTabs.has(state.activeTab);
    const needsAuth = !isLoggedIn() && !guestTabs.has(state.activeTab) && !waitingAuth;

    if ((needsAuth || state.activeTab !== 'leaderboard') && state.fbUnsub) {
      state.fbUnsub();
      state.fbUnsub = null;
    }

    $('#authPanel').hidden = !needsAuth;
    for (const tab of ['play', 'leaderboard', 'stats', 'reports']) {
      $(`#${tab}Tab`).hidden = needsAuth || waitingAuth || state.activeTab !== tab;
    }
    $$('.tab').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.tab === state.activeTab));

    if (!needsAuth && !waitingAuth) onTabShown(state.activeTab);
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
      if (state.firebaseMode && !state.authResolved && (tab === 'play' || tab === 'stats')) {
        toast('Checking your Google session...', 'info');
      } else if (!isLoggedIn() && (tab === 'play' || tab === 'stats')) {
        toast('Sign in to access this tab', 'info');
      }
      state.activeTab = tab;
      showApp();
    }));

    $$('.filter-chip', $('#categoryFilters')).forEach((chip) => {
      chip.addEventListener('click', () => {
        state.activeCategory = chip.dataset.cat || 'all';
        $$('.filter-chip', $('#categoryFilters')).forEach((c) => c.classList.toggle('is-active', c === chip));
        renderGameGrid(true);
      });
    });
  }

  // ---------- Game Modal Shell ----------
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
    chroma_spot: renderChromaSpotGame,
    word_dash: renderWordDashGame,
    vector_snake: renderVectorSnakeGame,
    ludo_king: renderLudoKingGame,
  };

  function openGameModal(gameId) {
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    state.modalSession += 1;
    const session = state.modalSession;
    document.body.classList.add('modal-open');
    const card = $('.modal-card');
    if (card) card.classList.toggle('is-ludo', gameId === 'ludo_king');
    $('#gameModal').hidden = false;
    const renderer = GAME_RENDERERS[gameId];
    activeCleanup = renderer ? renderer($('#gameModalBody'), session) || null : null;
  }

  function closeGameModal() {
    state.modalSession += 1;
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    document.body.classList.remove('modal-open');
    const card = $('.modal-card');
    if (card) card.classList.remove('is-ludo');
    $('#gameModal').hidden = true;
    $('#gameModalBody').innerHTML = '';
  }

  function wireModal() {
    $('#closeModal').addEventListener('click', closeGameModal);
    $('#soundToggle').addEventListener('click', toggleSound);
    $('#modalSoundToggle').addEventListener('click', toggleSound);
    $('#gameModal').addEventListener('click', (e) => {
      if (e.target.id === 'gameModal') closeGameModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#gameModal').hidden) closeGameModal();
    });
  }

  function setupHiDpiCanvas(canvas, cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  async function finishGame(gameId, rawScore, displayText, session, extraNote = '') {
    if (session !== state.modalSession) return;
    if (activeCleanup) { activeCleanup(); activeCleanup = null; }
    const body = $('#gameModalBody');
    body.innerHTML = '<div class="result-block"><div class="result-kicker">Syncing score</div><p class="result-sub">Updating leaderboard...</p></div>';
    try {
      const result = await api('/api/scores', { method: 'POST', body: JSON.stringify({ game: gameId, score: rawScore }) });
      if (session !== state.modalSession) return;
      invalidateRankCache();
      if (result.isNewBestAllTime) sfx.win(); else sfx.over();
      const localNote = result.syncedLocally
        ? '<p class="result-local-note">Saved locally on this device. Publish the updated firestore.rules in Firebase Console to enable global sync for new games.</p>'
        : '';
      body.innerHTML = `
        <div class="result-block">
          <div class="result-kicker">${escapeHtml(GAME_META[gameId]?.label || 'Run Complete')}</div>
          <div class="headline">${escapeHtml(displayText)}</div>
          <p class="result-sub">${result.points} pts${extraNote ? ` · ${escapeHtml(extraNote)}` : ''}</p>
          ${result.isNewBestAllTime ? '<div class="best-badge">New personal best</div>' : ''}
          ${localNote}
          <div class="result-actions">
            <button class="primary" id="modalPlayAgain" type="button">Play again</button>
            <button class="ghost-btn" id="modalDone" type="button">Back to games</button>
          </div>
        </div>`;
      $('#modalPlayAgain').addEventListener('click', () => openGameModal(gameId));
      $('#modalDone').addEventListener('click', closeGameModal);
      toast(result.isNewBestAllTime ? 'New personal best!' : 'Score saved', 'success');
      if (state.activeTab === 'play') renderGameGrid(true);
    } catch (err) {
      if (session !== state.modalSession) return;
      body.innerHTML = `
        <div class="result-block">
          <div class="result-kicker">Submission error</div>
          <p class="result-sub">${escapeHtml(err.message)}</p>
          <div class="result-actions">
            <button class="primary" id="modalPlayAgain" type="button">Try again</button>
            <button class="ghost-btn" id="modalDone" type="button">Close</button>
          </div>
        </div>`;
      $('#modalPlayAgain').addEventListener('click', () => openGameModal(gameId));
      $('#modalDone').addEventListener('click', closeGameModal);
    }
  }

  // ---------- Game 1: Reaction Time (3-Round Average) ----------
  function renderReactionGame(container, session) {
    const ROUNDS = 3;
    let times = [];
    let phase = 'idle'; // idle -> waiting -> go -> between -> done
    let timeoutId = null;
    let goAt = 0;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Reaction Time</h3>
        <p class="instructions">Click the box (or press Space) the instant it turns green. Best consistency over <strong>3 rounds</strong> wins.</p>
        <div class="round-dots" id="rxRounds">
          <span class="round-chip" data-r="0">#1</span>
          <span class="round-chip" data-r="1">#2</span>
          <span class="round-chip" data-r="2">#3</span>
        </div>
        <div class="reaction-box" id="reactionBox" role="button" tabindex="0">Tap or press Space to start</div>
        <button class="primary" id="reactionStart" type="button">Start Round 1</button>
      </div>`;

    const box = container.querySelector('#reactionBox');
    const startBtn = container.querySelector('#reactionStart');

    function updateChips() {
      times.forEach((ms, i) => {
        const chip = container.querySelector(`.round-chip[data-r="${i}"]`);
        if (chip) {
          chip.textContent = `#${i + 1}: ${ms}ms`;
          chip.classList.add('is-done');
        }
      });
    }

    function startRound() {
      if (phase === 'waiting' || phase === 'go' || phase === 'done') return;
      phase = 'waiting';
      box.className = 'reaction-box wait';
      box.textContent = `Round ${times.length + 1} — Wait for green...`;
      startBtn.hidden = true;
      const delay = 1100 + Math.random() * 2700;
      timeoutId = setTimeout(() => {
        phase = 'go';
        goAt = performance.now();
        box.className = 'reaction-box go';
        box.textContent = 'TAP NOW!';
        sfx.go();
      }, delay);
    }

    function triggerReaction() {
      if (phase === 'idle' || phase === 'between') {
        startRound();
      } else if (phase === 'waiting') {
        clearTimeout(timeoutId);
        sfx.bad();
        shakeEl(box);
        box.className = 'reaction-box';
        box.textContent = 'Too soon! Tap to retry this round.';
        startBtn.textContent = `Retry Round ${times.length + 1}`;
        startBtn.hidden = false;
        phase = 'idle';
      } else if (phase === 'go') {
        const elapsed = Math.max(1, Math.round(performance.now() - goAt));
        sfx.pop();
        times.push(elapsed);
        updateChips();
        if (times.length >= ROUNDS) {
          phase = 'done';
          const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
          const best = Math.min(...times);
          finishGame('reaction_time', avg, `${avg} ms avg`, session, `Best round ${best} ms`);
        } else {
          phase = 'between';
          box.className = 'reaction-box';
          box.textContent = `${elapsed} ms! Tap for Round ${times.length + 1}.`;
          startBtn.textContent = `Start Round ${times.length + 1}`;
          startBtn.hidden = false;
        }
      }
    }

    const onKeyDown = (e) => {
      if (e.code === 'Space') {
        if (e.repeat) return;
        e.preventDefault();
        triggerReaction();
      }
    };

    startBtn.addEventListener('click', startRound);
    box.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      triggerReaction();
    });
    document.addEventListener('keydown', onKeyDown);

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- Game 2: Click Speed ----------
  function renderClickSpeedGame(container, session) {
    const DURATION = 5000;
    let clicks = 0;
    let started = false;
    let startAt = 0;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Click Speed</h3>
        <p class="instructions">Tap as fast as possible for 5 seconds. Timer begins on your first tap.</p>
        <div class="stage-hud">
          <span>CPS: <strong id="clickCps" class="accent-val">0.0</strong></span>
          <span id="clickTimer">5.0s</span>
          <span>Clicks: <strong id="clickCountSm">0</strong></span>
        </div>
        <div class="stage-progress"><span id="clickBar" style="width:100%"></span></div>
        <div class="big-count" id="clickCount">0</div>
        <button class="click-target" id="clickTarget" type="button">Tap to Start</button>
      </div>`;

    const countEl = container.querySelector('#clickCount');
    const countSmEl = container.querySelector('#clickCountSm');
    const cpsEl = container.querySelector('#clickCps');
    const timerEl = container.querySelector('#clickTimer');
    const barEl = container.querySelector('#clickBar');
    const target = container.querySelector('#clickTarget');

    function tick() {
      const now = performance.now();
      const remaining = Math.max(0, endTime - now);
      const elapsedSec = Math.max(0.25, (now - startAt) / 1000);
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      cpsEl.textContent = (clicks / elapsedSec).toFixed(1);
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        target.disabled = true;
        const avgCps = (clicks / 5).toFixed(1);
        finishGame('click_speed', clicks, `${clicks} clicks`, session, `${avgCps} CPS`);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    function spawnRipple(clientX, clientY) {
      const rect = target.getBoundingClientRect();
      const r = document.createElement('span');
      r.className = 'click-ripple';
      r.style.left = `${clientX ? clientX - rect.left : rect.width / 2}px`;
      r.style.top = `${clientY ? clientY - rect.top : rect.height / 2}px`;
      target.appendChild(r);
      setTimeout(() => r.remove(), 440);
    }

    target.addEventListener('pointerdown', (e) => {
      if (target.disabled || e.button > 0) return;
      e.preventDefault();
      clicks += 1;
      countEl.textContent = String(clicks);
      countSmEl.textContent = String(clicks);
      if (!started) {
        started = true;
        startAt = performance.now();
        endTime = startAt + DURATION;
        target.textContent = 'TAP FAST!';
        rafId = requestAnimationFrame(tick);
      }
      spawnRipple(e.clientX, e.clientY);
      if (clicks % 10 === 0) sfx.good(); else sfx.tap();
    });

    // Guard against holding Enter/Space triggering auto-repeat clicks
    target.addEventListener('keydown', (e) => {
      if ((e.code === 'Space' || e.code === 'Enter') && e.repeat) e.preventDefault();
    });

    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- Game 3: Quick Math Sprint (Multi-format, No Repeats) ----------
  function renderQuickMathGame(container, session) {
    const DURATION = 30000;
    let correct = 0;
    let attempts = 0;
    let streak = 0;
    let current = null;
    let locked = false;
    const recentSigs = [];
    const endTime = performance.now() + DURATION;
    let rafId = null;
    let nextTimer = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Quick Math Sprint</h3>
        <p class="instructions">Mixed mental math: arithmetic, division, squares &amp; missing numbers. Keys <strong>1–4</strong> work too.</p>
        <div class="stage-hud">
          <span>Score: <strong id="mathCorrect" class="accent-val">0</strong></span>
          <span id="mathTimer">30.0s</span>
          <span>Streak: <strong id="mathStreak">0</strong></span>
        </div>
        <div class="stage-progress"><span id="mathBar" style="width:100%"></span></div>
        <div class="math-meta" id="mathKind">Warmup</div>
        <div class="math-question" id="mathQuestion"></div>
        <div class="math-answers" id="mathAnswers"></div>
      </div>`;

    const timerEl = container.querySelector('#mathTimer');
    const barEl = container.querySelector('#mathBar');
    const kindEl = container.querySelector('#mathKind');
    const qEl = container.querySelector('#mathQuestion');
    const answersEl = container.querySelector('#mathAnswers');
    const correctEl = container.querySelector('#mathCorrect');
    const streakEl = container.querySelector('#mathStreak');

    function randInt(min, max) {
      return min + Math.floor(Math.random() * (max - min + 1));
    }

    function generateProblem() {
      const level = Math.floor(correct / 4); // rises smoothly as you solve
      let text = '';
      let answer = 0;
      let kind = 'Arithmetic';

      for (let tries = 0; tries < 25; tries += 1) {
        const roll = Math.random();
        if (level >= 2 && roll < 0.22) {
          // Two-step expression
          const a = randInt(2, 6 + Math.min(4, level));
          const b = randInt(2, 8);
          const c = randInt(1, 12);
          if (Math.random() < 0.5) {
            text = `${a} × ${b} + ${c}`;
            answer = a * b + c;
          } else {
            const prod = a * b;
            const sub = randInt(1, Math.min(prod - 1, 15));
            text = `${a} × ${b} − ${sub}`;
            answer = prod - sub;
          }
          kind = 'Two-Step';
        } else if (roll < 0.42) {
          // Missing number puzzle
          if (Math.random() < 0.55) {
            const x = randInt(3, 12 + level * 2);
            const b = randInt(2, 12 + level * 2);
            text = `? + ${b} = ${x + b}`;
            answer = x;
          } else {
            const x = randInt(2, 12);
            const b = randInt(2, 10 + Math.min(3, level));
            text = `${b} × ? = ${b * x}`;
            answer = x;
          }
          kind = 'Find Missing';
        } else if (roll < 0.6) {
          // Exact division
          const div = randInt(2, 12);
          const quot = randInt(2, 12 + Math.min(4, level));
          text = `${div * quot} ÷ ${div}`;
          answer = quot;
          kind = 'Division';
        } else if (roll < 0.72 && level >= 1) {
          // Squares
          const base = randInt(3, 12 + Math.min(3, level));
          text = `${base}²`;
          answer = base * base;
          kind = 'Squares';
        } else {
          // Classic ops (keep subtraction non-negative)
          const opRoll = Math.random();
          if (opRoll < 0.34) {
            const a = randInt(4, 15 + level * 4);
            const b = randInt(3, 15 + level * 3);
            text = `${a} + ${b}`;
            answer = a + b;
            kind = 'Addition';
          } else if (opRoll < 0.67) {
            const b = randInt(3, 14 + level * 3);
            const ans = randInt(2, 18 + level * 3);
            text = `${ans + b} − ${b}`;
            answer = ans;
            kind = 'Subtraction';
          } else {
            const a = randInt(2, 12 + Math.min(4, level));
            const b = randInt(2, 12);
            text = `${a} × ${b}`;
            answer = a * b;
            kind = 'Multiply';
          }
        }

        if (!recentSigs.includes(text)) {
          recentSigs.push(text);
          if (recentSigs.length > 15) recentSigs.shift();
          return { text, answer, kind };
        }
      }
      return { text, answer, kind };
    }

    function buildDistractors(answer) {
      const options = new Set([answer]);
      const offsets = [-10, -6, -4, -3, -2, -1, 1, 2, 3, 4, 6, 10];
      let guard = 0;
      while (options.size < 4 && guard < 60) {
        guard += 1;
        const delta = offsets[Math.floor(Math.random() * offsets.length)];
        const cand = answer + delta;
        if (cand >= 0 && cand !== answer) options.add(cand);
      }
      let extra = 1;
      while (options.size < 4) {
        options.add(answer + extra);
        extra += 1;
      }
      return shuffleArray(Array.from(options));
    }

    function handleChoice(btn, value) {
      if (locked) return;
      locked = true;
      attempts += 1;
      if (value === current) {
        correct += 1;
        streak += 1;
        correctEl.textContent = String(correct);
        streakEl.textContent = String(streak);
        btn.classList.add('is-right');
        sfx.good();
      } else {
        streak = 0;
        streakEl.textContent = '0';
        btn.classList.add('is-wrong');
        sfx.bad();
        shakeEl(qEl);
      }
      nextTimer = setTimeout(() => {
        locked = false;
        nextQuestion();
      }, 90);
    }

    function nextQuestion() {
      const prob = generateProblem();
      current = prob.answer;
      kindEl.textContent = prob.kind;
      qEl.textContent = prob.text;
      const shuffled = buildDistractors(prob.answer);
      answersEl.innerHTML = '';
      shuffled.forEach((value, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.innerHTML = `<span class="key-hint">${idx + 1}</span>${value}`;
        btn.addEventListener('click', () => handleChoice(btn, value));
        answersEl.appendChild(btn);
      });
    }

    const onKeyDown = (e) => {
      if (e.repeat) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < 4) {
        const btns = answersEl.querySelectorAll('button');
        if (btns[idx]) btns[idx].click();
      }
    };

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        if (nextTimer) clearTimeout(nextTimer);
        answersEl.innerHTML = '';
        qEl.textContent = "Time's up!";
        const acc = attempts === 0 ? 100 : Math.round((correct / attempts) * 100);
        finishGame('quick_math', correct, `${correct} correct`, session, `${acc}% accuracy`);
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

  // ---------- Game 4: Aim Trainer (Zero-Latency + Smart Spacing) ----------
  function renderAimTrainerGame(container, session) {
    const DURATION = 15000;
    let hits = 0;
    let shots = 0;
    let started = false;
    let endTime = 0;
    let rafId = null;
    let lastX = 50;
    let lastY = 50;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Aim Trainer</h3>
        <p class="instructions">Snap onto targets for 15 seconds. Targets vary in size and spacing. Timer starts on first hit.</p>
        <div class="stage-hud">
          <span>Hits: <strong id="aimHits" class="accent-val">0</strong></span>
          <span id="aimTimer">15.0s</span>
          <span>Acc: <strong id="aimAcc">100%</strong></span>
        </div>
        <div class="stage-progress"><span id="aimBar" style="width:100%"></span></div>
        <div class="aim-arena" id="aimArena"></div>
      </div>`;

    const hitsEl = container.querySelector('#aimHits');
    const timerEl = container.querySelector('#aimTimer');
    const barEl = container.querySelector('#aimBar');
    const accEl = container.querySelector('#aimAcc');
    const arena = container.querySelector('#aimArena');

    function updateAccuracy() {
      const acc = shots === 0 ? 100 : Math.round((hits / shots) * 100);
      accEl.textContent = `${acc}%`;
    }

    function spawnBurst(xPct, yPct) {
      const ring = document.createElement('span');
      ring.className = 'aim-burst';
      ring.style.left = `${xPct}%`;
      ring.style.top = `${yPct}%`;
      arena.appendChild(ring);
      setTimeout(() => ring.remove(), 270);
    }

    function spawnTarget() {
      arena.querySelectorAll('.aim-target').forEach((n) => n.remove());
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aim-target';
      btn.setAttribute('aria-label', 'Target');
      const sizes = [48, 44, 42, 38, 34];
      const size = hits < 5 ? 46 : sizes[Math.floor(Math.random() * sizes.length)];
      btn.style.width = `${size}px`;
      btn.style.height = `${size}px`;

      let xPct = 50;
      let yPct = 50;
      for (let i = 0; i < 20; i += 1) {
        xPct = 11 + Math.random() * 78;
        yPct = 15 + Math.random() * 70;
        if (Math.hypot(xPct - lastX, yPct - lastY) >= 24) break;
      }
      lastX = xPct;
      lastY = yPct;
      btn.style.left = `${xPct}%`;
      btn.style.top = `${yPct}%`;

      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!started) {
          started = true;
          endTime = performance.now() + DURATION;
          rafId = requestAnimationFrame(tick);
        }
        hits += 1;
        shots += 1;
        hitsEl.textContent = String(hits);
        updateAccuracy();
        sfx.pop();
        spawnBurst(xPct, yPct);
        spawnTarget();
      });
      arena.appendChild(btn);
    }

    arena.addEventListener('pointerdown', () => {
      if (!started) return;
      shots += 1;
      updateAccuracy();
      sfx.tap();
    });

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        arena.innerHTML = '';
        const acc = shots === 0 ? 100 : Math.round((hits / shots) * 100);
        finishGame('aim_trainer', hits, `${hits} hits`, session, `${acc}% accuracy`);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    spawnTarget();
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }

  // ---------- Game 5: Memory Grid (Audio Chimes + Escalating Pace) ----------
  function renderMemoryGridGame(container, session) {
    let sequence = [];
    let userStep = 0;
    let completedLevel = 0;
    let acceptingInput = false;
    const timers = [];

    container.innerHTML = `
      <div class="game-stage">
        <h3>Memory Grid</h3>
        <p class="instructions">Watch &amp; listen to the sequence, then repeat it. Pace gently accelerates as you climb.</p>
        <div class="stage-hud">
          <span>Level: <strong id="memLevel" class="accent-val">1</strong></span>
          <span id="memStatus">Watch...</span>
          <span>Step: <strong id="memStep">0/1</strong></span>
        </div>
        <div class="memory-grid" id="memGrid"></div>
      </div>`;

    const levelEl = container.querySelector('#memLevel');
    const statusEl = container.querySelector('#memStatus');
    const stepEl = container.querySelector('#memStep');
    const grid = container.querySelector('#memGrid');
    const cells = [];

    for (let i = 0; i < 9; i += 1) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'memory-cell';
      cell.setAttribute('aria-label', `Tile ${i + 1}`);
      cell.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handleCellClick(i);
      });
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

    function pickNextTile() {
      const last = sequence.length > 0 ? sequence[sequence.length - 1] : -1;
      let next = Math.floor(Math.random() * 9);
      // Avoid confusing identical back-to-back flashes on early levels
      if (sequence.length < 4) {
        while (next === last) next = Math.floor(Math.random() * 9);
      }
      return next;
    }

    function playNextRound() {
      acceptingInput = false;
      setCellsDisabled(true);
      userStep = 0;
      sequence.push(pickNextTile());
      const lvl = sequence.length;
      const gap = Math.max(360, 540 - Math.floor((lvl - 1) / 3) * 45);
      const litDur = Math.max(210, gap - 210);

      levelEl.textContent = String(lvl);
      stepEl.textContent = `0/${lvl}`;
      statusEl.textContent = 'Watch carefully...';

      sequence.forEach((cellIdx, stepIdx) => {
        const startAt = 400 + stepIdx * gap;
        schedule(() => {
          cells[cellIdx].classList.add('is-lit');
          sfx.chime(cellIdx);
          schedule(() => cells[cellIdx].classList.remove('is-lit'), litDur);
        }, startAt);
      });

      schedule(() => {
        acceptingInput = true;
        setCellsDisabled(false);
        statusEl.textContent = 'Your turn!';
      }, 400 + lvl * gap + 100);
    }

    function handleCellClick(idx) {
      if (!acceptingInput) return;
      if (idx === sequence[userStep]) {
        cells[idx].classList.add('is-lit');
        sfx.chime(idx);
        schedule(() => cells[idx].classList.remove('is-lit'), 160);
        userStep += 1;
        stepEl.textContent = `${userStep}/${sequence.length}`;
        if (userStep === sequence.length) {
          completedLevel = sequence.length;
          acceptingInput = false;
          setCellsDisabled(true);
          statusEl.textContent = `Level ${completedLevel} cleared!`;
          schedule(playNextRound, 520);
        }
      } else {
        acceptingInput = false;
        setCellsDisabled(true);
        cells[idx].classList.add('is-wrong');
        sfx.bad();
        shakeEl(grid);
        statusEl.textContent = `Missed on level ${sequence.length}`;
        schedule(() => {
          finishGame('memory_sequence', completedLevel, `Level ${completedLevel}`, session);
        }, 480);
      }
    }

    playNextRound();
    return () => { timers.forEach(clearTimeout); };
  }

  // ---------- Game 6: Typing Sprint (64 Phrases, No-Repeat Bag) ----------
  const TYPING_BANK = [
    { cat: 'SPACE', text: 'saturn glows behind delicate rings of crystalline ice' },
    { cat: 'SPACE', text: 'sunlight travels eight minutes before reaching our eyes' },
    { cat: 'SPACE', text: 'voyager drifts quietly past the edge of our solar system' },
    { cat: 'SPACE', text: 'mars wakes up to dusty amber horizons every morning' },
    { cat: 'SPACE', text: 'neutron stars spin hundreds of times inside a single second' },
    { cat: 'SPACE', text: 'europa hides a deep saltwater ocean beneath frozen plates' },
    { cat: 'SPACE', text: 'comets trail silver dust as they loop around the sun' },
    { cat: 'SPACE', text: 'galaxies spiral outward through silent expanses of dark matter' },
    { cat: 'SCIENCE', text: 'curious minds turn small experiments into giant breakthroughs' },
    { cat: 'SCIENCE', text: 'water molecules cling tightly to form shining rain droplets' },
    { cat: 'SCIENCE', text: 'sound ripples faster through warm ocean water than crisp air' },
    { cat: 'SCIENCE', text: 'lightning heats the sky hotter than the surface of our sun' },
    { cat: 'SCIENCE', text: 'honey stays fresh for centuries inside sealed clay jars' },
    { cat: 'SCIENCE', text: 'prisms split white beams into clean bands of spectral color' },
    { cat: 'SCIENCE', text: 'quartz crystals vibrate steadily to keep modern watches accurate' },
    { cat: 'SCIENCE', text: 'copper wires carry signals across continents at near light speed' },
    { cat: 'TECH', text: 'sharp interfaces feel invisible when every motion makes sense' },
    { cat: 'TECH', text: 'small commits make risky refactors calm and predictable' },
    { cat: 'TECH', text: 'clean caching cuts latency before players even notice delay' },
    { cat: 'TECH', text: 'measure real bottlenecks first before optimizing any loop' },
    { cat: 'TECH', text: 'good defaults remove friction for people arriving the first time' },
    { cat: 'TECH', text: 'readable names explain intent better than sprawling comments' },
    { cat: 'TECH', text: 'keyboard shortcuts turn frequent workflows into pure rhythm' },
    { cat: 'TECH', text: 'fast feedback loops help teams catch subtle bugs right away' },
    { cat: 'NATURE', text: 'tall redwoods drink cool coastal fog high above the forest floor' },
    { cat: 'NATURE', text: 'monarch butterflies cross entire countries guided by the sun' },
    { cat: 'NATURE', text: 'bamboo shoots can climb upward by nearly a yard in one day' },
    { cat: 'NATURE', text: 'coral reefs shelter a quarter of all creatures in the sea' },
    { cat: 'NATURE', text: 'morning mist lingers softly over winding mountain rivers' },
    { cat: 'NATURE', text: 'owls fly silently thanks to soft fringed wing feathers' },
    { cat: 'NATURE', text: 'autumn winds scatter copper leaves across quiet gravel paths' },
    { cat: 'NATURE', text: 'fireflies flash in rhythm across warm summer meadows' },
    { cat: 'FOCUS', text: 'steady breathing keeps your fingers calm on the home row' },
    { cat: 'FOCUS', text: 'smooth accuracy always outruns frantic rushing every single time' },
    { cat: 'FOCUS', text: 'one deliberate habit practiced daily beats sudden bursts' },
    { cat: 'FOCUS', text: 'clear the desk and give the next ten minutes full attention' },
    { cat: 'FOCUS', text: 'tiny improvements compound quietly while everyone else stops' },
    { cat: 'FOCUS', text: 'pause for one second and let your eyes read the next word' },
    { cat: 'FOCUS', text: 'patience turns hard puzzles into clean intuitive patterns' },
    { cat: 'FOCUS', text: 'notice your mistakes lightly and keep moving forward smoothly' },
    { cat: 'WORLD', text: 'paper lanterns float gently down wide canals after dusk' },
    { cat: 'WORLD', text: 'freshly ground coffee fills busy street corners at sunrise' },
    { cat: 'WORLD', text: 'bullet trains glide silently past terraced green hillsides' },
    { cat: 'WORLD', text: 'narrow stone alleys echo with footsteps and warm laughter' },
    { cat: 'WORLD', text: 'colorful spice markets wake up long before the noon heat' },
    { cat: 'WORLD', text: 'lighthouses sweep steady arcs through thick coastal storms' },
    { cat: 'WORLD', text: 'street musicians echo softly under arched brick bridges' },
    { cat: 'WORLD', text: 'desert dunes shift into crisp golden waves after strong winds' },
    { cat: 'DESIGN', text: 'generous spacing lets bold typography breathe on any screen' },
    { cat: 'DESIGN', text: 'contrast guides attention more clearly than loud decoration' },
    { cat: 'DESIGN', text: 'subtle motion confirms every action without slowing you down' },
    { cat: 'DESIGN', text: 'consistent grids build effortless calm across complex pages' },
    { cat: 'DESIGN', text: 'remove the extra border until every element earns its place' },
    { cat: 'DESIGN', text: 'restraint gives a single accent color unmistakable impact' },
    { cat: 'DESIGN', text: 'tactile buttons invite clicks before any label is even read' },
    { cat: 'DESIGN', text: 'great tools feel obvious the moment you lay hands on them' },
    { cat: 'SPEED', text: 'glide from letter to letter with zero wasted motion' },
    { cat: 'SPEED', text: 'trust muscle memory and look two words ahead on the line' },
    { cat: 'SPEED', text: 'keep your wrists relaxed so every keystroke snaps cleanly' },
    { cat: 'SPEED', text: 'rhythm carries you smoothly across longer unfamiliar words' },
    { cat: 'SPEED', text: 'quick resets keep the streak rolling after any slip' },
    { cat: 'SPEED', text: 'crisp timing wins races by fractions of a single heartbeat' },
    { cat: 'SPEED', text: 'stay loose and ride the cadence of every fresh sentence' },
    { cat: 'SPEED', text: 'clean flow beats raw force whenever the clock ticks down' },
  ];
  const typingBag = createPersistentBag('rta_typing_bag_v1', TYPING_BANK);

  function renderTypingSprintGame(container, session) {
    const DURATION = 20000;
    let item = typingBag.next();
    let totalCorrectChars = 0;
    let totalTypedChars = 0;
    let started = false;
    let startTime = 0;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Typing Sprint</h3>
        <p class="instructions">Type fresh phrases cleanly for 20 seconds. Zero repeats across sessions until all 64 are played.</p>
        <div class="stage-hud">
          <span>WPM: <strong id="typeWpm" class="accent-val">0</strong></span>
          <span id="typeTimer">20.0s</span>
          <span>Acc: <strong id="typeAcc">100%</strong></span>
        </div>
        <div class="stage-progress"><span id="typeBar" style="width:100%"></span></div>
        <span class="typing-cat" id="typeCat">${escapeHtml(item.cat)}</span>
        <div class="typing-prompt" id="typePrompt"></div>
        <input class="typing-input" id="typeInput" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Start typing to begin..." />
      </div>`;

    const wpmEl = container.querySelector('#typeWpm');
    const timerEl = container.querySelector('#typeTimer');
    const barEl = container.querySelector('#typeBar');
    const accEl = container.querySelector('#typeAcc');
    const catEl = container.querySelector('#typeCat');
    const promptEl = container.querySelector('#typePrompt');
    const input = /** @type {HTMLInputElement} */ (container.querySelector('#typeInput'));

    function computeStats(currentTyped) {
      const phrase = item.text;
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
      const phrase = item.text;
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
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      const stats = computeStats(input.value);
      wpmEl.textContent = String(stats.wpm);
      if (remaining <= 0) {
        input.disabled = true;
        finishGame('typing_sprint', stats.wpm, `${stats.wpm} WPM`, session, `${stats.acc}% accuracy`);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    input.addEventListener('input', () => {
      if (!started) {
        started = true;
        startTime = performance.now();
        endTime = startTime + DURATION;
        rafId = requestAnimationFrame(tick);
      }
      const val = input.value;
      if (val === item.text) {
        totalCorrectChars += item.text.length;
        totalTypedChars += item.text.length;
        sfx.good();
        item = typingBag.next();
        catEl.textContent = item.cat;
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

  // ---------- Game 7: Color Clash (6 Colors + Dynamic Rule Switch!) ----------
  function renderStroopRushGame(container, session) {
    const DURATION = 25000;
    const COLORS = [
      { name: 'RED', hex: '#f87171' },
      { name: 'GREEN', hex: '#4ade80' },
      { name: 'BLUE', hex: '#60a5fa' },
      { name: 'GOLD', hex: '#f5a524' },
      { name: 'PURPLE', hex: '#c084fc' },
      { name: 'CYAN', hex: '#22d3ee' },
    ];
    let score = 0;
    let streak = 0;
    let rounds = 0;
    let rule = 'ink'; // 'ink' | 'word'
    let nextSwitchAt = 6;
    let answerName = '';
    let lastPair = '';
    let started = false;
    let endTime = 0;
    let rafId = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Color Clash</h3>
        <p class="instructions">Follow the rule badge — it switches mid-run! Keys <strong>1–4</strong> work too. Wrong hits cost 1.</p>
        <div class="stage-hud">
          <span>Score: <strong id="stroopScore" class="accent-val">0</strong></span>
          <span id="stroopTimer">25.0s</span>
          <span>Streak: <strong id="stroopStreak">0</strong></span>
        </div>
        <div class="stage-progress"><span id="stroopBar" style="width:100%"></span></div>
        <div class="stroop-rule" id="stroopRule">TAP THE INK COLOR</div>
        <div class="stroop-word" id="stroopWord">READY</div>
        <div class="stroop-options" id="stroopOptions"></div>
      </div>`;

    const scoreEl = container.querySelector('#stroopScore');
    const timerEl = container.querySelector('#stroopTimer');
    const barEl = container.querySelector('#stroopBar');
    const streakEl = container.querySelector('#stroopStreak');
    const ruleEl = container.querySelector('#stroopRule');
    const wordEl = container.querySelector('#stroopWord');
    const optsEl = container.querySelector('#stroopOptions');

    function nextRound() {
      if (rounds > 0 && rounds >= nextSwitchAt) {
        rule = rule === 'ink' ? 'word' : 'ink';
        nextSwitchAt = rounds + 5 + Math.floor(Math.random() * 4);
      }
      ruleEl.textContent = rule === 'ink' ? 'TAP THE INK COLOR' : 'TAP THE WORD TEXT';
      ruleEl.classList.toggle('is-word', rule === 'word');

      let wordItem;
      let inkItem;
      for (let i = 0; i < 15; i += 1) {
        wordItem = COLORS[Math.floor(Math.random() * COLORS.length)];
        const others = COLORS.filter((c) => c.name !== wordItem.name);
        inkItem = Math.random() < 0.85 ? others[Math.floor(Math.random() * others.length)] : wordItem;
        const pair = `${wordItem.name}|${inkItem.name}|${rule}`;
        if (pair !== lastPair) {
          lastPair = pair;
          break;
        }
      }

      answerName = rule === 'ink' ? inkItem.name : wordItem.name;
      wordEl.textContent = wordItem.name;
      wordEl.style.color = inkItem.hex;

      // Always include both ink & word names + 2 random distractors
      const pickSet = new Map();
      pickSet.set(inkItem.name, inkItem);
      pickSet.set(wordItem.name, wordItem);
      const pool = shuffleArray(COLORS);
      for (const c of pool) {
        if (pickSet.size >= 4) break;
        pickSet.set(c.name, c);
      }
      const options = shuffleArray(Array.from(pickSet.values()));
      optsEl.innerHTML = '';
      options.forEach((c, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stroop-btn';
        btn.innerHTML = `<span class="key-hint">${idx + 1}</span>${c.name}`;
        btn.addEventListener('click', () => {
          if (!started) {
            started = true;
            endTime = performance.now() + DURATION;
            rafId = requestAnimationFrame(tick);
          }
          rounds += 1;
          if (c.name === answerName) {
            streak += 1;
            score += streak >= 5 ? 2 : 1;
            sfx.good();
          } else {
            streak = 0;
            score = Math.max(0, score - 1);
            sfx.bad();
            shakeEl(wordEl);
            wordEl.classList.add('is-wrong');
            setTimeout(() => wordEl.classList.remove('is-wrong'), 180);
          }
          scoreEl.textContent = String(score);
          streakEl.textContent = String(streak);
          nextRound();
        });
        optsEl.appendChild(btn);
      });
    }

    const onKeyDown = (e) => {
      if (e.repeat) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < 4) {
        const btns = optsEl.querySelectorAll('button');
        if (btns[idx]) btns[idx].click();
      }
    };

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        optsEl.innerHTML = '';
        finishGame('stroop_rush', score, `${score} hits`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    document.addEventListener('keydown', onKeyDown);
    nextRound();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- Game 8: 1-to-25 Grid ----------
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
        <div class="stage-hud">
          <span>Next: <strong id="rushNext" class="accent-val">1</strong></span>
          <span id="rushTimer">0.00s</span>
          <span id="rushPace">0.0/s</span>
        </div>
        <div class="stage-progress"><span id="rushBar" style="width:0%"></span></div>
        <div class="rush-grid" id="rushGrid"></div>
      </div>`;

    const nextEl = container.querySelector('#rushNext');
    const timerEl = container.querySelector('#rushTimer');
    const paceEl = container.querySelector('#rushPace');
    const barEl = container.querySelector('#rushBar');
    const grid = container.querySelector('#rushGrid');

    function tick() {
      if (done) return;
      const elapsedSec = Math.max(0.05, (performance.now() - startTime) / 1000);
      timerEl.textContent = `${elapsedSec.toFixed(2)}s`;
      paceEl.textContent = `${((nextNum - 1) / elapsedSec).toFixed(1)}/s`;
      rafId = requestAnimationFrame(tick);
    }

    for (const n of nums) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'rush-cell';
      cell.textContent = String(n);
      cell.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (done || cell.disabled) return;
        if (n === nextNum) {
          if (!started && n === 1) {
            started = true;
            startTime = performance.now();
            rafId = requestAnimationFrame(tick);
          }
          sfx.tap();
          cell.classList.add('is-done');
          cell.disabled = true;
          barEl.style.width = `${(nextNum / 25) * 100}%`;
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
          sfx.bad();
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

  // ---------- Game 9: Orbital Dodge (HiDPI, Telegraphs, Particles) ----------
  function renderDodgeArenaGame(container, session) {
    const W = 380;
    const H = 260;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Orbital Dodge</h3>
        <p class="instructions">Steer with mouse, touch, or WASD/Arrows. Watch spawn rings, dodge hazards, grab gold orbs (+20).</p>
        <div class="stage-hud">
          <span>Score: <strong id="dodgeScore" class="accent-val">0</strong></span>
          <span id="dodgeTime">0.0s</span>
          <span>Orbs: <strong id="dodgeOrbs">0</strong></span>
        </div>
        <canvas class="game-canvas" id="dodgeCanvas"></canvas>
      </div>`;

    const scoreEl = container.querySelector('#dodgeScore');
    const timeEl = container.querySelector('#dodgeTime');
    const orbsEl = container.querySelector('#dodgeOrbs');
    const canvas = /** @type {HTMLCanvasElement} */ (container.querySelector('#dodgeCanvas'));
    const ctx = setupHiDpiCanvas(canvas, W, H);

    const player = { x: W / 2, y: H / 2, r: 9, targetX: W / 2, targetY: H / 2 };
    const trail = [];
    const keys = new Set();
    let pointerActive = false;

    const hazards = [];
    const telegraphs = [];
    const particles = [];

    function spawnParticles(x, y, color, count = 10) {
      for (let i = 0; i < count; i += 1) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 40 + Math.random() * 120;
        particles.push({ x, y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, life: 0.4 + Math.random() * 0.25, maxLife: 0.65, color });
      }
    }

    function queueHazard(minSpeed, fast = false) {
      const margin = 16;
      const side = Math.floor(Math.random() * 4);
      let x = 0; let y = 0;
      if (side === 0) { x = margin + Math.random() * (W - margin * 2); y = margin; }
      else if (side === 1) { x = W - margin; y = margin + Math.random() * (H - margin * 2); }
      else if (side === 2) { x = margin + Math.random() * (W - margin * 2); y = H - margin; }
      else { x = margin; y = margin + Math.random() * (H - margin * 2); }

      telegraphs.push({ x, y, timer: 0.65, maxTimer: 0.65, minSpeed, fast });
    }

    function spawnSafeOrb() {
      for (let i = 0; i < 20; i += 1) {
        const x = 30 + Math.random() * (W - 60);
        const y = 30 + Math.random() * (H - 60);
        if (Math.hypot(x - player.x, y - player.y) > 75) return { x, y, r: 7.5 };
      }
      return { x: W / 2, y: H / 2, r: 7.5 };
    }

    let orb = spawnSafeOrb();
    let bonusPts = 0;
    let orbsCollected = 0;
    const startAt = performance.now();
    let lastAt = startAt;
    let nextSpawnAt = 1.4;
    let rafId = null;
    let finished = false;

    queueHazard(92, false);
    queueHazard(105, false);
    queueHazard(118, false);

    const setPointer = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      player.targetX = ((clientX - rect.left) / rect.width) * W;
      player.targetY = ((clientY - rect.top) / rect.height) * H;
      pointerActive = true;
    };

    const onPointerDown = (e) => setPointer(e.clientX, e.clientY);
    const onPointerMove = (e) => {
      if (e.pointerType === 'mouse' || e.buttons > 0) setPointer(e.clientX, e.clientY);
    };
    const onTouchMove = (e) => {
      if (e.touches[0]) { e.preventDefault(); setPointer(e.touches[0].clientX, e.touches[0].clientY); }
    };
    const onKeyDown = (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) {
        e.preventDefault();
        pointerActive = false;
        keys.add(e.code);
      }
    };
    const onKeyUp = (e) => keys.delete(e.code);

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
        player.x += (player.targetX - player.x) * Math.min(1, dt * 16);
        player.y += (player.targetY - player.y) * Math.min(1, dt * 16);
      } else {
        const moveSpeed = 230;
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

      trail.push({ x: player.x, y: player.y });
      if (trail.length > 8) trail.shift();

      if (elapsedSec >= nextSpawnAt && hazards.length + telegraphs.length < 13) {
        const isFast = elapsedSec > 10 && Math.random() < 0.35;
        queueHazard(95 + elapsedSec * 4.2, isFast);
        nextSpawnAt += Math.max(1.2, 3.0 - elapsedSec * 0.04);
      }

      for (let i = telegraphs.length - 1; i >= 0; i -= 1) {
        const t = telegraphs[i];
        t.timer -= dt;
        if (t.timer <= 0) {
          const angle = Math.atan2(player.y - t.y, player.x - t.x) + (Math.random() - 0.5) * 0.48;
          const speed = (t.minSpeed + Math.random() * 55) * (t.fast ? 1.38 : 1);
          hazards.push({
            x: t.x, y: t.y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            r: t.fast ? 6.5 : 8 + Math.random() * 3,
            fast: t.fast,
          });
          telegraphs.splice(i, 1);
        }
      }

      for (const h of hazards) {
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        if (h.x < h.r && h.vx < 0) h.vx *= -1;
        if (h.x > W - h.r && h.vx > 0) h.vx *= -1;
        if (h.y < h.r && h.vy < 0) h.vy *= -1;
        if (h.y > H - h.r && h.vy > 0) h.vy *= -1;

        if (Math.hypot(h.x - player.x, h.y - player.y) < h.r + player.r - 1.5) {
          finished = true;
          sfx.bad();
          spawnParticles(player.x, player.y, '#ef4444', 14);
          const finalScore = Math.min(3000, Math.round(elapsedSec * 10 + bonusPts));
          finishGame('dodge_arena', finalScore, `${finalScore} pts`, session, `${elapsedSec.toFixed(1)}s · ${orbsCollected} orbs`);
          return;
        }
      }

      if (Math.hypot(orb.x - player.x, orb.y - player.y) < orb.r + player.r + 3) {
        orbsCollected += 1;
        bonusPts += 20;
        orbsEl.textContent = String(orbsCollected);
        sfx.good();
        spawnParticles(orb.x, orb.y, '#f5a524', 12);
        orb = spawnSafeOrb();
      }

      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
        if (p.life <= 0) particles.splice(i, 1);
      }

      const liveScore = Math.round(elapsedSec * 10 + bonusPts);
      scoreEl.textContent = String(liveScore);
      timeEl.textContent = `${elapsedSec.toFixed(1)}s`;

      // Render
      ctx.clearRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255,255,255,0.04)';
      ctx.lineWidth = 1;
      for (let gx = 38; gx < W; gx += 38) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
      for (let gy = 38; gy < H; gy += 38) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }

      // Spawn telegraphs
      for (const t of telegraphs) {
        const pct = 1 - t.timer / t.maxTimer;
        ctx.strokeStyle = t.fast ? `rgba(245,165,36,${0.25 + pct * 0.65})` : `rgba(239,68,68,${0.25 + pct * 0.65})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(t.x, t.y, 18 - pct * 8, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Orb pulse
      const pulse = 1 + Math.sin(elapsedSec * 7) * 0.16;
      ctx.fillStyle = 'rgba(245, 165, 36, 0.2)';
      ctx.beginPath(); ctx.arc(orb.x, orb.y, orb.r * 1.9 * pulse, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f5a524';
      ctx.beginPath(); ctx.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2); ctx.fill();

      // Player trail
      trail.forEach((pt, idx) => {
        ctx.fillStyle = `rgba(244, 244, 245, ${(idx / trail.length) * 0.18})`;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, player.r * (0.4 + (idx / trail.length) * 0.45), 0, Math.PI * 2);
        ctx.fill();
      });

      // Hazards
      for (const h of hazards) {
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2); ctx.fill();
        if (h.fast) {
          ctx.strokeStyle = '#f5a524';
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
      }

      // Particles
      for (const p of particles) {
        ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Player
      ctx.fillStyle = '#f4f4f5';
      ctx.beginPath(); ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#f5a524';
      ctx.lineWidth = 2.2;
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

  // ---------- NEW GAME 10: Chroma Spot (Odd-Color-Out Perception) ----------
  function renderChromaSpotGame(container, session) {
    const DURATION = 30000;
    let spots = 0;
    let endTime = performance.now() + DURATION;
    let rafId = null;
    let done = false;
    let lastHue = -100;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Chroma Spot</h3>
        <p class="instructions">Spot the one tile with a slightly different shade. Endless fresh palettes — wrong tap costs <strong>2 seconds</strong>.</p>
        <div class="stage-hud">
          <span>Spots: <strong id="chromaScore" class="accent-val">0</strong></span>
          <span id="chromaTimer">30.0s</span>
          <span id="chromaGridLbl">2×2</span>
        </div>
        <div class="stage-progress"><span id="chromaBar" style="width:100%"></span></div>
        <div class="chroma-grid" id="chromaGrid"></div>
      </div>`;

    const scoreEl = container.querySelector('#chromaScore');
    const timerEl = container.querySelector('#chromaTimer');
    const barEl = container.querySelector('#chromaBar');
    const gridLbl = container.querySelector('#chromaGridLbl');
    const grid = container.querySelector('#chromaGrid');

    function renderRound() {
      const size = spots < 2 ? 2 : spots < 5 ? 3 : spots < 10 ? 4 : spots < 18 ? 5 : 6;
      const total = size * size;
      gridLbl.textContent = `${size}×${size}`;
      grid.style.gridTemplateColumns = `repeat(${size}, 1fr)`;

      let hue = Math.floor(Math.random() * 360);
      while (Math.abs(hue - lastHue) < 45) hue = Math.floor(Math.random() * 360);
      lastHue = hue;

      const sat = 48 + Math.floor(Math.random() * 34);
      const light = 40 + Math.floor(Math.random() * 20);
      // Smoothly narrow contrast from 18% down to 4.5%
      const diff = Math.max(4.5, 18 - spots * 0.65);
      const dir = Math.random() < 0.5 ? 1 : -1;
      const baseColor = `hsl(${hue}, ${sat}%, ${light}%)`;
      const oddColor = `hsl(${hue}, ${sat}%, ${Math.max(14, Math.min(88, light + dir * diff))}%)`;
      const oddIdx = Math.floor(Math.random() * total);

      grid.innerHTML = '';
      for (let i = 0; i < total; i += 1) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'chroma-tile';
        tile.setAttribute('aria-label', `Color tile ${i + 1}`);
        tile.style.background = i === oddIdx ? oddColor : baseColor;
        tile.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          if (done) return;
          if (i === oddIdx) {
            spots += 1;
            scoreEl.textContent = String(spots);
            sfx.good();
            renderRound();
          } else {
            endTime -= 2000;
            sfx.bad();
            shakeEl(grid);
          }
        });
        grid.appendChild(tile);
      }
    }

    function tick() {
      if (done) return;
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        done = true;
        finishGame('chroma_spot', spots, `${spots} spots`, session);
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    renderRound();
    rafId = requestAnimationFrame(tick);
    return () => {
      done = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }

  // ---------- NEW GAME 11: Word Dash (Scramble, 88 Words, No-Repeat Bag) ----------
  const WORD_BANK = [
    { cat: 'SPACE', word: 'ORBIT' }, { cat: 'SPACE', word: 'COMET' }, { cat: 'SPACE', word: 'NOVA' },
    { cat: 'SPACE', word: 'MARS' }, { cat: 'SPACE', word: 'LUNAR' }, { cat: 'SPACE', word: 'SOLAR' },
    { cat: 'SPACE', word: 'PULSE' }, { cat: 'SPACE', word: 'ASTRO' }, { cat: 'SPACE', word: 'RING' },
    { cat: 'SPACE', word: 'NEBULA' }, { cat: 'SPACE', word: 'GALAXY' },
    { cat: 'NATURE', word: 'STORM' }, { cat: 'NATURE', word: 'CORAL' }, { cat: 'NATURE', word: 'RIVER' },
    { cat: 'NATURE', word: 'FROST' }, { cat: 'NATURE', word: 'FLAME' }, { cat: 'NATURE', word: 'CLOUD' },
    { cat: 'NATURE', word: 'STONE' }, { cat: 'NATURE', word: 'CEDAR' }, { cat: 'NATURE', word: 'OCEAN' },
    { cat: 'NATURE', word: 'FOREST' }, { cat: 'NATURE', word: 'CANYON' },
    { cat: 'FOOD', word: 'MANGO' }, { cat: 'FOOD', word: 'BREAD' }, { cat: 'FOOD', word: 'HONEY' },
    { cat: 'FOOD', word: 'PEACH' }, { cat: 'FOOD', word: 'OLIVE' }, { cat: 'FOOD', word: 'SPICE' },
    { cat: 'FOOD', word: 'LEMON' }, { cat: 'FOOD', word: 'COCOA' }, { cat: 'FOOD', word: 'BERRY' },
    { cat: 'FOOD', word: 'PASTA' }, { cat: 'FOOD', word: 'SUSHI' },
    { cat: 'TECH', word: 'PIXEL' }, { cat: 'TECH', word: 'LOGIC' }, { cat: 'TECH', word: 'CACHE' },
    { cat: 'TECH', word: 'ARRAY' }, { cat: 'TECH', word: 'STACK' }, { cat: 'TECH', word: 'TOKEN' },
    { cat: 'TECH', word: 'DEBUG' }, { cat: 'TECH', word: 'QUERY' }, { cat: 'TECH', word: 'NODES' },
    { cat: 'TECH', word: 'BINARY' }, { cat: 'TECH', word: 'ROUTER' },
    { cat: 'MUSIC', word: 'CHORD' }, { cat: 'MUSIC', word: 'TEMPO' }, { cat: 'MUSIC', word: 'PIANO' },
    { cat: 'MUSIC', word: 'FLUTE' }, { cat: 'MUSIC', word: 'SYNTH' }, { cat: 'MUSIC', word: 'AUDIO' },
    { cat: 'MUSIC', word: 'BEAT' }, { cat: 'MUSIC', word: 'SONG' }, { cat: 'MUSIC', word: 'DRUMS' },
    { cat: 'MUSIC', word: 'RHYTHM' }, { cat: 'MUSIC', word: 'MELODY' },
    { cat: 'ANIMAL', word: 'TIGER' }, { cat: 'ANIMAL', word: 'OTTER' }, { cat: 'ANIMAL', word: 'EAGLE' },
    { cat: 'ANIMAL', word: 'SHARK' }, { cat: 'ANIMAL', word: 'PANDA' }, { cat: 'ANIMAL', word: 'KOALA' },
    { cat: 'ANIMAL', word: 'WHALE' }, { cat: 'ANIMAL', word: 'RAVEN' }, { cat: 'ANIMAL', word: 'BISON' },
    { cat: 'ANIMAL', word: 'FALCON' }, { cat: 'ANIMAL', word: 'JAGUAR' },
    { cat: 'ACTION', word: 'CLIMB' }, { cat: 'ACTION', word: 'FLASH' }, { cat: 'ACTION', word: 'DRIFT' },
    { cat: 'ACTION', word: 'SPARK' }, { cat: 'ACTION', word: 'SPRINT' }, { cat: 'ACTION', word: 'BLAZE' },
    { cat: 'ACTION', word: 'SWIFT' }, { cat: 'ACTION', word: 'VAULT' }, { cat: 'ACTION', word: 'CHASE' },
    { cat: 'ACTION', word: 'GLIDE' }, { cat: 'ACTION', word: 'PIVOT' },
    { cat: 'OBJECT', word: 'PRISM' }, { cat: 'OBJECT', word: 'CLOCK' }, { cat: 'OBJECT', word: 'BRASS' },
    { cat: 'OBJECT', word: 'CROWN' }, { cat: 'OBJECT', word: 'WHEEL' }, { cat: 'OBJECT', word: 'GLOVE' },
    { cat: 'OBJECT', word: 'CHESS' }, { cat: 'OBJECT', word: 'GLASS' }, { cat: 'OBJECT', word: 'BRICK' },
    { cat: 'OBJECT', word: 'COMPASS' }, { cat: 'OBJECT', word: 'LANTERN' },
  ];
  const wordBag = createPersistentBag('rta_word_bag_v1', WORD_BANK);

  function scrambleWord(word) {
    const chars = word.split('');
    for (let i = 0; i < 12; i += 1) {
      const s = shuffleArray(chars).join('');
      if (s !== word) return s.split('');
    }
    return chars.reverse();
  }

  function renderWordDashGame(container, session) {
    const DURATION = 45000;
    let solved = 0;
    let skipped = 0;
    let current = null;
    let letters = [];
    let picked = []; // indices into letters[]
    let locked = false;
    const endTime = performance.now() + DURATION;
    let rafId = null;
    let nextTimer = null;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Word Dash</h3>
        <p class="instructions">Unscramble words for 45s. Tap tiles or type letters directly. <strong>Backspace</strong> undoes, <strong>Enter</strong> skips.</p>
        <div class="stage-hud">
          <span>Solved: <strong id="wordScore" class="accent-val">0</strong></span>
          <span id="wordTimer">45.0s</span>
          <span>Skipped: <strong id="wordSkip">0</strong></span>
        </div>
        <div class="stage-progress"><span id="wordBar" style="width:100%"></span></div>
        <span class="word-clue" id="wordClue">CLUE</span>
        <div class="word-slots" id="wordSlots"></div>
        <div class="word-bank" id="wordBank"></div>
        <div class="word-actions">
          <button class="ghost-btn" id="wordUndo" type="button">Undo</button>
          <button class="ghost-btn" id="wordShuffle" type="button">Shuffle</button>
          <button class="ghost-btn" id="wordPass" type="button">Skip</button>
        </div>
      </div>`;

    const scoreEl = container.querySelector('#wordScore');
    const timerEl = container.querySelector('#wordTimer');
    const barEl = container.querySelector('#wordBar');
    const skipEl = container.querySelector('#wordSkip');
    const clueEl = container.querySelector('#wordClue');
    const slotsEl = container.querySelector('#wordSlots');
    const bankEl = container.querySelector('#wordBank');

    function renderBoard(markCorrect = false) {
      slotsEl.innerHTML = '';
      for (let i = 0; i < current.word.length; i += 1) {
        const slot = document.createElement('div');
        slot.className = 'word-slot';
        if (i < picked.length) {
          slot.textContent = letters[picked[i]];
          slot.classList.add(markCorrect ? 'is-correct' : 'is-filled');
        }
        slotsEl.appendChild(slot);
      }

      bankEl.innerHTML = '';
      letters.forEach((ch, idx) => {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'letter-tile';
        tile.textContent = ch;
        tile.disabled = picked.includes(idx) || locked;
        tile.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          pickIndex(idx);
        });
        bankEl.appendChild(tile);
      });
    }

    function loadWord() {
      current = wordBag.next();
      letters = scrambleWord(current.word);
      picked = [];
      locked = false;
      clueEl.textContent = current.cat;
      renderBoard(false);
    }

    function pickIndex(idx) {
      if (locked || picked.includes(idx) || picked.length >= current.word.length) return;
      picked.push(idx);
      sfx.tap();
      if (picked.length === current.word.length) {
        const guess = picked.map((i) => letters[i]).join('');
        if (guess === current.word) {
          locked = true;
          solved += 1;
          scoreEl.textContent = String(solved);
          sfx.good();
          renderBoard(true);
          nextTimer = setTimeout(loadWord, 240);
          return;
        }
        sfx.bad();
        shakeEl(slotsEl);
        renderBoard(false);
        nextTimer = setTimeout(() => {
          picked = [];
          renderBoard(false);
        }, 200);
        return;
      }
      renderBoard(false);
    }

    function undo() {
      if (locked || picked.length === 0) return;
      picked.pop();
      renderBoard(false);
    }

    function shuffleBank() {
      if (locked) return;
      letters = shuffleArray(letters);
      picked = [];
      renderBoard(false);
    }

    function skipWord() {
      if (locked) return;
      skipped += 1;
      skipEl.textContent = String(skipped);
      sfx.tap();
      loadWord();
    }

    const onKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') { e.preventDefault(); undo(); return; }
      if (e.key === 'Enter') { e.preventDefault(); skipWord(); return; }
      if (/^[a-zA-Z]$/.test(e.key)) {
        const ch = e.key.toUpperCase();
        const availIdx = letters.findIndex((l, idx) => l === ch && !picked.includes(idx));
        if (availIdx >= 0) pickIndex(availIdx);
      }
    };

    container.querySelector('#wordUndo').addEventListener('click', undo);
    container.querySelector('#wordShuffle').addEventListener('click', shuffleBank);
    container.querySelector('#wordPass').addEventListener('click', skipWord);
    document.addEventListener('keydown', onKeyDown);

    function tick() {
      const remaining = Math.max(0, endTime - performance.now());
      timerEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      barEl.style.width = `${(remaining / DURATION) * 100}%`;
      if (remaining <= 0) {
        locked = true;
        finishGame('word_dash', solved, `${solved} words`, session, skipped > 0 ? `${skipped} skipped` : 'Clean sweep');
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    loadWord();
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (nextTimer) clearTimeout(nextTimer);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- NEW GAME 12: Vector Snake (HiDPI, Gold Apples, Swipe + D-pad) ----------
  function renderVectorSnakeGame(container, session) {
    const GRID = 16;
    const SIZE = 336;
    const CELL = SIZE / GRID;

    container.innerHTML = `
      <div class="game-stage">
        <h3>Vector Snake</h3>
        <p class="instructions">Use Arrows/WASD, swipe, or the pad below. Grab white orbs (+10) &amp; gold bonus orbs (+30).</p>
        <div class="stage-hud">
          <span>Score: <strong id="snakeScore" class="accent-val">0</strong></span>
          <span>Length: <strong id="snakeLen">3</strong></span>
          <span id="snakeState">Ready</span>
        </div>
        <canvas class="game-canvas snake-canvas" id="snakeCanvas"></canvas>
        <div class="dpad" aria-label="Snake controls">
          <button type="button" class="d-up" data-dir="0,-1" aria-label="Up">▲</button>
          <button type="button" class="d-left" data-dir="-1,0" aria-label="Left">◀</button>
          <button type="button" class="d-down" data-dir="0,1" aria-label="Down">▼</button>
          <button type="button" class="d-right" data-dir="1,0" aria-label="Right">▶</button>
        </div>
      </div>`;

    const scoreEl = container.querySelector('#snakeScore');
    const lenEl = container.querySelector('#snakeLen');
    const stateEl = container.querySelector('#snakeState');
    const canvas = /** @type {HTMLCanvasElement} */ (container.querySelector('#snakeCanvas'));
    const ctx = setupHiDpiCanvas(canvas, SIZE, SIZE);

    let snake = [{ x: 7, y: 8 }, { x: 6, y: 8 }, { x: 5, y: 8 }];
    let dir = { x: 1, y: 0 };
    let nextDir = { x: 1, y: 0 };
    let score = 0;
    let eaten = 0;
    let alive = true;
    let started = false;
    let rafId = null;
    let acc = 0;
    let lastAt = performance.now();
    let touchStart = null;

    function randomFreeCell() {
      for (let i = 0; i < 200; i += 1) {
        const x = Math.floor(Math.random() * GRID);
        const y = Math.floor(Math.random() * GRID);
        if (!snake.some((s) => s.x === x && s.y === y)) return { x, y };
      }
      return { x: 0, y: 0 };
    }

    let food = { ...randomFreeCell(), gold: false };

    function setDirection(dx, dy) {
      if (!alive) return;
      if (dx === -dir.x && dy === -dir.y) return;
      nextDir = { x: dx, y: dy };
      if (!started) {
        started = true;
        stateEl.textContent = 'Live';
      }
    }

    const onKeyDown = (e) => {
      const map = {
        ArrowUp: [0, -1], KeyW: [0, -1],
        ArrowDown: [0, 1], KeyS: [0, 1],
        ArrowLeft: [-1, 0], KeyA: [-1, 0],
        ArrowRight: [1, 0], KeyD: [1, 0],
      };
      if (map[e.code]) {
        e.preventDefault();
        setDirection(map[e.code][0], map[e.code][1]);
      }
    };

    const onTouchStart = (e) => {
      if (e.touches[0]) touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };
    const onTouchEnd = (e) => {
      if (!touchStart || !e.changedTouches[0]) return;
      const dx = e.changedTouches[0].clientX - touchStart.x;
      const dy = e.changedTouches[0].clientY - touchStart.y;
      touchStart = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
      if (Math.abs(dx) > Math.abs(dy)) setDirection(dx > 0 ? 1 : -1, 0);
      else setDirection(0, dy > 0 ? 1 : -1);
    };

    container.querySelectorAll('.dpad button').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const [dx, dy] = btn.dataset.dir.split(',').map(Number);
        setDirection(dx, dy);
      });
    });

    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('keydown', onKeyDown);

    function draw() {
      ctx.clearRect(0, 0, SIZE, SIZE);
      // Grid dots
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      for (let gx = 0; gx < GRID; gx += 1) {
        for (let gy = 0; gy < GRID; gy += 1) {
          ctx.fillRect(gx * CELL + CELL / 2 - 1, gy * CELL + CELL / 2 - 1, 2, 2);
        }
      }

      // Food
      const fx = food.x * CELL + CELL / 2;
      const fy = food.y * CELL + CELL / 2;
      if (food.gold) {
        ctx.fillStyle = 'rgba(245, 165, 36, 0.24)';
        ctx.beginPath(); ctx.arc(fx, fy, CELL * 0.56, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f5a524';
        ctx.beginPath(); ctx.arc(fx, fy, CELL * 0.34, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = '#f4f4f5';
        ctx.beginPath(); ctx.arc(fx, fy, CELL * 0.29, 0, Math.PI * 2); ctx.fill();
      }

      // Snake
      for (let i = snake.length - 1; i >= 0; i -= 1) {
        const s = snake[i];
        const pad = i === 0 ? 1.5 : 2.5;
        ctx.fillStyle = i === 0 ? '#f5a524' : `rgba(245, 165, 36, ${Math.max(0.28, 0.85 - (i / snake.length) * 0.52)})`;
        ctx.beginPath();
        ctx.roundRect(s.x * CELL + pad, s.y * CELL + pad, CELL - pad * 2, CELL - pad * 2, 5);
        ctx.fill();
      }
    }

    function stepLoop(now) {
      if (!alive) return;
      const dt = Math.min(0.1, (now - lastAt) / 1000);
      lastAt = now;

      if (started) {
        const stepSec = Math.max(0.068, 0.145 - eaten * 0.003);
        acc += dt;
        if (acc >= stepSec) {
          acc -= stepSec;
          dir = nextDir;
          const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
          if (head.x < 0 || head.x >= GRID || head.y < 0 || head.y >= GRID || snake.some((s) => s.x === head.x && s.y === head.y)) {
            alive = false;
            sfx.bad();
            stateEl.textContent = 'Crashed';
            finishGame('vector_snake', Math.min(2500, score), `${score} pts`, session, `Length ${snake.length}`);
            return;
          }
          snake.unshift(head);
          if (head.x === food.x && head.y === food.y) {
            eaten += 1;
            score += food.gold ? 30 : 10;
            scoreEl.textContent = String(score);
            lenEl.textContent = String(snake.length);
            sfx.good();
            food = { ...randomFreeCell(), gold: eaten % 4 === 0 };
          } else {
            snake.pop();
          }
        }
      }

      draw();
      rafId = requestAnimationFrame(stepLoop);
    }

    draw();
    rafId = requestAnimationFrame(stepLoop);
    return () => {
      alive = false;
      if (rafId) cancelAnimationFrame(rafId);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  // ---------- NEW GAME 13: Ludo King (Offline Mode + Hammer Hit Animation) ----------
  function renderLudoKingGame(container, session) {
    // Classic 15x15 Ludo King outer track (52 squares clockwise starting at Red's entry (13,6))
    const TRACK = [
      [13,6],[12,6],[11,6],[10,6],[9,6],
      [8,5],[8,4],[8,3],[8,2],[8,1],[8,0],
      [7,0],[6,0],
      [6,1],[6,2],[6,3],[6,4],[6,5],
      [5,6],[4,6],[3,6],[2,6],[1,6],[0,6],
      [0,7],[0,8],
      [1,8],[2,8],[3,8],[4,8],[5,8],
      [6,9],[6,10],[6,11],[6,12],[6,13],[6,14],
      [7,14],[8,14],
      [8,13],[8,12],[8,11],[8,10],[8,9],
      [9,8],[10,8],[11,8],[12,8],[13,8],[14,8],
      [14,7],[14,6],
    ];

    const SAFE_TRACK = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
    const STAR_TRACK = new Set([8, 21, 34, 47]);

    const COLOR_CFG = {
      red: {
        id: 'red', name: 'Red', hex: '#e53935', start: 0,
        homeStretch: [[13,7],[12,7],[11,7],[10,7],[9,7]],
        goal: [7.95, 7],
        yard: [[10.75, 1.75],[10.75, 3.25],[12.25, 1.75],[12.25, 3.25]],
        arrow: [14, 7, '▲'],
      },
      green: {
        id: 'green', name: 'Green', hex: '#2e9e44', start: 13,
        homeStretch: [[7,1],[7,2],[7,3],[7,4],[7,5]],
        goal: [7, 6.05],
        yard: [[1.75, 1.75],[1.75, 3.25],[3.25, 1.75],[3.25, 3.25]],
        arrow: [7, 0, '▶'],
      },
      yellow: {
        id: 'yellow', name: 'Yellow', hex: '#eab308', start: 26,
        homeStretch: [[1,7],[2,7],[3,7],[4,7],[5,7]],
        goal: [6.05, 7],
        yard: [[1.75, 10.75],[1.75, 12.25],[3.25, 10.75],[3.25, 12.25]],
        arrow: [0, 7, '▼'],
      },
      blue: {
        id: 'blue', name: 'Blue', hex: '#1e88e5', start: 39,
        homeStretch: [[7,13],[7,12],[7,11],[7,10],[7,9]],
        goal: [7, 7.95],
        yard: [[10.75, 10.75],[10.75, 12.25],[12.25, 10.75],[12.25, 12.25]],
        arrow: [7, 14, '◀'],
      },
    };

    const DICE_PIPS = {
      1: [4],
      2: [0, 8],
      3: [0, 4, 8],
      4: [0, 2, 6, 8],
      5: [0, 2, 4, 6, 8],
      6: [0, 2, 3, 5, 6, 8],
    };

    const timers = [];
    let destroyed = false;
    function wait(ms) {
      return new Promise((resolve) => {
        const id = setTimeout(() => {
          if (!destroyed) resolve();
        }, ms);
        timers.push(id);
      });
    }

    // Setup preferences
    let playerCount = 4;
    let mode = 'bot'; // 'bot' | 'local' | 'online'

    // Online room state
    let roomUnsub = null;
    let onlineRoom = null;
    let onlineCode = '';
    let onlineBoardReady = false;
    let lastSeenSeq = 0;
    let onlineBusy = false;
    let onlineError = '';
    let onlineAnimating = false;

    function stopRoomSub() {
      if (roomUnsub) {
        roomUnsub();
        roomUnsub = null;
      }
      onlineRoom = null;
      onlineCode = '';
      onlineBoardReady = false;
      lastSeenSeq = 0;
      onlineAnimating = false;
    }

    function inviteUrlFor(code) {
      return `${location.origin}${location.pathname}?ludo=${encodeURIComponent(code)}`;
    }

    async function copyInviteLink(code) {
      const url = inviteUrlFor(code);
      try {
        await navigator.clipboard.writeText(url);
        toast(`Invite link copied (${code})`, 'success');
      } catch {
        prompt('Copy invite link:', url);
      }
    }

    async function shareInviteLink(code) {
      const url = inviteUrlFor(code);
      if (navigator.share) {
        try {
          await navigator.share({
            title: 'Play Ludo King with me!',
            text: `Join my Ludo King room (${code}) on Realtime Arena:`,
            url,
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      await copyInviteLink(code);
    }

    // Match state
    let activeColors = ['red', 'green', 'yellow', 'blue'];
    let players = [];
    let turnIdx = 0;
    let diceVal = 6;
    let phase = 'setup'; // setup | roll | rolling | pick | moving | over
    let consecutiveSixes = 0;
    let finishedOrder = [];
    let stats = { captures: 0, homes: 0, turns: 0 };

    // DOM refs created on match start
    let boardWrap = null;
    let tokensLayer = null;
    let fxLayer = null;
    let diceBtn = null;
    let turnTitleEl = null;
    let turnSubEl = null;
    let sixPipsEl = null;
    let tokenEls = new Map(); // `${color}-${i}` -> button
    let hammerFxSeq = 0;

    function cellCenterPct(r, c) {
      return { x: ((c + 0.5) / 15) * 100, y: ((r + 0.5) / 15) * 100 };
    }

    function getTrackIndex(color, step) {
      return (COLOR_CFG[color].start + step) % 52;
    }

    function getTokenCoord(color, tokenIdx, step) {
      const cfg = COLOR_CFG[color];
      if (step === -1) return cellCenterPct(cfg.yard[tokenIdx][0], cfg.yard[tokenIdx][1]);
      if (step >= 0 && step <= 50) {
        const [r, c] = TRACK[getTrackIndex(color, step)];
        return cellCenterPct(r, c);
      }
      if (step >= 51 && step <= 55) {
        const [r, c] = cfg.homeStretch[step - 51];
        return cellCenterPct(r, c);
      }
      // Inside home triangle (slight spread per token)
      const [gr, gc] = cfg.goal;
      const spread = [[-0.24, -0.2], [0.24, -0.2], [-0.24, 0.2], [0.24, 0.2]][tokenIdx];
      return cellCenterPct(gr + spread[0], gc + spread[1]);
    }

    function renderDiceFace(btn, val) {
      const faces = [
        { value: 1, name: 'front' },
        { value: 2, name: 'right' },
        { value: 3, name: 'top' },
        { value: 4, name: 'bottom' },
        { value: 5, name: 'left' },
        { value: 6, name: 'back' },
      ];
      if (!btn.querySelector('.dice-cube')) {
        btn.innerHTML = `<span class="dice-cube" aria-hidden="true">${faces.map(({ value, name }) => {
          const pips = DICE_PIPS[value];
          return `<span class="dice-face face-${name}">${Array.from({ length: 9 }, (_, i) =>
            `<i class="${pips.includes(i) ? 'dice-pip' : ''}"></i>`
          ).join('')}</span>`;
        }).join('')}</span>`;
      }
      const orientations = {
        1: [0, 0], 2: [0, -90], 3: [90, 0],
        4: [-90, 0], 5: [0, 90], 6: [0, 180],
      };
      const [x, y] = orientations[val] || orientations[6];
      btn.style.setProperty('--dice-x', `${x}deg`);
      btn.style.setProperty('--dice-y', `${y}deg`);
      btn.setAttribute('aria-label', `Dice showing ${val}. Tap to roll.`);
    }

    function playHammerHit(pctX, pctY) {
      if (!fxLayer || !boardWrap) return;
      const fx = document.createElement('div');
      const fxId = `ludoHammer${++hammerFxSeq}`;
      fx.className = 'hammer-fx';
      fx.style.left = `${100 - pctX}%`;
      fx.style.top = `${100 - pctY}%`;
      fx.innerHTML = `
        <div class="hammer-ring"></div>
        <div class="hammer-flash"></div>
        <div class="hammer-sparks" aria-hidden="true">
          <i style="--dx:-20px;--dy:-15px"></i><i style="--dx:18px;--dy:-18px"></i>
          <i style="--dx:27px;--dy:5px"></i><i style="--dx:-25px;--dy:8px"></i>
          <i style="--dx:4px;--dy:-27px"></i><i style="--dx:8px;--dy:20px"></i>
        </div>
        <svg class="hammer-svg" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="${fxId}Metal" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f8fbff"/><stop offset=".35" stop-color="#9bacbb"/><stop offset=".68" stop-color="#526577"/><stop offset="1" stop-color="#d9e4ed"/></linearGradient>
            <linearGradient id="${fxId}Wood" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#70401e"/><stop offset=".45" stop-color="#c48a4e"/><stop offset="1" stop-color="#613617"/></linearGradient>
          </defs>
          <path d="M62 37 76 43 59 92Q56 98 51 95l-5-2q-4-2-2-7z" fill="url(#${fxId}Wood)" stroke="#402311" stroke-width="3"/>
          <path d="M17 17q0-5 6-5h55q7 0 7 7v15q0 6-7 6H23q-6 0-6-6z" fill="url(#${fxId}Metal)" stroke="#334155" stroke-width="3"/>
          <path d="M17 18q-3 2-3 7v7q0 7 7 8h9V13h-7q-4 0-6 5zm61-5h-8v27h10q5-1 5-7V20q0-7-7-7z" fill="#75899b" stroke="#334155" stroke-width="2.5"/>
          <path d="M29 17h39" stroke="#fff" stroke-opacity=".72" stroke-width="3" stroke-linecap="round"/>
        </svg>`;
      fxLayer.appendChild(fx);
      boardWrap.classList.remove('is-hit-shake');
      void boardWrap.offsetWidth;
      boardWrap.classList.add('is-hit-shake');
      setTimeout(() => fx.remove(), 620);
    }

    function renderSetup() {
      stopRoomSub();
      phase = 'setup';
      const canOnline = state.firebaseMode && window.RealtimeFirebase && isLoggedIn();
      const onlinePanelHtml = mode === 'online' ? `
        <div class="ludo-online-box">
          ${canOnline ? `
            <button type="button" class="primary" id="ludoCreateRoomBtn" ${onlineBusy ? 'disabled' : ''}>
              ${onlineBusy ? 'Creating room...' : `Create ${playerCount}P Room`}
            </button>
            <div class="ludo-online-divider">or join with code</div>
            <form id="ludoJoinForm" class="ludo-join-row">
              <input id="ludoCodeInput" class="ludo-code-input" maxlength="6" placeholder="ABC123" autocomplete="off" aria-label="Room code" />
              <button type="submit" class="ghost-btn" ${onlineBusy ? 'disabled' : ''}>Join</button>
            </form>
          ` : `
            <p class="ludo-turn-sub" style="white-space:normal;text-align:center;">Sign in with Google to create or join real-time online Ludo rooms.</p>
          `}
          ${onlineError ? `<p class="ludo-online-err">${escapeHtml(onlineError)}</p>` : ''}
        </div>` : `
        <button type="button" class="primary ludo-start-btn" id="ludoStartBtn">Play Ludo King</button>`;

      container.innerHTML = `
        <div class="ludo-setup">
          <div class="ludo-setup-emblem" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="32" height="32" fill="#fff">
              <path d="M5 18h14l1.5-9.5-5 3.5L12 5.5 8.5 12l-5-3.5L5 18zm1 2h12a1 1 0 0 0 0-2H6a1 1 0 0 0 0 2z"/>
            </svg>
          </div>
          <div>
            <h3>Ludo King</h3>
            <p>Play offline vs bots, pass &amp; play, or invite friends live by link.</p>
          </div>
          <div class="ludo-opt-group">
            <span class="ludo-opt-label">Players</span>
            <div class="ludo-seg" id="ludoPlayerCount">
              <button type="button" data-n="2" class="${playerCount === 2 ? 'is-active' : ''}">2P</button>
              <button type="button" data-n="3" class="${playerCount === 3 ? 'is-active' : ''}">3P</button>
              <button type="button" data-n="4" class="${playerCount === 4 ? 'is-active' : ''}">4P</button>
            </div>
          </div>
          <div class="ludo-opt-group">
            <span class="ludo-opt-label">Mode</span>
            <div class="ludo-seg" id="ludoMode">
              <button type="button" data-m="bot" class="${mode === 'bot' ? 'is-active' : ''}">Vs Bot</button>
              <button type="button" data-m="local" class="${mode === 'local' ? 'is-active' : ''}">Pass &amp; Play</button>
              <button type="button" data-m="online" class="${mode === 'online' ? 'is-active' : ''}">Online</button>
            </div>
          </div>
          ${onlinePanelHtml}
        </div>`;

      container.querySelectorAll('#ludoPlayerCount button').forEach((b) => {
        b.addEventListener('click', () => {
          playerCount = Number(b.dataset.n);
          sfx.tap();
          if (mode === 'online') renderSetup();
          else container.querySelectorAll('#ludoPlayerCount button').forEach((x) => x.classList.toggle('is-active', x === b));
        });
      });
      container.querySelectorAll('#ludoMode button').forEach((b) => {
        b.addEventListener('click', () => {
          mode = b.dataset.m;
          onlineError = '';
          sfx.tap();
          renderSetup();
        });
      });

      const startBtn = container.querySelector('#ludoStartBtn');
      if (startBtn) {
        startBtn.addEventListener('click', () => {
          sfx.ludoSix();
          startMatch();
        });
      }

      const createBtn = container.querySelector('#ludoCreateRoomBtn');
      if (createBtn) {
        createBtn.addEventListener('click', async () => {
          onlineError = '';
          onlineBusy = true;
          renderSetup();
          try {
            const room = await window.RealtimeFirebase.createLudoRoom(playerCount);
            onlineBusy = false;
            sfx.ludoSix();
            enterOnlineRoom(room);
          } catch (err) {
            onlineBusy = false;
            onlineError = err && err.message ? err.message : 'Could not create room.';
            renderSetup();
          }
        });
      }

      const joinForm = container.querySelector('#ludoJoinForm');
      if (joinForm) {
        joinForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          const val = String(container.querySelector('#ludoCodeInput').value || '').trim().toUpperCase();
          if (!val) return;
          await joinOnlineByCode(val);
        });
      }
    }

    async function joinOnlineByCode(rawCode) {
      if (!state.firebaseMode || !window.RealtimeFirebase || !isLoggedIn()) {
        mode = 'online';
        onlineError = 'Sign in with Google first to join this room.';
        renderSetup();
        return;
      }
      mode = 'online';
      onlineError = '';
      onlineBusy = true;
      renderSetup();
      try {
        const room = await window.RealtimeFirebase.joinLudoRoom(rawCode);
        onlineBusy = false;
        sfx.ludoOut();
        enterOnlineRoom(room);
      } catch (err) {
        onlineBusy = false;
        onlineError = err && err.message ? err.message : 'Could not join room.';
        renderSetup();
      }
    }

    function enterOnlineRoom(initialRoom) {
      stopRoomSub();
      onlineRoom = initialRoom;
      onlineCode = initialRoom.code;
      lastSeenSeq = initialRoom.state?.lastMove?.seq || 0;

      if (initialRoom.status === 'waiting') renderOnlineLobby(initialRoom);
      else mountOnlineBoard(initialRoom);

      roomUnsub = window.RealtimeFirebase.subscribeLudoRoom(
        onlineCode,
        (nextRoom) => {
          if (destroyed) return;
          if (!nextRoom) {
            onlineError = 'This room is no longer available.';
            renderSetup();
            return;
          }
          onlineRoom = nextRoom;
          if (nextRoom.status === 'waiting') {
            renderOnlineLobby(nextRoom);
            return;
          }
          if (!onlineBoardReady) {
            lastSeenSeq = nextRoom.state?.lastMove?.seq || 0;
            mountOnlineBoard(nextRoom);
            if (nextRoom.status === 'finished') {
              const winP = players.find((p) => p.color === nextRoom.state.winnerColor);
              if (winP) showVictory(winP);
            }
            return;
          }
          void syncOnlineUpdate(nextRoom);
        },
        (err) => {
          if (destroyed) return;
          onlineError = err.message || 'Connection lost.';
          toast(onlineError, 'error');
        }
      );
    }

    function renderOnlineLobby(room) {
      phase = 'setup';
      onlineBoardReady = false;
      const isHost = room.hostUid === state.uid;
      const seatsHtml = Array.from({ length: room.maxPlayers }, (_, i) => {
        const p = room.players[i];
        if (p) {
          const isYou = p.uid === state.uid;
          const isPHost = p.uid === room.hostUid;
          return `
            <div class="ludo-seat-row">
              <div class="ludo-seat-left">
                <span class="ludo-p-dot" style="background:${COLOR_CFG[p.color].hex}"></span>
                <span class="ludo-seat-name">${escapeHtml(p.name)}</span>
              </div>
              <div class="ludo-seat-tags">
                ${isPHost ? '<span class="game-tag is-new">Host</span>' : ''}
                ${isYou ? '<span class="game-tag">You</span>' : ''}
              </div>
            </div>`;
        }
        return `
          <div class="ludo-seat-row is-empty">
            <div class="ludo-seat-left">
              <span class="ludo-p-dot" style="background:var(--surface-3)"></span>
              <span>Waiting for friend...</span>
            </div>
          </div>`;
      }).join('');

      container.innerHTML = `
        <div class="ludo-lobby">
          <div class="ludo-head" style="width:100%;padding-right:4.5rem;">
            <h3>Ludo King <span class="ludo-mode-pill">Lobby · ${room.players.length}/${room.maxPlayers}</span></h3>
          </div>
          <div class="ludo-room-code-card">
            <span class="ludo-opt-label">Room Invite Code</span>
            <div class="ludo-room-code-val">${escapeHtml(room.code)}</div>
            <div class="ludo-invite-actions">
              <button type="button" class="primary" id="ludoCopyInvite">Copy Invite Link</button>
              <button type="button" class="ghost-btn" id="ludoShareInvite">Share</button>
            </div>
          </div>
          <div class="ludo-seat-list">${seatsHtml}</div>
          <div class="result-actions" style="margin-top:0.2rem;">
            ${isHost
              ? `<button type="button" class="primary" id="ludoHostStart" ${room.players.length < 2 ? 'disabled' : ''}>${room.players.length < 2 ? 'Need 2+ Players' : 'Start Match'}</button>`
              : `<span class="hint">Waiting for host to start the match...</span>`}
            <button type="button" class="ghost-btn" id="ludoLeaveLobby">Leave</button>
          </div>
          ${onlineError ? `<p class="ludo-online-err">${escapeHtml(onlineError)}</p>` : ''}
        </div>`;

      container.querySelector('#ludoCopyInvite').addEventListener('click', () => void copyInviteLink(room.code));
      container.querySelector('#ludoShareInvite').addEventListener('click', () => void shareInviteLink(room.code));
      container.querySelector('#ludoLeaveLobby').addEventListener('click', () => {
        sfx.tap();
        onlineError = '';
        renderSetup();
      });
      const hostStart = container.querySelector('#ludoHostStart');
      if (hostStart) {
        hostStart.addEventListener('click', async () => {
          hostStart.disabled = true;
          try {
            await window.RealtimeFirebase.startLudoRoom(room.code);
            sfx.ludoSix();
          } catch (err) {
            onlineError = err.message || 'Could not start match.';
            renderOnlineLobby(room);
          }
        });
      }
    }

    function myOnlineColor() {
      if (!onlineRoom) return null;
      const seat = onlineRoom.players.find((p) => p.uid === state.uid);
      return seat ? seat.color : null;
    }

    function buildBoardDom(pillText, isOnlineMatch) {
      container.innerHTML = `
        <div class="ludo-shell">
          <div class="ludo-head">
            <h3>Ludo King <span class="ludo-mode-pill">${escapeHtml(pillText)}</span></h3>
            ${isOnlineMatch ? '<button type="button" class="ghost-btn ludo-head-invite" id="ludoHeadInvite">Copy Link</button>' : ''}
          </div>
          <div class="ludo-players-bar" id="ludoPlayersBar">
            <div class="ludo-player-row is-top">
              ${['blue','red'].map((c) => {
                const p = players.find((pl) => pl.color === c);
                const initials = p ? p.name.replace(/\s*\(You\)$/, '').trim().slice(0, 1).toUpperCase() : c.slice(0, 1).toUpperCase();
                const seatStatus = p ? (p.name.endsWith('(You)') ? 'YOU' : (isOnlineMatch ? 'LIVE' : 'READY')) : 'OPEN SEAT';
                return `
                  <div class="ludo-p-badge${p ? '' : ' is-off'}" data-color="${c}" style="--pc:${COLOR_CFG[c].hex}">
                    <div class="ludo-p-topline"><span class="ludo-p-label">${COLOR_CFG[c].name}</span><span class="ludo-p-status">${seatStatus}</span></div>
                    <div class="ludo-p-main"><span class="ludo-p-avatar">${escapeHtml(initials)}</span><span class="ludo-p-name">${p ? escapeHtml(p.name) : 'Waiting for player'}</span><span class="ludo-p-home" data-home="${c}">${p ? '0/4' : '—'}</span></div>
                  </div>`;
              }).join('')}
            </div>
          <div class="ludo-board-wrap" id="ludoBoardWrap">
            <div class="ludo-board-art">
              <div class="ludo-grid">${buildBoardCellsHtml()}</div>
              <div class="ludo-yard y-green"><div class="ludo-yard-inner"><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span></div></div>
              <div class="ludo-yard y-yellow"><div class="ludo-yard-inner"><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span></div></div>
              <div class="ludo-yard y-red"><div class="ludo-yard-inner"><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span></div></div>
              <div class="ludo-yard y-blue"><div class="ludo-yard-inner"><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span><span class="ludo-yard-slot"></span></div></div>
              <div class="ludo-center" aria-hidden="true">
                <svg viewBox="0 0 100 100">
                  <polygon points="0,0 50,50 0,100" fill="#2e9e44"/>
                  <polygon points="0,0 100,0 50,50" fill="#eab308"/>
                  <polygon points="100,0 100,100 50,50" fill="#1e88e5"/>
                  <polygon points="0,100 100,100 50,50" fill="#e53935"/>
                  <circle cx="50" cy="50" r="10" fill="#fcfaf4" stroke="#1f2937" stroke-width="2"/>
                  <text x="50" y="54" text-anchor="middle" font-size="10" font-weight="800" fill="#1f2937">★</text>
                </svg>
              </div>
            </div>
            <div class="ludo-tokens-layer" id="ludoTokensLayer"></div>
            <div class="ludo-fx-layer" id="ludoFxLayer"></div>
          </div>
            <div class="ludo-player-row is-bottom">
              ${['yellow','green'].map((c) => {
                const p = players.find((pl) => pl.color === c);
                const initials = p ? p.name.replace(/\s*\(You\)$/, '').trim().slice(0, 1).toUpperCase() : c.slice(0, 1).toUpperCase();
                const seatStatus = p ? (p.name.endsWith('(You)') ? 'YOU' : (isOnlineMatch ? 'LIVE' : 'READY')) : 'OPEN SEAT';
                return `
                  <div class="ludo-p-badge${p ? '' : ' is-off'}" data-color="${c}" style="--pc:${COLOR_CFG[c].hex}">
                    <div class="ludo-p-topline"><span class="ludo-p-label">${COLOR_CFG[c].name}</span><span class="ludo-p-status">${seatStatus}</span></div>
                    <div class="ludo-p-main"><span class="ludo-p-avatar">${escapeHtml(initials)}</span><span class="ludo-p-name">${p ? escapeHtml(p.name) : 'Waiting for player'}</span><span class="ludo-p-home" data-home="${c}">${p ? '0/4' : '—'}</span></div>
                  </div>`;
              }).join('')}
            </div>
          </div>
          <div class="ludo-dock">
            <div class="ludo-status-col">
              <div class="ludo-turn-title">
                <span id="ludoTurnTitle">Your turn</span>
                <span class="ludo-six-pips" id="ludoSixPips" title="Consecutive 6s (3 forfeits turn)">
                  <span class="ludo-six-pip"></span><span class="ludo-six-pip"></span><span class="ludo-six-pip"></span>
                </span>
              </div>
              <div class="ludo-turn-sub" id="ludoTurnSub">Tap the dice to roll</div>
            </div>
            <button type="button" class="ludo-dice-btn" id="ludoDiceBtn"></button>
            <div class="ludo-dock-actions">
              <button type="button" class="ghost-btn" id="ludoNewBtn">${isOnlineMatch ? 'Leave' : 'Setup'}</button>
              ${isOnlineMatch ? '' : '<button type="button" class="ghost-btn" id="ludoRestartBtn">Restart</button>'}
            </div>
          </div>
        </div>`;

      boardWrap = container.querySelector('#ludoBoardWrap');
      tokensLayer = container.querySelector('#ludoTokensLayer');
      fxLayer = container.querySelector('#ludoFxLayer');
      diceBtn = container.querySelector('#ludoDiceBtn');
      turnTitleEl = container.querySelector('#ludoTurnTitle');
      turnSubEl = container.querySelector('#ludoTurnSub');
      sixPipsEl = container.querySelector('#ludoSixPips');

      players.forEach((p) => {
        p.tokens.forEach((_s, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `ludo-token t-${p.color}`;
          btn.setAttribute('aria-label', `${p.name} token ${idx + 1}`);
          btn.innerHTML = '<span class="ludo-token-disc"></span>';
          btn.addEventListener('click', () => onTokenClick(p.color, idx));
          tokensLayer.appendChild(btn);
          tokenEls.set(`${p.color}-${idx}`, btn);
        });
      });

      diceBtn.addEventListener('click', () => {
        if (isOnlineMatch) {
          void handleOnlineRoll();
        } else if (phase === 'roll' && !currentPlayer().isBot) {
          void handleRoll();
        }
      });
      const headInv = container.querySelector('#ludoHeadInvite');
      if (headInv) headInv.addEventListener('click', () => void copyInviteLink(onlineCode));
      const restartBtn = container.querySelector('#ludoRestartBtn');
      if (restartBtn) restartBtn.addEventListener('click', () => { sfx.tap(); startMatch(); });
      container.querySelector('#ludoNewBtn').addEventListener('click', () => { sfx.tap(); renderSetup(); });
    }

    function mountOnlineBoard(room) {
      onlineBoardReady = true;
      mode = 'online';
      activeColors = room.playerOrder.slice();
      players = room.players.map((p) => ({
        uid: p.uid,
        color: p.color,
        name: p.uid === state.uid ? `${p.name} (You)` : p.name,
        isBot: false,
        tokens: (room.state.tokens[p.color] || [-1, -1, -1, -1]).slice(),
      }));
      turnIdx = room.state.turnIdx || 0;
      diceVal = room.state.diceVal || 6;
      consecutiveSixes = room.state.consecutiveSixes || 0;
      finishedOrder = (room.state.finishedOrder || []).slice();
      phase = room.status === 'finished' ? 'over' : (room.state.phase || 'roll');
      stats = { captures: 0, homes: 0, turns: 0 };
      tokenEls.clear();

      buildBoardDom(`Online · ${room.code}`, true);
      renderDiceFace(diceBtn, diceVal);
      updateOnlineHud(room.state.lastMove?.text);
      updateTokenPositions(phase === 'pick' && currentPlayer()?.color === myOnlineColor() ? getLegalMoves(currentPlayer(), diceVal) : []);
    }

    function updateOnlineHud(subText) {
      const cur = currentPlayer();
      if (!cur) return;
      const myColor = myOnlineColor();
      const isMyTurn = cur.color === myColor;
      players.forEach((p) => {
        const badge = container.querySelector(`.ludo-p-badge[data-color="${p.color}"]`);
        if (badge) badge.classList.toggle('is-turn', p.color === cur.color && phase !== 'over');
        const homeEl = container.querySelector(`[data-home="${p.color}"]`);
        if (homeEl) homeEl.textContent = `${p.tokens.filter((s) => s === 56).length}/4`;
      });
      if (diceBtn) {
        diceBtn.style.setProperty('--dc', COLOR_CFG[cur.color].hex);
        diceBtn.disabled = phase !== 'roll' || !isMyTurn || onlineAnimating;
        diceBtn.classList.toggle('is-ready', phase === 'roll' && isMyTurn && !onlineAnimating);
      }
      if (turnTitleEl) turnTitleEl.textContent = isMyTurn ? 'Your turn' : `${cur.name}'s turn`;
      if (turnSubEl && subText !== undefined) turnSubEl.textContent = subText;
      if (sixPipsEl) {
        sixPipsEl.querySelectorAll('.ludo-six-pip').forEach((pip, i) => {
          pip.classList.toggle('is-on', i < consecutiveSixes);
        });
      }
    }

    async function syncOnlineUpdate(room) {
      const st = room.state;
      const lm = st.lastMove;
      const newSeq = lm ? lm.seq : 0;

      if (newSeq <= lastSeenSeq) {
        turnIdx = st.turnIdx;
        diceVal = st.diceVal;
        consecutiveSixes = st.consecutiveSixes;
        finishedOrder = (st.finishedOrder || []).slice();
        players.forEach((p) => { p.tokens = (st.tokens[p.color] || [-1,-1,-1,-1]).slice(); });
        phase = room.status === 'finished' ? 'over' : st.phase;
        renderDiceFace(diceBtn, diceVal);
        updateOnlineHud(lm?.text);
        updateTokenPositions(phase === 'pick' && currentPlayer()?.color === myOnlineColor() ? getLegalMoves(currentPlayer(), diceVal) : []);
        return;
      }

      lastSeenSeq = newSeq;
      onlineAnimating = true;

      if (lm.kind === 'roll' || lm.kind === 'forfeit' || lm.kind === 'pass') {
        diceBtn.classList.add('is-rolling');
        sfx.ludoDiceRoll();
        await wait(620);
        if (destroyed) return;
        diceBtn.classList.remove('is-rolling');
        renderDiceFace(diceBtn, lm.diceVal);
        if (lm.diceVal === 6) sfx.ludoSix();
      } else if (lm.kind === 'move' && typeof lm.tokenIdx === 'number') {
        const mover = players.find((p) => p.color === lm.color);
        const el = tokenEls.get(`${lm.color}-${lm.tokenIdx}`);
        if (mover) {
          const from = lm.fromStep;
          const to = lm.toStep;
          if (from === -1 && to === 0) {
            mover.tokens[lm.tokenIdx] = 0;
            sfx.ludoOut();
            if (el) el.classList.add('is-hop');
            updateTokenPositions();
            await wait(220);
            if (el) el.classList.remove('is-hop');
          } else if (from >= 0 && to > from) {
            for (let s = from + 1; s <= to; s += 1) {
              mover.tokens[lm.tokenIdx] = s;
              if (el) el.classList.add('is-hop');
              updateTokenPositions();
              sfx.ludoHop();
              await wait(135);
              if (el) el.classList.remove('is-hop');
              if (destroyed) return;
            }
          }
          if (to === 56) {
            sfx.ludoHome();
          } else if (lm.captured && lm.captured.length > 0) {
            const pos = cellCenterPct(TRACK[lm.captured[0].trackIdx][0], TRACK[lm.captured[0].trackIdx][1]);
            playHammerHit(pos.x, pos.y);
            sfx.ludoHammer();
            await wait(220);
            if (destroyed) return;
            lm.captured.forEach((cap) => {
              const vel = tokenEls.get(`${cap.color}-${cap.idx}`);
              if (vel) vel.classList.add('is-smashed');
            });
            await wait(200);
            if (destroyed) return;
            lm.captured.forEach((cap) => {
              const vel = tokenEls.get(`${cap.color}-${cap.idx}`);
              if (vel) vel.classList.remove('is-smashed');
            });
          } else if (to >= 0 && to <= 50 && SAFE_TRACK.has(getTrackIndex(lm.color, to))) {
            sfx.ludoSafe();
          }
        }
      }

      if (destroyed) return;
      turnIdx = st.turnIdx;
      diceVal = st.diceVal;
      consecutiveSixes = st.consecutiveSixes;
      finishedOrder = (st.finishedOrder || []).slice();
      players.forEach((p) => { p.tokens = (st.tokens[p.color] || [-1,-1,-1,-1]).slice(); });
      phase = room.status === 'finished' ? 'over' : st.phase;
      onlineAnimating = false;

      renderDiceFace(diceBtn, diceVal);
      updateOnlineHud(lm?.text);
      updateTokenPositions(phase === 'pick' && currentPlayer()?.color === myOnlineColor() ? getLegalMoves(currentPlayer(), diceVal) : []);

      if (room.status === 'finished') {
        sfx.ludoWin();
        const winP = players.find((p) => p.color === st.winnerColor) || players[0];
        await wait(650);
        if (!destroyed) showVictory(winP);
      }
    }

    function cloneTokensMap() {
      const out = { red: [-1,-1,-1,-1], green: [-1,-1,-1,-1], yellow: [-1,-1,-1,-1], blue: [-1,-1,-1,-1] };
      players.forEach((p) => { out[p.color] = p.tokens.slice(); });
      return out;
    }

    function nextActiveTurnIdx(fromIdx) {
      let next = fromIdx;
      let tries = 0;
      do {
        next = (next + 1) % players.length;
        tries += 1;
      } while (finishedOrder.includes(players[next].color) && tries <= players.length);
      return next;
    }

    async function handleOnlineRoll() {
      if (!onlineRoom || phase !== 'roll' || onlineAnimating || destroyed) return;
      const cur = currentPlayer();
      if (cur.color !== myOnlineColor()) return;

      onlineAnimating = true;
      diceBtn.disabled = true;
      diceBtn.classList.remove('is-ready');
      diceBtn.classList.add('is-rolling');
      sfx.ludoDiceRoll();
      updateOnlineHud('Rolling...');

      await wait(650);
      if (destroyed) return;

      const roll = 1 + Math.floor(Math.random() * 6);
      diceVal = roll;
      diceBtn.classList.remove('is-rolling');
      renderDiceFace(diceBtn, roll);
      if (roll === 6) sfx.ludoSix();

      const nextSeq = (onlineRoom.state?.lastMove?.seq || 0) + 1;
      let nextSixes = roll === 6 ? consecutiveSixes + 1 : 0;
      let nextTurn = turnIdx;
      let nextPhase = 'pick';
      let kind = 'roll';
      let text = `${cur.name} rolled ${roll}`;

      if (roll === 6 && nextSixes >= 3) {
        nextSixes = 0;
        nextTurn = nextActiveTurnIdx(turnIdx);
        nextPhase = 'roll';
        kind = 'forfeit';
        text = `${cur.name} rolled three 6s — turn skipped!`;
      } else {
        const legal = getLegalMoves(cur, roll);
        if (legal.length === 0) {
          nextPhase = 'roll';
          kind = 'pass';
          if (roll === 6) {
            text = `${cur.name} rolled 6 (no move) — rolls again`;
          } else {
            nextTurn = nextActiveTurnIdx(turnIdx);
            text = `${cur.name} rolled ${roll} — no moves`;
          }
        } else if (legal.length === 1) {
          consecutiveSixes = nextSixes;
          phase = 'pick';
          lastSeenSeq = nextSeq;
          onlineAnimating = false;
          await executeOnlineMove(cur, legal[0], roll, nextSeq);
          return;
        } else {
          text = `${cur.name} rolled ${roll} — pick a token`;
        }
      }

      const nextState = {
        turnIdx: nextTurn,
        diceVal: roll,
        phase: nextPhase,
        consecutiveSixes: nextSixes,
        tokens: cloneTokensMap(),
        finishedOrder: finishedOrder.slice(),
        winnerColor: null,
        lastMove: { seq: nextSeq, kind, color: cur.color, diceVal: roll, text },
      };

      lastSeenSeq = nextSeq;
      turnIdx = nextTurn;
      consecutiveSixes = nextSixes;
      phase = nextPhase;
      onlineAnimating = false;
      updateOnlineHud(text);
      updateTokenPositions(phase === 'pick' && currentPlayer()?.color === myOnlineColor() ? getLegalMoves(currentPlayer(), roll) : []);

      try {
        await window.RealtimeFirebase.updateLudoRoomState(onlineCode, nextState);
      } catch (err) {
        toast(err.message || 'Sync error', 'error');
      }
    }

    async function executeOnlineMove(player, idx, roll, baseSeq = null) {
      if (!onlineRoom || destroyed) return;
      onlineAnimating = true;
      phase = 'moving';
      updateTokenPositions();

      const el = tokenEls.get(`${player.color}-${idx}`);
      const fromStep = player.tokens[idx];
      let bonusTurn = roll === 6;

      if (fromStep === -1) {
        player.tokens[idx] = 0;
        sfx.ludoOut();
        if (el) el.classList.add('is-hop');
        updateTokenPositions();
        await wait(220);
        if (el) el.classList.remove('is-hop');
      } else {
        for (let s = 1; s <= roll; s += 1) {
          player.tokens[idx] = fromStep + s;
          if (el) el.classList.add('is-hop');
          updateTokenPositions();
          sfx.ludoHop();
          await wait(140);
          if (el) el.classList.remove('is-hop');
          if (destroyed) return;
          await wait(30);
        }
      }
      if (destroyed) return;

      const toStep = player.tokens[idx];
      const captured = [];
      let text = `${player.name} moved ${roll}`;

      if (toStep === 56) {
        bonusTurn = true;
        stats.homes += 1;
        sfx.ludoHome();
        text = `${player.name} brought a token HOME!`;
      } else if (toStep >= 0 && toStep <= 50) {
        const globalIdx = getTrackIndex(player.color, toStep);
        if (SAFE_TRACK.has(globalIdx)) {
          sfx.ludoSafe();
        } else {
          players.forEach((op) => {
            if (op.color === player.color) return;
            op.tokens.forEach((os, oIdx) => {
              if (os >= 0 && os <= 50 && getTrackIndex(op.color, os) === globalIdx) {
                captured.push({ color: op.color, idx: oIdx, trackIdx: globalIdx });
              }
            });
          });
          if (captured.length > 0) {
            bonusTurn = true;
            stats.captures += captured.length;
            text = `${player.name} smashed a token!`;
            const pos = cellCenterPct(TRACK[globalIdx][0], TRACK[globalIdx][1]);
            playHammerHit(pos.x, pos.y);
            await wait(310);
            if (destroyed) return;
            sfx.ludoHammer();
            captured.forEach((cap) => {
              const vel = tokenEls.get(`${cap.color}-${cap.idx}`);
              if (vel) vel.classList.add('is-smashed');
            });
            await wait(290);
            if (destroyed) return;
            captured.forEach((cap) => {
              const victimP = players.find((p) => p.color === cap.color);
              if (victimP) victimP.tokens[cap.idx] = -1;
              const vel = tokenEls.get(`${cap.color}-${cap.idx}`);
              if (vel) vel.classList.remove('is-smashed');
            });
            updateTokenPositions();
          }
        }
      }

      let nextStatus = 'playing';
      let winnerColor = null;
      if (player.tokens.every((s) => s === 56) && !finishedOrder.includes(player.color)) {
        finishedOrder.push(player.color);
        if (finishedOrder.length === 1) {
          nextStatus = 'finished';
          winnerColor = player.color;
          text = `${player.name} won the match!`;
        }
      }

      const nextTurn = nextStatus === 'finished' ? turnIdx : (bonusTurn ? turnIdx : nextActiveTurnIdx(turnIdx));
      const nextSixes = bonusTurn && roll === 6 ? consecutiveSixes : 0;
      const seq = (baseSeq ?? (onlineRoom.state?.lastMove?.seq || 0)) + 1;

      const nextState = {
        turnIdx: nextTurn,
        diceVal: roll,
        phase: 'roll',
        consecutiveSixes: nextSixes,
        tokens: cloneTokensMap(),
        finishedOrder: finishedOrder.slice(),
        winnerColor,
        lastMove: { seq, kind: 'move', color: player.color, diceVal: roll, tokenIdx: idx, fromStep, toStep, captured, text },
      };

      lastSeenSeq = seq;
      turnIdx = nextTurn;
      consecutiveSixes = nextSixes;
      phase = nextStatus === 'finished' ? 'over' : 'roll';
      onlineAnimating = false;
      updateOnlineHud(text);
      updateTokenPositions();

      try {
        await window.RealtimeFirebase.updateLudoRoomState(onlineCode, nextState, nextStatus);
      } catch (err) {
        toast(err.message || 'Sync error', 'error');
      }

      if (nextStatus === 'finished') {
        sfx.ludoWin();
        await wait(650);
        if (!destroyed) showVictory(player);
      }
    }

    function buildBoardCellsHtml() {
      const cells = [];
      for (let r = 0; r < 15; r += 1) {
        for (let c = 0; c < 15; c += 1) {
          let cls = 'ludo-cell';
          let text = '';
          // Colored home stretches
          if (c === 7 && r >= 9 && r <= 13) cls += ' c-red';
          else if (r === 7 && c >= 1 && c <= 5) cls += ' c-green';
          else if (c === 7 && r >= 1 && r <= 5) cls += ' c-yellow';
          else if (r === 7 && c >= 9 && c <= 13) cls += ' c-blue';

          // Start squares (colored + star)
          for (const key of Object.keys(COLOR_CFG)) {
            const cfg = COLOR_CFG[key];
            const [sr, sc] = TRACK[cfg.start];
            if (r === sr && c === sc) cls += ` c-${key} c-star`;
            if (r === cfg.arrow[0] && c === cfg.arrow[1]) {
              cls += ` c-${key} c-arrow`;
              text = cfg.arrow[2];
            }
          }
          // Star safe squares
          for (const si of STAR_TRACK) {
            const [sr, sc] = TRACK[si];
            if (r === sr && c === sc) cls += ' c-star';
          }
          cells.push(`<div class="${cls}">${text}</div>`);
        }
      }
      return cells.join('');
    }

    function startMatch() {
      activeColors = playerCount === 2 ? ['red', 'yellow'] : playerCount === 3 ? ['red', 'green', 'yellow'] : ['red', 'green', 'yellow', 'blue'];
      players = activeColors.map((color, idx) => ({
        color,
        name: mode === 'bot'
          ? (idx === 0 ? 'You' : `${COLOR_CFG[color].name} Bot`)
          : `P${idx + 1} ${COLOR_CFG[color].name}`,
        isBot: mode === 'bot' && idx > 0,
        tokens: [-1, -1, -1, -1],
      }));
      turnIdx = 0;
      diceVal = 6;
      consecutiveSixes = 0;
      finishedOrder = [];
      stats = { captures: 0, homes: 0, turns: 0 };
      tokenEls.clear();

      buildBoardDom(mode === 'bot' ? 'Vs AI' : 'Pass & Play', false);
      renderDiceFace(diceBtn, 6);
      updateTokenPositions();
      beginTurn();
    }

    function currentPlayer() {
      return players[turnIdx];
    }

    function updateHud(subText) {
      const cur = currentPlayer();
      players.forEach((p) => {
        const badge = container.querySelector(`.ludo-p-badge[data-color="${p.color}"]`);
        if (badge) badge.classList.toggle('is-turn', p.color === cur.color && phase !== 'over');
        const homeEl = container.querySelector(`[data-home="${p.color}"]`);
        if (homeEl) homeEl.textContent = `${p.tokens.filter((s) => s === 56).length}/4`;
      });
      if (diceBtn) {
        diceBtn.style.setProperty('--dc', COLOR_CFG[cur.color].hex);
        diceBtn.disabled = phase !== 'roll' || cur.isBot;
        diceBtn.classList.toggle('is-ready', phase === 'roll' && !cur.isBot);
      }
      if (turnTitleEl) turnTitleEl.textContent = `${cur.name}'s turn`;
      if (turnSubEl && subText !== undefined) turnSubEl.textContent = subText;
      if (sixPipsEl) {
        sixPipsEl.querySelectorAll('.ludo-six-pip').forEach((pip, i) => {
          pip.classList.toggle('is-on', i < consecutiveSixes);
        });
      }
    }

    function updateTokenPositions(movableIndices = []) {
      const cur = currentPlayer();
      // Group tokens sharing the same track/home square so stacked gotis fan neatly
      const groups = new Map();
      players.forEach((p) => {
        p.tokens.forEach((step, idx) => {
          if (step === -1 || step === 56) return;
          const key = step <= 50 ? `T${getTrackIndex(p.color, step)}` : `H${p.color}${step}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ color: p.color, idx });
        });
      });

      players.forEach((p) => {
        p.tokens.forEach((step, idx) => {
          const el = tokenEls.get(`${p.color}-${idx}`);
          if (!el) return;
          const base = getTokenCoord(p.color, idx, step);
          let ox = 0;
          let oy = 0;
          let scale = 1;
          if (step >= 0 && step <= 55) {
            const key = step <= 50 ? `T${getTrackIndex(p.color, step)}` : `H${p.color}${step}`;
            const grp = groups.get(key) || [];
            if (grp.length > 1) {
              const pos = grp.findIndex((g) => g.color === p.color && g.idx === idx);
              const angle = (pos / grp.length) * Math.PI * 2;
              const rad = grp.length === 2 ? 1.45 : 1.75;
              ox = Math.cos(angle) * rad;
              oy = Math.sin(angle) * rad;
              scale = grp.length === 2 ? 0.84 : 0.76;
            }
          }
          el.style.left = `${base.x + ox}%`;
          el.style.top = `${base.y + oy}%`;
          el.style.transform = `translate(-50%, -50%) scale(${scale})`;
          el.classList.toggle('is-home', step === 56);
          const myActiveTurn = mode === 'online'
            ? (p.color === myOnlineColor() && p.color === cur.color)
            : (p.color === cur.color && !cur.isBot);
          const isMovable = phase === 'pick' && myActiveTurn && movableIndices.includes(idx);
          el.classList.toggle('is-movable', isMovable);
        });
      });
    }

    function getLegalMoves(player, roll) {
      const legal = [];
      player.tokens.forEach((step, idx) => {
        if (step === -1 && roll === 6) legal.push(idx);
        else if (step >= 0 && step + roll <= 56) legal.push(idx);
      });
      return legal;
    }

    function beginTurn() {
      if (destroyed || phase === 'over') return;
      const cur = currentPlayer();
      if (finishedOrder.includes(cur.color)) {
        advanceTurn();
        return;
      }
      phase = 'roll';
      updateTokenPositions();
      updateHud(cur.isBot ? 'Bot is rolling...' : 'Tap the dice to roll');
      if (cur.isBot) {
        void wait(520).then(() => {
          if (!destroyed && phase === 'roll') void handleRoll();
        });
      }
    }

    function advanceTurn() {
      consecutiveSixes = 0;
      let tries = 0;
      do {
        turnIdx = (turnIdx + 1) % players.length;
        tries += 1;
      } while (finishedOrder.includes(currentPlayer().color) && tries <= players.length);
      beginTurn();
    }

    async function handleRoll() {
      if (phase !== 'roll' || destroyed) return;
      const cur = currentPlayer();
      phase = 'rolling';
      if (cur.color === 'red') stats.turns += 1;
      diceBtn.disabled = true;
      diceBtn.classList.remove('is-ready');
      diceBtn.classList.add('is-rolling');
      sfx.ludoDiceRoll();
      updateHud('Rolling...');

      await wait(650);
      if (destroyed) return;

      diceVal = 1 + Math.floor(Math.random() * 6);
      diceBtn.classList.remove('is-rolling');
      renderDiceFace(diceBtn, diceVal);

      if (diceVal === 6) {
        consecutiveSixes += 1;
        sfx.ludoSix();
        if (consecutiveSixes >= 3) {
          updateHud('Three 6s in a row — turn forfeited!');
          await wait(850);
          if (destroyed) return;
          advanceTurn();
          return;
        }
      } else {
        consecutiveSixes = 0;
      }

      const legal = getLegalMoves(cur, diceVal);
      if (legal.length === 0) {
        updateHud(`Rolled ${diceVal} — no legal moves`);
        await wait(680);
        if (destroyed) return;
        if (diceVal === 6) beginTurn();
        else advanceTurn();
        return;
      }

      phase = 'pick';
      updateTokenPositions(legal);

      if (cur.isBot) {
        updateHud(`Bot rolled ${diceVal}...`);
        await wait(380);
        if (destroyed) return;
        const pick = chooseBotMove(cur, legal, diceVal);
        void executeMove(cur, pick, diceVal);
        return;
      }

      if (legal.length === 1) {
        updateHud(`Rolled ${diceVal} — auto-moving`);
        await wait(240);
        if (destroyed) return;
        void executeMove(cur, legal[0], diceVal);
        return;
      }

      updateHud(`Rolled ${diceVal} — tap a glowing token`);
    }

    function chooseBotMove(player, legal, roll) {
      let bestIdx = legal[0];
      let bestScore = -999;
      for (const idx of legal) {
        const step = player.tokens[idx];
        let s = 0;
        if (step === -1 && roll === 6) s += 85;
        else {
          const next = step + roll;
          if (next === 56) s += 160;
          else if (next <= 50) {
            const globalIdx = getTrackIndex(player.color, next);
            const canCapture = players.some(
              (op) => op.color !== player.color && !SAFE_TRACK.has(globalIdx) &&
                op.tokens.some((os) => os >= 0 && os <= 50 && getTrackIndex(op.color, os) === globalIdx)
            );
            if (canCapture) s += 200;
            if (SAFE_TRACK.has(globalIdx)) s += 55;
            s += next * 0.6;
          } else {
            s += 75 + next * 0.5;
          }
        }
        if (s > bestScore) { bestScore = s; bestIdx = idx; }
      }
      return bestIdx;
    }

    function onTokenClick(color, idx) {
      if (phase !== 'pick' || destroyed) return;
      const cur = currentPlayer();
      if (mode === 'online') {
        if (onlineAnimating || cur.color !== myOnlineColor() || cur.color !== color) return;
        const legal = getLegalMoves(cur, diceVal);
        if (!legal.includes(idx)) return;
        void executeOnlineMove(cur, idx, diceVal);
        return;
      }
      if (cur.color !== color || cur.isBot) return;
      const legal = getLegalMoves(cur, diceVal);
      if (!legal.includes(idx)) return;
      void executeMove(cur, idx, diceVal);
    }

    async function executeMove(player, idx, roll) {
      phase = 'moving';
      updateTokenPositions();
      const el = tokenEls.get(`${player.color}-${idx}`);
      const startStep = player.tokens[idx];
      let bonusTurn = roll === 6;

      if (startStep === -1) {
        player.tokens[idx] = 0;
        sfx.ludoOut();
        if (el) { el.classList.add('is-hop'); }
        updateTokenPositions();
        await wait(240);
        if (el) el.classList.remove('is-hop');
        if (destroyed) return;
      } else {
        for (let s = 1; s <= roll; s += 1) {
          player.tokens[idx] = startStep + s;
          if (el) el.classList.add('is-hop');
          updateTokenPositions();
          sfx.ludoHop();
          await wait(140);
          if (el) el.classList.remove('is-hop');
          if (destroyed) return;
          await wait(35);
          if (destroyed) return;
        }
      }

      const finalStep = player.tokens[idx];

      // Check home completion
      if (finalStep === 56) {
        bonusTurn = true;
        sfx.ludoHome();
        if (player.color === 'red') stats.homes += 1;
        updateHud(`${player.name} brought a token HOME!`);
        await wait(360);
        if (destroyed) return;
      } else if (finalStep >= 0 && finalStep <= 50) {
        const globalIdx = getTrackIndex(player.color, finalStep);
        if (SAFE_TRACK.has(globalIdx)) {
          sfx.ludoSafe();
        } else {
          // Check capture on non-safe tile
          const victims = [];
          players.forEach((op) => {
            if (op.color === player.color) return;
            op.tokens.forEach((os, oIdx) => {
              if (os >= 0 && os <= 50 && getTrackIndex(op.color, os) === globalIdx) {
                victims.push({ player: op, idx: oIdx });
              }
            });
          });
          if (victims.length > 0) {
            bonusTurn = true;
            if (player.color === 'red') stats.captures += victims.length;
            const [tr, tc] = TRACK[globalIdx];
            const pos = cellCenterPct(tr, tc);
            updateHud(`${player.name} smashed ${victims[0].player.name}!`);
            playHammerHit(pos.x, pos.y);
            sfx.ludoHammer();
            await wait(220);
            if (destroyed) return;
            victims.forEach((v) => {
              const vel = tokenEls.get(`${v.player.color}-${v.idx}`);
              if (vel) vel.classList.add('is-smashed');
            });
            await wait(200);
            if (destroyed) return;
            victims.forEach((v) => {
              v.player.tokens[v.idx] = -1;
              const vel = tokenEls.get(`${v.player.color}-${v.idx}`);
              if (vel) vel.classList.remove('is-smashed');
            });
            updateTokenPositions();
            await wait(180);
            if (destroyed) return;
          }
        }
      }

      // Check win condition
      if (player.tokens.every((s) => s === 56) && !finishedOrder.includes(player.color)) {
        finishedOrder.push(player.color);
        if (finishedOrder.length === 1) {
          phase = 'over';
          sfx.ludoWin();
          updateHud(`${player.name} wins the match!`);
          await wait(700);
          if (destroyed) return;
          showVictory(player);
          return;
        }
      }

      if (bonusTurn) {
        updateHud(`${player.name} earned a bonus roll!`);
        await wait(260);
        if (destroyed) return;
        beginTurn();
      } else {
        advanceTurn();
      }
    }

    function showVictory(winner) {
      const p1 = mode === 'online' ? (players.find((p) => p.uid === state.uid) || players[0]) : players[0];
      const p1Won = winner.color === p1.color;
      const p1Homes = p1.tokens.filter((s) => s === 56).length;
      const rawScore = Math.min(500, Math.max(0, (p1Won ? 250 : 60) + p1Homes * 40 + stats.captures * 35));
      const subtitle = `${p1Homes}/4 home · ${stats.captures} hammer hit${stats.captures === 1 ? '' : 's'}`;

      container.innerHTML = `
        <div class="result-block">
          <div class="result-kicker">Ludo King Match Complete</div>
          <div class="headline">${escapeHtml(winner.name)} Won!</div>
          <p class="result-sub">${escapeHtml(subtitle)} · ${rawScore} match pts</p>
          <div class="result-actions">
            <button class="primary" id="ludoSaveScore" type="button">Save to Leaderboard</button>
            <button class="ghost-btn" id="ludoReplay" type="button">Play Again</button>
          </div>
        </div>`;

      container.querySelector('#ludoSaveScore').addEventListener('click', () => {
        stopRoomSub();
        void finishGame('ludo_king', rawScore, `${rawScore} pts`, session, winner.name + ' won');
      });
      container.querySelector('#ludoReplay').addEventListener('click', () => {
        sfx.tap();
        renderSetup();
      });
    }

    if (state.pendingLudoCode) {
      const codeToJoin = state.pendingLudoCode;
      state.pendingLudoCode = null;
      try { sessionStorage.removeItem('rta_pending_ludo'); } catch { /* ignore */ }
      void joinOnlineByCode(codeToJoin);
    } else {
      renderSetup();
    }

    return () => {
      destroyed = true;
      stopRoomSub();
      timers.forEach(clearTimeout);
    };
  }

  // ---------- Play Tab: Icons, Metadata & Grid ----------
  const ICONS = {
    reaction_time: '<path d="M13 2L3 14h8l-1 8 10-12h-8l1-8z"/>',
    click_speed: '<path d="M9 9l5 12 1.8-5.2L21 14 9 9z"/><path d="M7.2 2.2L8 5.1M5.1 8l-2.9-.8M14 4.1L12 6M6 12l-1.9 2"/>',
    quick_math: '<rect x="4" y="3" width="16" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="13" x2="10" y2="13"/><line x1="14" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="10" y2="17"/><line x1="14" y1="17" x2="16" y2="17"/>',
    aim_trainer: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>',
    memory_sequence: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5" fill="currentColor" opacity=".35"/>',
    typing_sprint: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/>',
    stroop_rush: '<circle cx="9.5" cy="12" r="5.5"/><circle cx="14.5" cy="12" r="5.5"/>',
    number_rush: '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
    dodge_arena: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/><circle cx="19" cy="7" r="2" fill="currentColor"/>',
    chroma_spot: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
    word_dash: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/>',
    vector_snake: '<path d="M4 17h6a2 2 0 0 0 2-2V9a2 2 0 0 1 2-2h5"/><circle cx="19" cy="7" r="1.6" fill="currentColor"/>',
    ludo_king: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.3" fill="currentColor"/>',
  };

  const GAME_META = {
    reaction_time:   { label: 'Reaction Time',     cat: 'reflex',    duration: '3 rounds', blurb: 'Average your reaction across 3 unpredictable green-signal rounds.' },
    click_speed:     { label: 'Click Speed',       cat: 'reflex',    duration: '5s',       blurb: 'Pure tapping velocity — rack up as many clicks as you can.' },
    quick_math:      { label: 'Quick Math Sprint', cat: 'mind',      duration: '30s',      blurb: 'Non-repeating arithmetic, division, squares, and missing-number drills.' },
    aim_trainer:     { label: 'Aim Trainer',       cat: 'precision', duration: '15s',      blurb: 'Zero-latency snap shots on dynamically sized and spaced targets.' },
    memory_sequence: { label: 'Memory Grid',       cat: 'mind',      duration: 'Endless',  blurb: 'Audio-visual tile patterns that speed up as your streak grows.' },
    typing_sprint:   { label: 'Typing Sprint',     cat: 'precision', duration: '20s',      blurb: '64 varied sentences in a no-repeat deck. Flow beats frantic speed.' },
    stroop_rush:     { label: 'Color Clash',       cat: 'mind',      duration: '25s',      blurb: '6 colors with mid-run rule switches between ink color and word text.' },
    number_rush:     { label: '1-to-25 Grid',      cat: 'precision', duration: 'Speedrun', blurb: 'Scan and tap 1 through 25 in strict order as fast as possible.' },
    dodge_arena:     { label: 'Orbital Dodge',     cat: 'arcade',    duration: 'Endless',  blurb: 'Dodge telegraphed hazards, dodge fast darts, and scoop gold orbs.' },
    chroma_spot:     { label: 'Chroma Spot',       cat: 'mind',      duration: '30s',      blurb: 'Spot the single subtly shifted shade across endless color palettes.', isNew: true },
    word_dash:       { label: 'Word Dash',         cat: 'mind',      duration: '45s',      blurb: 'Unscramble 88 fresh themed words via tap or keyboard before time ends.', isNew: true },
    vector_snake:    { label: 'Vector Snake',      cat: 'arcade',    duration: 'Endless',  blurb: 'Classic crisp arcade Snake with golden bonus orbs & swipe controls.', isNew: true },
    ludo_king:       { label: 'Ludo King',         cat: 'arcade',    duration: 'Online / Local', blurb: 'Real-time online rooms via invite link, Vs Bot, or Pass & Play with hammer-hit captures.', isNew: true },
  };

  async function ensureGamesLoaded() {
    if (state.games.length === 0) {
      state.games = await api('/api/games');
    }
    return state.games;
  }

  let lastBestMap = new Map();

  async function renderGameGrid(useCachedRanks = false) {
    const grid = $('#gameGrid');
    const summaryEl = $('#playSummary');
    if (!useCachedRanks) grid.innerHTML = '<p class="hint">Loading games...</p>';
    try {
      const games = await ensureGamesLoaded();
      let bestMap = lastBestMap;
      if (isLoggedIn()) {
        const ranks = await Promise.all(
          games.map((g) => fetchRankCached(g.id, 'alltime').then((r) => [g.id, r]).catch(() => [g.id, null]))
        );
        bestMap = new Map(ranks);
        lastBestMap = bestMap;
      } else {
        bestMap = new Map();
      }

      // Update mastery summary
      if (isLoggedIn() && summaryEl) {
        const rankedCount = games.filter((g) => bestMap.get(g.id)?.ranked).length;
        $('#playRankedCount').textContent = String(rankedCount);
        $('#playProgressFill').style.width = `${Math.round((rankedCount / games.length) * 100)}%`;
        summaryEl.hidden = false;
      } else if (summaryEl) {
        summaryEl.hidden = true;
      }

      const filtered = state.activeCategory === 'all'
        ? games
        : games.filter((g) => (GAME_META[g.id]?.cat || 'arcade') === state.activeCategory);

      grid.innerHTML = '';
      for (const game of filtered) {
        const meta = GAME_META[game.id] || {};
        const best = bestMap.get(game.id);
        const hasBest = Boolean(best && best.ranked);
        const bestText = hasBest
          ? `${best.rawFormatted || best.points} · #${best.rank}${best.localOnly ? ' (local)' : ''}`
          : 'Unranked';
        const card = document.createElement('div');
        card.className = 'game-card';
        card.setAttribute('role', 'button');
        card.tabIndex = 0;
        card.innerHTML = `
          <div class="game-card-top">
            <span class="game-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[game.id] || ''}</svg>
            </span>
            <div class="game-badges">
              ${meta.isNew ? '<span class="game-tag is-new">New</span>' : ''}
              <span class="game-tag">${escapeHtml(meta.duration || '')}</span>
            </div>
          </div>
          <h3>${escapeHtml(game.label)}</h3>
          <p>${escapeHtml(meta.blurb || '')}</p>
          <div class="game-card-foot">
            <span class="best ${hasBest ? 'has-best' : ''}">${escapeHtml(bestText)}</span>
            <span class="play-cta">Play <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg></span>
          </div>`;
        card.addEventListener('click', () => openGameModal(game.id));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openGameModal(game.id); }
        });
        grid.appendChild(card);
      }
    } catch (err) {
      grid.innerHTML = `<p class="hint">Could not load games: ${escapeHtml(err.message)}</p>`;
    }
  }

  // ---------- Shared Ledger & Podium Renderers ----------
  function isCurrentUserEntry(entry) {
    return state.uid
      ? entry.userId === state.uid
      : Boolean(state.username && entry.username === state.username);
  }

  function renderPodium(container, entries) {
    if (!container) return;
    if (entries.length < 3) {
      container.hidden = true;
      container.innerHTML = '';
      return;
    }
    // Display order: #2 left, #1 center, #3 right
    const order = [entries[1], entries[0], entries[2]];
    container.innerHTML = order.map((entry) => {
      const medal = entry.rank === 1 ? '#1' : entry.rank === 2 ? '#2' : '#3';
      return `
        <div class="podium-slot place-${entry.rank}">
          <span class="podium-medal">${medal}</span>
          <div class="podium-name">${escapeHtml(entry.username)}${isCurrentUserEntry(entry) ? ' · you' : ''}</div>
          <div class="podium-points">${entry.points} pts</div>
          ${entry.rawFormatted ? `<div class="podium-raw">${escapeHtml(entry.rawFormatted)}</div>` : ''}
        </div>`;
    }).join('');
    container.hidden = false;
  }

  function renderLedger(container, entries, { flash = false, skipTopThree = false } = {}) {
    if (!entries.length) {
      container.innerHTML = '<p class="ledger-empty">No scores yet for this period — be the first to claim #1.</p>';
      return;
    }
    const list = skipTopThree && entries.length >= 3 ? entries.slice(3) : entries;
    if (!list.length) {
      container.innerHTML = '<p class="ledger-empty">Top 3 are on the podium above — play to join the board.</p>';
      return;
    }
    container.innerHTML = '';
    for (const entry of list) {
      const isYou = isCurrentUserEntry(entry);
      const row = document.createElement('div');
      row.className = 'ledger-row' + (flash ? ' flash' : '') + (isYou ? ' is-you' : '');
      row.dataset.rank = String(entry.rank);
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

  // ---------- Leaderboard Tab ----------
  function populateScopeOptions(games) {
    const select = $('#lbScope');
    if (select.options.length > 0) return;
    const optGlobal = document.createElement('option');
    optGlobal.value = 'global';
    optGlobal.textContent = 'Global (all 13 games)';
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
    if (!isLoggedIn()) { banner.hidden = true; return; }
    try {
      const myRank = await fetchRankCached(scope, period);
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
    try { populateScopeOptions(await ensureGamesLoaded()); } catch { /* ignore */ }
    const scope = $('#lbScope').value || 'global';
    const period = $('#lbPeriod').value;
    const table = $('#lbTable');
    const podium = $('#lbPodium');
    const banner = $('#myLbRank');
    const liveEl = $('#lbLive');
    const liveText = $('#lbLiveText');

    if (state.firebaseMode && window.RealtimeFirebase) {
      if (state.fbUnsub) { state.fbUnsub(); state.fbUnsub = null; }
      table.innerHTML = '<p class="ledger-empty">Loading live standings...</p>';
      podium.hidden = true;
      liveText.textContent = 'Live Cloud Firestore sync';
      liveEl.hidden = false;

      let firstSnapshot = true;
      state.fbUnsub = window.RealtimeFirebase.subscribeLeaderboard(
        scope,
        period,
        20,
        (snapshot) => {
          renderPodium(podium, snapshot.entries);
          renderLedger(table, snapshot.entries, { flash: !firstSnapshot, skipTopThree: true });
          firstSnapshot = false;
          void updateRankBanner(scope, period);
        },
        (err) => {
          podium.hidden = true;
          table.innerHTML = `<p class="ledger-empty">Could not load live standings: ${escapeHtml(err.message)}</p>`;
          banner.hidden = true;
        }
      );
      return;
    }

    if (!liveUpdate) table.innerHTML = '<p class="ledger-empty">Loading...</p>';
    try {
      const snapshot = await api(`/api/leaderboard/${encodeURIComponent(scope)}?period=${period}&limit=20`);
      renderPodium(podium, snapshot.entries);
      renderLedger(table, snapshot.entries, { flash: liveUpdate, skipTopThree: true });
      liveText.textContent = state.staticMode ? 'Live tab sync (local storage)' : 'Live SSE sync';
      liveEl.hidden = false;
      await updateRankBanner(scope, period);
    } catch (err) {
      podium.hidden = true;
      table.innerHTML = `<p class="ledger-empty">${escapeHtml(err.message)}</p>`;
      banner.hidden = true;
    }
  }

  function wireLeaderboardControls() {
    $('#lbScope').addEventListener('change', () => loadLeaderboard());
    $('#lbPeriod').addEventListener('change', () => loadLeaderboard());
  }

  // ---------- Stats Tab ----------
  async function loadStats() {
    const kpiEl = $('#statsKpis');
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
    kpiEl.innerHTML = '';
    historyEl.innerHTML = '';
    try {
      const games = await ensureGamesLoaded();
      const scopes = [{ id: 'global', label: 'Global Total' }, ...games];
      const results = await Promise.all(
        scopes.map((s) => fetchRankCached(s.id, 'alltime').then((r) => Object.assign({}, r, { id: s.id, label: s.label })))
      );

      const globalRes = results[0];
      const gameResults = results.slice(1);
      const rankedGames = gameResults.filter((r) => r.ranked);
      const bestRank = rankedGames.length ? Math.min(...rankedGames.map((r) => r.rank)) : null;

      kpiEl.innerHTML = `
        <div class="kpi-card is-accent">
          <div class="label">Global Rank</div>
          <div class="value">${globalRes.ranked ? `#${globalRes.rank}` : '—'}</div>
          <div class="sub">${globalRes.ranked ? `of ${globalRes.totalRanked} players` : 'Play a game to rank'}</div>
        </div>
        <div class="kpi-card">
          <div class="label">Total Points</div>
          <div class="value">${globalRes.ranked ? globalRes.points : 0}</div>
          <div class="sub">Sum of personal bests</div>
        </div>
        <div class="kpi-card">
          <div class="label">Games Ranked</div>
          <div class="value">${rankedGames.length} / ${games.length}</div>
          <div class="sub">${games.length - rankedGames.length === 0 ? 'All games unlocked' : `${games.length - rankedGames.length} left to play`}</div>
        </div>
        <div class="kpi-card">
          <div class="label">Best Game Rank</div>
          <div class="value">${bestRank !== null ? `#${bestRank}` : '—'}</div>
          <div class="sub">${bestRank === 1 ? 'Holding a crown!' : 'Highest single-game finish'}</div>
        </div>`;

      ranksEl.innerHTML = '';
      for (const r of gameResults) {
        const card = document.createElement('div');
        card.className = 'rank-card';
        const subLine = r.ranked
          ? `${r.points} pts${r.rawFormatted ? ` · ${r.rawFormatted}` : ''}${r.localOnly ? ' (local)' : ''}`
          : 'Unranked';
        card.innerHTML = `
          <div class="label">${escapeHtml(r.label)}</div>
          <div class="value">${r.ranked ? `#${r.rank} <span class="of">of ${r.totalRanked}</span>` : '—'}</div>
          <div class="sub">${escapeHtml(subLine)}</div>`;
        ranksEl.appendChild(card);
      }

      const history = await api('/api/history?limit=20');
      if (!history.length) {
        historyEl.innerHTML = '<p class="ledger-empty">No scores submitted yet — pick a game to start!</p>';
      } else {
        historyEl.innerHTML = '';
        for (const h of history) {
          const game = games.find((g) => g.id === h.game);
          const rawLabel = h.rawFormatted || (STATIC_GAMES[h.game] ? STATIC_GAMES[h.game].formatRaw(h.raw) : '');
          const row = document.createElement('div');
          row.className = 'ledger-row';
          row.innerHTML = `
            <span class="ledger-rank">&#9670;</span>
            <span class="ledger-name">${escapeHtml(game ? game.label : h.game)}<span class="hint" style="display:block">${escapeHtml(new Date(h.timestamp).toLocaleString())}</span></span>
            <span class="ledger-score">
              <span class="points">${h.points} pts</span>
              ${rawLabel ? `<span class="raw">${escapeHtml(rawLabel)}</span>` : ''}
            </span>`;
          historyEl.appendChild(row);
        }
      }
    } catch (err) {
      ranksEl.innerHTML = `<p class="hint">${escapeHtml(err.message)}</p>`;
    }
  }

  // ---------- Reports Tab ----------
  async function loadReports() {
    const period = $('#repPeriod').value;
    const table = $('#repTable');
    table.innerHTML = '<p class="ledger-empty">Loading...</p>';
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
          <summary><span>${when} — ${escapeHtml(report.period)}</span><span class="trigger-tag">${escapeHtml(report.trigger)}</span></summary>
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
    const btn = $('#genReport');
    btn.addEventListener('click', async () => {
      if (state.firebaseMode && !isLoggedIn()) {
        toast('Sign in with Google to generate and archive a report', 'info');
        return;
      }
      btn.disabled = true;
      const prevText = btn.textContent;
      btn.textContent = 'Generating...';
      try {
        const period = $('#repPeriod').value;
        await api('/api/reports/generate', { method: 'POST', body: JSON.stringify({ period }) });
        toast('Snapshot saved', 'success');
        loadReports();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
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

  // ---------- Live Updates ----------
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

  // ---------- Environment Detection & Boot ----------
  async function detectBackend() {
    if (location.protocol === 'file:' || location.hostname.endsWith('.github.io')) return false;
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
    syncSoundUI();

    // Capture ?ludo=XXXXXX invite links across sign-in reloads
    try {
      const params = new URLSearchParams(location.search);
      const fromUrl = (params.get('ludo') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (fromUrl.length === 6) {
        state.pendingLudoCode = fromUrl;
        sessionStorage.setItem('rta_pending_ludo', fromUrl);
        params.delete('ludo');
        const nextQuery = params.toString();
        history.replaceState(null, '', `${location.pathname}${nextQuery ? `?${nextQuery}` : ''}${location.hash}`);
      } else {
        const saved = (sessionStorage.getItem('rta_pending_ludo') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        if (saved.length === 6) state.pendingLudoCode = saved;
      }
    } catch { /* ignore */ }

    if (window.RealtimeFirebase) {
      state.firebaseMode = true;
      $('#firebaseAuthWrap').hidden = false;
      $('#legacyAuthWrap').hidden = true;
      $('#authHint').textContent = state.pendingLudoCode
        ? `Invited to Ludo King room ${state.pendingLudoCode} — sign in with Google to join instantly.`
        : 'Your Google session stays signed in on this device via persistent local storage.';
      if (state.pendingLudoCode) state.activeTab = 'play';

      wireAuthForms();
      wireTabs();
      wireModal();
      wireLeaderboardControls();
      wireReportsControls();
      wireStatsControls();
      renderAuthStatus();
      showApp();

      window.RealtimeFirebase.onAuthChange((fbUser) => {
        const prevUid = state.uid;
        const wasResolved = state.authResolved;
        if (fbUser) {
          state.uid = fbUser.uid;
          state.username = fbUser.username;
          state.token = 'firebase';
        } else {
          state.uid = null;
          state.username = null;
          state.token = null;
        }
        state.authResolved = true;
        if (prevUid !== state.uid) invalidateRankCache();
        renderAuthStatus();
        if (!wasResolved || prevUid !== state.uid) {
          showApp();
        } else if (state.activeTab === 'leaderboard') {
          void updateRankBanner($('#lbScope').value || 'global', $('#lbPeriod').value);
        }
        if (fbUser && state.pendingLudoCode && $('#gameModal').hidden) {
          openGameModal('ludo_king');
        }
      });
      return;
    }

    const hasBackend = await detectBackend();
    state.staticMode = !hasBackend;
    state.authResolved = true;
    $('#firebaseAuthWrap').hidden = true;
    $('#legacyAuthWrap').hidden = false;
    $('#authHint').textContent = state.staticMode
      ? 'Static browser mode — accounts and scores save locally and sync across open tabs.'
      : 'No email needed — pick any username to start competing.';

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
