import fs from 'fs';
import path from 'path';
import { ReportRecord, ScoreHistoryEntry } from '../types';

// DATA_DIR_OVERRIDE lets the smoke test point this at a scratch
// directory so test runs never touch your real data/db.json.
const DATA_DIR = process.env.DATA_DIR_OVERRIDE || path.join(__dirname, '..', '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');

export interface PersistedState {
  users: Array<{ id: string; username: string; passwordHash: string; createdAt: string }>;
  leaderboardSets: Record<string, Array<[string, number]>>;
  rawScores: Record<string, Array<[string, number]>>;
  history: ScoreHistoryEntry[];
  reports: ReportRecord[];
}

export function loadState(): PersistedState | null {
  try {
    if (!fs.existsSync(DATA_FILE)) return null;
    const raw = fs.readFileSync(DATA_FILE, 'utf-8');
    return JSON.parse(raw) as PersistedState;
  } catch (err) {
    console.error('[persistence] failed to load saved state, starting fresh:', (err as Error).message);
    return null;
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced save: call this on every mutation; the actual disk write
 *  happens 200ms after the last call so a burst of requests only
 *  triggers one write. */
export function scheduleSave(getState: () => PersistedState): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow(getState());
  }, 200);
  saveTimer.unref?.();
}

export function saveNow(state: PersistedState): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console.error('[persistence] failed to save state:', (err as Error).message);
  }
}
