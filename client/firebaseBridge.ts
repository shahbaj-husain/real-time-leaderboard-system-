import { initializeApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  setPersistence,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  browserSessionPersistence,
  browserPopupRedirectResolver,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
  Auth,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp,
  Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export type TimePeriod = 'daily' | 'weekly' | 'monthly' | 'alltime';

export interface ClientGameDef {
  id: string;
  label: string;
  unit: string;
  rawIsBetterWhen: 'lower' | 'higher';
  minScore: number;
  maxScore: number;
  toPoints: (raw: number) => number;
  formatRaw: (raw: number) => string;
}

export interface ClientUser {
  uid: string;
  username: string;
  emailVerified: boolean;
}

export interface LeaderboardEntryDto {
  rank: number;
  userId: string;
  username: string;
  points: number;
  raw?: number;
  rawFormatted?: string;
}

export interface LeaderboardSnapshotDto {
  scope: string;
  period: TimePeriod;
  bucket: string;
  generatedAt: string;
  entries: LeaderboardEntryDto[];
}

export const CLIENT_GAMES: Record<string, ClientGameDef> = {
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
    toPoints: (score) => Math.min(5000, Math.round(score * 2)),
    formatRaw: (score) => `${Math.round(score)} pts`,
  },
  chroma_spot: {
    id: 'chroma_spot',
    label: 'Chroma Spot',
    unit: 'spots / 30s',
    rawIsBetterWhen: 'higher',
    minScore: 0,
    maxScore: 120,
    toPoints: (spots) => Math.min(5000, Math.round(spots * 45)),
    formatRaw: (spots) => `${Math.round(spots)} spots`,
  },
  word_dash: {
    id: 'word_dash',
    label: 'Word Dash',
    unit: 'words / 45s',
    rawIsBetterWhen: 'higher',
    minScore: 0,
    maxScore: 80,
    toPoints: (words) => Math.min(5000, Math.round(words * 65)),
    formatRaw: (words) => `${Math.round(words)} words`,
  },
  vector_snake: {
    id: 'vector_snake',
    label: 'Vector Snake',
    unit: 'score',
    rawIsBetterWhen: 'higher',
    minScore: 0,
    maxScore: 2500,
    toPoints: (score) => Math.min(5000, Math.round(score * 2)),
    formatRaw: (score) => `${Math.round(score)} pts`,
  },
  ludo_king: {
    id: 'ludo_king',
    label: 'Ludo King',
    unit: 'match pts',
    rawIsBetterWhen: 'higher',
    minScore: 0,
    maxScore: 500,
    toPoints: (score) => Math.min(5000, Math.round(score * 3)),
    formatRaw: (score) => `${Math.round(score)} pts`,
  },
};

const NEW_GAME_IDS = new Set(['chroma_spot', 'word_dash', 'vector_snake', 'ludo_king']);
const PROFILE_CACHE_KEY = 'rta_fb_profile_v1';
const LOCAL_SCORES_KEY = 'rta_local_new_scores_v1';

const PERIODS: TimePeriod[] = ['daily', 'weekly', 'monthly', 'alltime'];

const app = initializeApp(firebaseConfig);

