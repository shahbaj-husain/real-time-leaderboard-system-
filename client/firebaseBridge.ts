import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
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

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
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
};

const PERIODS: TimePeriod[] = ['daily', 'weekly', 'monthly', 'alltime'];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let cachedProfile: ClientUser | null = null;

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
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
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (snap.exists()) {
    const data = snap.data();
    cachedProfile = {
      uid: user.uid,
      username: String(data.username || sanitizeUsername(user.displayName, user.uid)),
      emailVerified: Boolean(user.emailVerified),
    };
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
  return cachedProfile;
}

export async function signInWithGoogle(): Promise<ClientUser> {
  const cred = await signInWithPopup(auth, googleProvider);
  if (!cred.user.emailVerified) {
    throw new Error('Your Google account email must be verified before competing.');
  }
  return ensureUserProfile(cred.user);
}

export async function signOutUser(): Promise<void> {
  cachedProfile = null;
  await signOut(auth);
}

export function onAuthChange(callback: (user: ClientUser | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, async (fbUser) => {
    if (!fbUser) {
      cachedProfile = null;
      callback(null);
      return;
    }
    try {
      const profile = await ensureUserProfile(fbUser);
      callback(profile);
    } catch (err) {
      console.error('Failed to load user profile:', err);
      callback({
        uid: fbUser.uid,
        username: sanitizeUsername(fbUser.displayName, fbUser.uid),
        emailVerified: Boolean(fbUser.emailVerified),
      });
    }
  });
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
): Promise<{ points: number; isNewBestAllTime: boolean }> {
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
    where('points', '>=', 0),
    orderBy('points', 'desc'),
    limit(limitCount)
  );

  return onSnapshot(
    q,
    (snap) => {
      onUpdate({
        scope,
        period,
        bucket,
        generatedAt: new Date().toISOString(),
        entries: mapSnapshotEntries(snap.docs, game),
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
    where('points', '>=', 0),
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
    return { ranked: false };
  }

  const myData = mySnap.data();
  const listPath = `boards/${bId}/entries`;
  let topSnap;
  try {
    topSnap = await getDocs(
      query(collection(db, 'boards', bId, 'entries'), where('points', '>=', 0), orderBy('points', 'desc'), limit(100))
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
      return {
        userId: String(data.userId),
        username: String(data.username),
        game: String(data.game),
        raw: Number(data.raw),
        points: Number(data.points),
        timestamp: ts,
      };
    })
    .filter((item) => !gameFilter || item.game === gameFilter);

  items.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  return items.slice(0, limitCount);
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
  getFirebaseProjectInfo,
};
