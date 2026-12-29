import { GameDefinition, HttpError } from '../types';

/**
 * Twelve skill games. Each one's raw score means something different
 * (milliseconds, click count, correct answers, targets, level, WPM, spots, words) and
 * "better" points in different directions, so `toPoints` normalizes every
 * game onto the same higher-is-better scale for the shared global board.
 */
export const GAMES: Record<string, GameDefinition> = {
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

export function listGames(): GameDefinition[] {
  return Object.values(GAMES);
}

export function getGame(id: string): GameDefinition {
  const game = GAMES[id];
  if (!game) {
    throw new HttpError(400, `Unknown game "${id}". Valid games: ${Object.keys(GAMES).join(', ')}`);
  }
  return game;
}

export function validateGameScore(game: GameDefinition, rawScore: number): void {
  if (!Number.isFinite(rawScore)) {
    throw new HttpError(400, 'score must be a finite number');
  }
  if (rawScore < game.minScore || rawScore > game.maxScore) {
    throw new HttpError(
      400,
      `score for "${game.id}" must be between ${game.minScore} and ${game.maxScore}`
    );
  }
}