function createPersistentAuth(): Auth {
  try {
    // Prefer browserLocalPersistence (localStorage) first so Google Sign-In reliably
    // survives closing and reopening the browser even when IndexedDB is cleared or flaky,
    // with automatic fallback to IndexedDB and session storage.
    return initializeAuth(app, {
      persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

const auth = createPersistentAuth();
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

async function ensureBestPersistence(): Promise<void> {
  try {
    await setPersistence(auth, browserLocalPersistence);
  } catch {
    try {
      await setPersistence(auth, indexedDBLocalPersistence);
    } catch {
      // Keep whatever persistence initializeAuth negotiated (e.g. private browsing).
    }
  }
}

const persistenceReadyPromise = ensureBestPersistence();

let cachedProfile: ClientUser | null = null;

function readCachedProfile(): ClientUser | null {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ClientUser>;
    if (typeof parsed.uid === 'string' && typeof parsed.username === 'string' && parsed.username.length >= 3) {
      return {
        uid: parsed.uid,
        username: parsed.username,
        emailVerified: Boolean(parsed.emailVerified),
      };
    }
  } catch {
    // Ignore storage access failures.
  }
  return null;
}

function writeCachedProfile(profile: ClientUser | null): void {
  try {
    if (profile) {
      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    } else {
      localStorage.removeItem(PROFILE_CACHE_KEY);
    }
  } catch {
    // Ignore storage access failures.
  }
}

interface LocalNewScoreStore {
  bests: Record<string, { raw: number; points: number; rawFormatted: string; username: string; userId: string }>;
  history: Array<{ userId: string; username: string; game: string; raw: number; points: number; timestamp: string }>;
}

function readLocalNewScores(): LocalNewScoreStore {
  try {
    const raw = localStorage.getItem(LOCAL_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalNewScoreStore>;
      return {
        bests: parsed.bests && typeof parsed.bests === 'object' ? parsed.bests : {},
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    }
  } catch {
    // ignore
  }
  return { bests: {}, history: [] };
}

function writeLocalNewScores(store: LocalNewScoreStore): void {
  try {
    localStorage.setItem(LOCAL_SCORES_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

function saveLocalFallbackScore(
  uid: string,
  username: string,
  gameId: string,
  rawScore: number,
  points: number,
  rawFormatted: string
): { points: number; isNewBestAllTime: boolean; syncedLocally: boolean } {
  const store = readLocalNewScores();
  const now = new Date();
  let isNewBestAllTime = false;
  for (const period of PERIODS) {
    const bucket = bucketFor(period, now);
    const key = `${uid}__${gameId}__${period}__${bucket}`;
    const prev = store.bests[key];
    if (!prev || points > prev.points) {
      store.bests[key] = { raw: rawScore, points, rawFormatted, username, userId: uid };
      if (period === 'alltime') isNewBestAllTime = true;
    }
  }
  store.history.unshift({
    userId: uid,
    username,
    game: gameId,
    raw: rawScore,
    points,
    timestamp: now.toISOString(),
  });
  store.history = store.history.slice(0, 60);
  writeLocalNewScores(store);
  return { points, isNewBestAllTime, syncedLocally: true };
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const code = typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  return code.includes('permission-denied') || /rejected this request|missing or insufficient permissions/i.test(msg);
}

function handleFirestoreError(error: unknown, operationType: OperationType, _path: string | null): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code || '')
    : '';
  // Avoid logging user emails, UIDs, or document paths. These errors can be
  // shown directly in the app, and those values are not needed for diagnosis.
  console.error('Firestore Error:', { operationType, code: code || 'unknown' });
  const permissionDenied = code.includes('permission-denied') || /missing or insufficient permissions/i.test(rawMessage);
  throw new Error(
    permissionDenied
      ? 'The database rejected this request. Check your account permissions and try again.'
      : 'A database error occurred. Please try again.'
  );
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function bucketFor(period: TimePeriod, date = new Date()): string {
  if (period === 'daily') {
    return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  }
  if (period === 'monthly') {
    return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
  }
  if (period === 'weekly') {
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dayNum = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dayNum + 3);
    const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
    firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
    const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86400000));
    return `${d.getUTCFullYear()}-W${pad2(week)}`;
  }
  return 'alltime';
}

function boardId(scope: string, period: TimePeriod, bucket: string): string {
  return `${scope}__${period}__${bucket}`;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeUsername(candidate: string | null | undefined, uid: string): string {
  const cleaned = String(candidate || '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  if (cleaned.length >= 3) return cleaned;
  return `player_${uid.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 6) || 'arena'}`;
}

async function ensureUserProfile(user: User): Promise<ClientUser> {
  if (cachedProfile && cachedProfile.uid === user.uid) {
    return cachedProfile;
  }
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    const fallback = readCachedProfile();
    if (fallback && fallback.uid === user.uid) {
      cachedProfile = fallback;
      return fallback;
    }
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (snap.exists()) {
    const data = snap.data();
    cachedProfile = {
      uid: user.uid,
      username: String(data.username || sanitizeUsername(user.displayName, user.uid)),
      emailVerified: Boolean(user.emailVerified),
    };
    writeCachedProfile(cachedProfile);
    return cachedProfile;
  }

  const emailPrefix = user.email ? user.email.split('@')[0] : '';
  const username = sanitizeUsername(user.displayName || emailPrefix, user.uid);
  try {
    await setDoc(ref, {
      uid: user.uid,
      username,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  cachedProfile = {
    uid: user.uid,
    username,
    emailVerified: Boolean(user.emailVerified),
  };
  writeCachedProfile(cachedProfile);
  return cachedProfile;
}

export async function signInWithGoogle(): Promise<ClientUser> {
  await persistenceReadyPromise;
  await ensureBestPersistence();
  try {
    const cred = await signInWithPopup(auth, googleProvider);
    if (!cred.user.emailVerified) {
      await signOut(auth);
      throw new Error('Your Google account email must be verified before competing.');
    }
    return await ensureUserProfile(cred.user);
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, googleProvider);
      throw new Error('Redirecting to Google Sign-In...');
    }
    throw err;
  }
}

export async function signOutUser(): Promise<void> {
  cachedProfile = null;
  writeCachedProfile(null);
  await signOut(auth);
}

export function onAuthChange(callback: (user: ClientUser | null) => void): Unsubscribe {
  let active = true;
  let hasDelivered = false;
  let lastUid: string | null = null;

  void (async () => {
    try {
      await persistenceReadyPromise;
      // Pick up any mobile/popup-blocked redirect sign-in result cleanly.
      const redirectResult = await getRedirectResult(auth).catch(() => null);
      if (redirectResult?.user && !redirectResult.user.emailVerified) {
        await signOut(auth).catch(() => undefined);
      }
      if (typeof auth.authStateReady === 'function') {
        await auth.authStateReady();
      }
    } catch {
      // Proceed to let onAuthStateChanged resolve state normally.
    }

    if (!active) return;
    if (!hasDelivered && !auth.currentUser) {
      hasDelivered = true;
      lastUid = null;
      callback(null);
    }
  })();

  const unsub = onAuthStateChanged(auth, async (fbUser) => {
    if (!active) return;
    if (!fbUser) {
      // Ignore premature null before initial persistence check resolves.
      if (!hasDelivered) {
        return;
      }
      if (lastUid === null) return;
      cachedProfile = null;
      writeCachedProfile(null);
      lastUid = null;
      callback(null);
      return;
    }

    // Wait for unverified check
    if (!fbUser.emailVerified) {
      cachedProfile = null;
      writeCachedProfile(null);
      await signOut(auth).catch(() => undefined);
      hasDelivered = true;
      lastUid = null;
      callback(null);
      return;
    }

    // Immediately show cached handle while refreshing from Firestore so there is no flash.
    const hint = readCachedProfile();
    if (!hasDelivered && hint && hint.uid === fbUser.uid) {
      cachedProfile = hint;
      hasDelivered = true;
      lastUid = fbUser.uid;
      callback(hint);
    }

    try {
      const profile = await ensureUserProfile(fbUser);
      if (!active) return;
      hasDelivered = true;
      lastUid = profile.uid;
      callback(profile);
    } catch (err) {
      console.error('Failed to load user profile:', err);
      if (!active) return;
      const fallback: ClientUser =
        hint && hint.uid === fbUser.uid
          ? hint
          : {
              uid: fbUser.uid,
              username: sanitizeUsername(fbUser.displayName, fbUser.uid),
              emailVerified: Boolean(fbUser.emailVerified),
            };
      hasDelivered = true;
      lastUid = fallback.uid;
      callback(fallback);
    }
  });

  return () => {
    active = false;
    unsub();
  };
}

export async function updateUsername(nextUsername: string): Promise<ClientUser> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google first');
  const trimmed = String(nextUsername || '').trim();
  if (!/^[a-zA-Z0-9_]{3,24}$/.test(trimmed)) {
    throw new Error('Handle must be 3-24 characters using only letters, numbers, and underscores');
  }
  await ensureUserProfile(user);
  const path = `users/${user.uid}`;
  try {
    await updateDoc(doc(db, 'users', user.uid), {
      username: trimmed,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  cachedProfile = {
    uid: user.uid,
    username: trimmed,
    emailVerified: Boolean(user.emailVerified),
  };
  writeCachedProfile(cachedProfile);
  return cachedProfile;
}

export function listGames() {
  return Object.values(CLIENT_GAMES).map(({ id, label, unit, rawIsBetterWhen }) => ({
    id,
    label,
    unit,
    rawIsBetterWhen,
  }));
}

export async function submitScore(
  gameId: string,
  rawScore: number
): Promise<{ points: number; isNewBestAllTime: boolean; syncedLocally?: boolean }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google to submit scores');
  const game = CLIENT_GAMES[gameId];
  if (!game) throw new Error(`Unknown game "${gameId}"`);
  if (!Number.isFinite(rawScore) || rawScore < game.minScore || rawScore > game.maxScore) {
    throw new Error(`Score for "${game.label}" must be between ${game.minScore} and ${game.maxScore}`);
  }

  const profile = await ensureUserProfile(user);
  const uid = profile.uid;
  const username = profile.username;
  const points = Math.min(5000, Math.max(0, game.toPoints(rawScore)));
  const rawFormatted = game.formatRaw(rawScore);
  const now = new Date();

  const reads = await Promise.all(
    PERIODS.map(async (period) => {
      const bucket = bucketFor(period, now);
      const gId = boardId(gameId, period, bucket);
      const globId = boardId('global', period, bucket);

      const gBoardPath = `boards/${gId}`;
      const gEntryPath = `boards/${gId}/entries/${uid}`;
      const globBoardPath = `boards/${globId}`;
      const globEntryPath = `boards/${globId}/entries/${uid}`;

      const [gBoardSnap, gEntrySnap, globBoardSnap, globEntrySnap] = await Promise.all([
        getDoc(doc(db, 'boards', gId)).catch((e) => handleFirestoreError(e, OperationType.GET, gBoardPath)),
        getDoc(doc(db, 'boards', gId, 'entries', uid)).catch((e) =>
          handleFirestoreError(e, OperationType.GET, gEntryPath)
        ),
        getDoc(doc(db, 'boards', globId)).catch((e) =>
          handleFirestoreError(e, OperationType.GET, globBoardPath)
        ),
        getDoc(doc(db, 'boards', globId, 'entries', uid)).catch((e) =>
          handleFirestoreError(e, OperationType.GET, globEntryPath)
        ),
      ]);

      return { period, bucket, gId, globId, gBoardSnap, gEntrySnap, globBoardSnap, globEntrySnap };
    })
  );

  const batch = writeBatch(db);
  let isNewBestAllTime = false;

  for (const r of reads) {
    const prevGamePoints = r.gEntrySnap.exists() ? Number(r.gEntrySnap.data().points || 0) : null;
    if (prevGamePoints === null || points > prevGamePoints) {
      if (!r.gBoardSnap.exists()) {
        batch.set(doc(db, 'boards', r.gId), {
          boardId: r.gId,
          scope: gameId,
          period: r.period,
          bucket: r.bucket,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const gEntryRef = doc(db, 'boards', r.gId, 'entries', uid);
      if (!r.gEntrySnap.exists()) {
        batch.set(gEntryRef, {
          userId: uid,
          username,
          points,
          raw: rawScore,
          rawFormatted,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(gEntryRef, {
          username,
          points,
          raw: rawScore,
          rawFormatted,
          updatedAt: serverTimestamp(),
        });
      }

      if (!r.globBoardSnap.exists()) {
        batch.set(doc(db, 'boards', r.globId), {
          boardId: r.globId,
          scope: 'global',
          period: r.period,
          bucket: r.bucket,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const prevGlobalPoints = r.globEntrySnap.exists() ? Number(r.globEntrySnap.data().points || 0) : 0;
      const delta = points - (prevGamePoints ?? 0);
      const nextGlobalPoints = Math.min(25000, prevGlobalPoints + delta);
      const globEntryRef = doc(db, 'boards', r.globId, 'entries', uid);

      if (!r.globEntrySnap.exists()) {
        batch.set(globEntryRef, {
          userId: uid,
          username,
          points: nextGlobalPoints,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(globEntryRef, {
          username,
          points: nextGlobalPoints,
          updatedAt: serverTimestamp(),
        });
      }

      if (r.period === 'alltime') {
        isNewBestAllTime = true;
      }
    }
  }

  const scoreId = makeId();
  const historyRef = doc(db, 'users', uid, 'history', scoreId);
  batch.set(historyRef, {
    userId: uid,
    username,
    game: gameId,
    raw: rawScore,
    points,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    if (NEW_GAME_IDS.has(gameId) && isPermissionDeniedError(err)) {
      return saveLocalFallbackScore(uid, username, gameId, rawScore, points, rawFormatted);
    }
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/history/${scoreId}`);
  }

  return { points, isNewBestAllTime };
}

function mapSnapshotEntries(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>,
  game: ClientGameDef | null
): LeaderboardEntryDto[] {
  return docs.map((d, idx) => {
    const data = d.data();
    const entry: LeaderboardEntryDto = {
      rank: idx + 1,
      userId: String(data.userId || d.id),
      username: String(data.username || 'player'),
      points: Number(data.points || 0),
    };
    if (game && typeof data.raw === 'number') {
      entry.raw = data.raw;
      entry.rawFormatted = typeof data.rawFormatted === 'string' ? data.rawFormatted : game.formatRaw(data.raw);
    }
    return entry;
  });
}

export function subscribeLeaderboard(
  scope: string,
  period: TimePeriod,
  limitCount: number,
  onUpdate: (snapshot: LeaderboardSnapshotDto) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const bucket = bucketFor(period);
  const bId = boardId(scope, period, bucket);
  const game = scope === 'global' ? null : CLIENT_GAMES[scope] || null;
  const path = `boards/${bId}/entries`;

  const q = query(
    collection(db, 'boards', bId, 'entries'),
    orderBy('points', 'desc'),
    limit(limitCount)
  );

  return onSnapshot(
    q,
    (snap) => {
      const entries = mapSnapshotEntries(snap.docs, game);
      const user = auth.currentUser;
      if (user && NEW_GAME_IDS.has(scope)) {
        const localBest = readLocalNewScores().bests[`${user.uid}__${scope}__${period}__${bucket}`];
        if (localBest) {
          const existingIdx = entries.findIndex((e) => e.userId === user.uid);
          if (existingIdx >= 0) {
            if (localBest.points > entries[existingIdx].points) {
              entries[existingIdx] = { ...entries[existingIdx], points: localBest.points, raw: localBest.raw, rawFormatted: localBest.rawFormatted };
            }
          } else {
            entries.push({
              rank: entries.length + 1,
              userId: localBest.userId,
              username: localBest.username,
              points: localBest.points,
              raw: localBest.raw,
              rawFormatted: localBest.rawFormatted,
            });
          }
          entries.sort((a, b) => b.points - a.points);
          entries.splice(limitCount);
          entries.forEach((e, i) => { e.rank = i + 1; });
        }
      }
      onUpdate({
        scope,
        period,
        bucket,
        generatedAt: new Date().toISOString(),
        entries,
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError) onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function getLeaderboard(
  scope: string,
  period: TimePeriod,
  limitCount = 20
): Promise<LeaderboardSnapshotDto> {
  const bucket = bucketFor(period);
  const bId = boardId(scope, period, bucket);
  const game = scope === 'global' ? null : CLIENT_GAMES[scope] || null;
  const path = `boards/${bId}/entries`;

  const q = query(
    collection(db, 'boards', bId, 'entries'),
    orderBy('points', 'desc'),
    limit(limitCount)
  );

  let snap;
  try {
    snap = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }

  return {
    scope,
    period,
    bucket,
    generatedAt: new Date().toISOString(),
    entries: mapSnapshotEntries(snap.docs, game),
  };
}

export async function getRank(scope: string, period: TimePeriod) {
  const user = auth.currentUser;
  if (!user) return { ranked: false };

  const bucket = bucketFor(period);
  const bId = boardId(scope, period, bucket);
  const game = scope === 'global' ? null : CLIENT_GAMES[scope] || null;
  const entryPath = `boards/${bId}/entries/${user.uid}`;

  let mySnap;
  try {
    mySnap = await getDoc(doc(db, 'boards', bId, 'entries', user.uid));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, entryPath);
  }

  if (!mySnap.exists()) {
    if (NEW_GAME_IDS.has(scope)) {
      const localBest = readLocalNewScores().bests[`${user.uid}__${scope}__${period}__${bucket}`];
      if (localBest) {
        return {
          ranked: true,
          rank: 1,
          points: localBest.points,
          totalRanked: 1,
          raw: localBest.raw,
          rawFormatted: localBest.rawFormatted,
          localOnly: true,
        };
      }
    }
    return { ranked: false };
  }

  const myData = mySnap.data();
  const listPath = `boards/${bId}/entries`;
  let topSnap;
  try {
    topSnap = await getDocs(
      query(collection(db, 'boards', bId, 'entries'), orderBy('points', 'desc'), limit(100))
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, listPath);
  }

  const idx = topSnap.docs.findIndex((d) => d.id === user.uid);
  const rank = idx >= 0 ? idx + 1 : topSnap.docs.length + 1;
  const result: {
    ranked: boolean;
    rank: number;
    points: number;
    totalRanked: number;
    raw?: number;
    rawFormatted?: string;
    localOnly?: boolean;
  } = {
    ranked: true,
    rank,
    points: Number(myData.points || 0),
    totalRanked: Math.max(topSnap.docs.length, rank),
  };

  if (game && typeof myData.raw === 'number') {
    result.raw = myData.raw;
    result.rawFormatted =
      typeof myData.rawFormatted === 'string' ? myData.rawFormatted : game.formatRaw(myData.raw);
  }
  return result;
}

export async function getHistory(limitCount = 15, gameFilter?: string) {
  const user = auth.currentUser;
  if (!user) return [];

  const path = `users/${user.uid}/history`;
  const q = query(collection(db, 'users', user.uid, 'history'), where('userId', '==', user.uid));
  let snap;
  try {
    snap = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }

  const items = snap.docs
    .map((d) => {
      const data = d.data();
      const ts = data.createdAt instanceof Timestamp ? data.createdAt.toDate().toISOString() : new Date().toISOString();
      const gameId = String(data.game);
      const raw = Number(data.raw);
      const gDef = CLIENT_GAMES[gameId];
      return {
        userId: String(data.userId),
        username: String(data.username),
        game: gameId,
        raw,
        rawFormatted: gDef ? gDef.formatRaw(raw) : String(raw),
        points: Number(data.points),
        timestamp: ts,
      };
    })
    .filter((item) => !gameFilter || item.game === gameFilter);

  const localItems = readLocalNewScores()
    .history.filter((item) => item.userId === user.uid && (!gameFilter || item.game === gameFilter))
    .map((item) => {
      const gDef = CLIENT_GAMES[item.game];
      return {
        ...item,
        rawFormatted: gDef ? gDef.formatRaw(item.raw) : String(item.raw),
      };
    });
  const combined = items.concat(localItems);
  combined.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  return combined.slice(0, limitCount);
}

export async function getReportsHistory(limitCount = 10) {
  const path = 'reports';
  const q = query(collection(db, 'reports'), where('scope', '==', 'global'));
  let snap;
  try {
    snap = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }

  const reports = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: String(data.id || d.id),
      trigger: String(data.trigger || 'manual'),
      scope: 'global',
      period: String(data.period || 'daily'),
      bucket: String(data.bucket || 'alltime'),
      generatedAt: String(data.generatedAt || new Date().toISOString()),
      entries: Array.isArray(data.entries) ? data.entries : [],
    };
  });

  reports.sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : a.generatedAt > b.generatedAt ? -1 : 0));
  return reports.slice(0, limitCount);
}

export async function generateReport(period: TimePeriod = 'daily') {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google to generate and save a report');

  const snapshot = await getLeaderboard('global', period, 10);
  const reportId = makeId();
  const path = `reports/${reportId}`;
  const cleanEntries = snapshot.entries.slice(0, 10).map((entry) => ({
    rank: entry.rank,
    userId: entry.userId,
    username: entry.username,
    points: entry.points,
  }));

  const payload = {
    id: reportId,
    trigger: 'manual',
    scope: 'global',
    period,
    bucket: snapshot.bucket,
    generatedAt: snapshot.generatedAt,
    createdAt: serverTimestamp(),
    entries: cleanEntries,
  };

  try {
    await setDoc(doc(db, 'reports', reportId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  return {
    id: reportId,
    trigger: 'manual',
    scope: 'global',
    period,
    bucket: snapshot.bucket,
    generatedAt: snapshot.generatedAt,
    entries: cleanEntries,
  };
}

// ---------- Real-time Online Ludo Rooms ----------

export type LudoColor = 'red' | 'green' | 'yellow' | 'blue';

export interface LudoRoomPlayer {
  uid: string;
  name: string;
  color: LudoColor;
}

export interface LudoLastMove {
  seq: number;
  kind: 'start' | 'roll' | 'move' | 'forfeit' | 'pass';
  color: LudoColor;
  diceVal: number;
  tokenIdx?: number;
  fromStep?: number;
  toStep?: number;
  captured?: Array<{ color: LudoColor; idx: number; trackIdx: number }>;
  text: string;
}

export interface LudoGameState {
  turnIdx: number;
  diceVal: number;
  phase: 'roll' | 'pick';
  consecutiveSixes: number;
  tokens: Record<LudoColor, number[]>;
  finishedOrder: LudoColor[];
  winnerColor: LudoColor | null;
  lastMove: LudoLastMove | null;
}

export interface LudoRoom {
  code: string;
  hostUid: string;
  maxPlayers: number;
  status: 'waiting' | 'playing' | 'finished';
  playerOrder: LudoColor[];
  players: LudoRoomPlayer[];
  playerUids: string[];
  state: LudoGameState;
}

const LUDO_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += LUDO_CODE_CHARS[Math.floor(Math.random() * LUDO_CODE_CHARS.length)];
  }
  return code;
}

function normalizeRoomCode(raw: string): string {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function seatColorsForMax(maxPlayers: number): LudoColor[] {
  if (maxPlayers === 2) return ['red', 'yellow'];
  if (maxPlayers === 3) return ['red', 'green', 'yellow'];
  return ['red', 'green', 'yellow', 'blue'];
}

function emptyLudoState(): LudoGameState {
  return {
    turnIdx: 0,
    diceVal: 6,
    phase: 'roll',
    consecutiveSixes: 0,
    tokens: {
      red: [-1, -1, -1, -1],
      green: [-1, -1, -1, -1],
      yellow: [-1, -1, -1, -1],
      blue: [-1, -1, -1, -1],
    },
    finishedOrder: [],
    winnerColor: null,
    lastMove: null,
  };
}

function wrapLudoError(err: unknown, fallback: string): Error {
  if (isPermissionDeniedError(err)) {
    return new Error('Online rooms need the updated firestore.rules published in Firebase Console (ludo_rooms rule).');
  }
  if (err instanceof Error && err.message) return err;
  return new Error(fallback);
}

export async function createLudoRoom(maxPlayers = 4): Promise<LudoRoom> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google to create an online room.');
  if (![2, 3, 4].includes(maxPlayers)) throw new Error('Max players must be 2, 3, or 4.');

  const profile = await ensureUserProfile(user);
  const colors = seatColorsForMax(maxPlayers);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateRoomCode();
    const ref = doc(db, 'ludo_rooms', code);
    try {
      const existing = await getDoc(ref);
      if (existing.exists()) continue;

      const room: LudoRoom = {
        code,
        hostUid: profile.uid,
        maxPlayers,
        status: 'waiting',
        playerOrder: [colors[0]],
        players: [{ uid: profile.uid, name: profile.username, color: colors[0] }],
        playerUids: [profile.uid],
        state: emptyLudoState(),
      };
      await setDoc(ref, {
        ...room,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return room;
    } catch (err) {
      throw wrapLudoError(err, 'Could not create Ludo room.');
    }
  }
  throw new Error('Could not allocate a unique room code. Please try again.');
}

export async function joinLudoRoom(rawCode: string): Promise<LudoRoom> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google to join an online room.');
  const code = normalizeRoomCode(rawCode);
  if (code.length !== 6) throw new Error('Enter a valid 6-character room code.');

  const profile = await ensureUserProfile(user);
  const ref = doc(db, 'ludo_rooms', code);

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error(`Room "${code}" was not found.`);

      const data = snap.data() as LudoRoom;
      if (data.playerUids.includes(profile.uid)) {
        return data;
      }
      if (data.status !== 'waiting') {
        throw new Error('This match has already started.');
      }
      if (data.players.length >= data.maxPlayers) {
        throw new Error('This room is already full.');
      }

      const seats = seatColorsForMax(data.maxPlayers);
      const taken = new Set(data.players.map((p) => p.color));
      const nextColor = seats.find((c) => !taken.has(c));
      if (!nextColor) throw new Error('No open seat available.');

      const nextPlayers: LudoRoomPlayer[] = [
        ...data.players,
        { uid: profile.uid, name: profile.username, color: nextColor },
      ];
      const nextOrder = nextPlayers.map((p) => p.color);
      const nextUids = nextPlayers.map((p) => p.uid);

      tx.update(ref, {
        players: nextPlayers,
        playerOrder: nextOrder,
        playerUids: nextUids,
        updatedAt: serverTimestamp(),
      });

      return {
        ...data,
        players: nextPlayers,
        playerOrder: nextOrder,
        playerUids: nextUids,
      };
    });
  } catch (err) {
    throw wrapLudoError(err, 'Could not join room.');
  }
}

export async function startLudoRoom(code: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google first.');
  const cleanCode = normalizeRoomCode(code);
  const ref = doc(db, 'ludo_rooms', cleanCode);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Room not found.');
      const data = snap.data() as LudoRoom;
      if (data.hostUid !== user.uid) throw new Error('Only the host can start the match.');
      if (data.players.length < 2) throw new Error('At least 2 players are needed to start.');
      if (data.status !== 'waiting') return;

      const nextState: LudoGameState = {
        ...emptyLudoState(),
        lastMove: {
          seq: 1,
          kind: 'start',
          color: data.playerOrder[0],
          diceVal: 6,
          text: `${data.players[0].name} rolls first!`,
        },
      };
      tx.update(ref, {
        status: 'playing',
        state: nextState,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    throw wrapLudoError(err, 'Could not start match.');
  }
}

export async function updateLudoRoomState(
  code: string,
  nextState: LudoGameState,
  nextStatus?: 'waiting' | 'playing' | 'finished'
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with Google first.');
  const cleanCode = normalizeRoomCode(code);
  const ref = doc(db, 'ludo_rooms', cleanCode);
  const payload: Record<string, unknown> = {
    state: nextState,
    updatedAt: serverTimestamp(),
  };
  if (nextStatus) payload.status = nextStatus;

  try {
    await updateDoc(ref, payload);
  } catch (err) {
    throw wrapLudoError(err, 'Could not sync move.');
  }
}

export function subscribeLudoRoom(
  code: string,
  onUpdate: (room: LudoRoom | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const cleanCode = normalizeRoomCode(code);
  const ref = doc(db, 'ludo_rooms', cleanCode);
  return onSnapshot(
    ref,
    (snap) => {
      onUpdate(snap.exists() ? (snap.data() as LudoRoom) : null);
    },
    (error) => {
      if (onError) onError(wrapLudoError(error, 'Lost connection to Ludo room.'));
    }
  );
}

export function getFirebaseProjectInfo() {
  return {
    projectId: firebaseConfig.projectId,
    databaseId: firebaseConfig.firestoreDatabaseId,
  };
}

declare global {
  interface Window {
    RealtimeFirebase?: {
      OperationType: typeof OperationType;
      signInWithGoogle: typeof signInWithGoogle;
      signOutUser: typeof signOutUser;
      onAuthChange: typeof onAuthChange;
      updateUsername: typeof updateUsername;
      listGames: typeof listGames;
      submitScore: typeof submitScore;
      subscribeLeaderboard: typeof subscribeLeaderboard;
      getLeaderboard: typeof getLeaderboard;
      getRank: typeof getRank;
      getHistory: typeof getHistory;
      getReportsHistory: typeof getReportsHistory;
      generateReport: typeof generateReport;
      createLudoRoom: typeof createLudoRoom;
      joinLudoRoom: typeof joinLudoRoom;
      startLudoRoom: typeof startLudoRoom;
      updateLudoRoomState: typeof updateLudoRoomState;
      subscribeLudoRoom: typeof subscribeLudoRoom;
      getFirebaseProjectInfo: typeof getFirebaseProjectInfo;
    };
  }
}

window.RealtimeFirebase = {
  OperationType,
  signInWithGoogle,
  signOutUser,
  onAuthChange,
  updateUsername,
  listGames,
  submitScore,
  subscribeLeaderboard,
  getLeaderboard,
  getRank,
  getHistory,
  getReportsHistory,
  generateReport,
  createLudoRoom,
  joinLudoRoom,
  startLudoRoom,
  updateLudoRoomState,
  subscribeLudoRoom,
  getFirebaseProjectInfo,
};
