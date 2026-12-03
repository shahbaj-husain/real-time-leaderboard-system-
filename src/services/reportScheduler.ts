import crypto from 'crypto';
import { LeaderboardService } from './leaderboardService';
import { ReportRecord } from '../types';

/**
 * The "Scheduling" part of the project: on an interval (daily by
 * default, configurable via REPORT_INTERVAL_MS), snapshot the top 10
 * global players for "today" and append it to a report history. A
 * manual trigger is also exposed via POST /api/reports/generate so you
 * don't have to wait a full day to see the feature work while testing.
 * This project uses a plain `setInterval` instead of the `node-cron`
 * package — see the README section "On the hand-rolled scheduler".
 */
export class ReportScheduler {
  private reports: ReportRecord[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private leaderboard: LeaderboardService,
    private intervalMs: number,
    private onReportsChanged?: (reports: ReportRecord[]) => void
  ) {}

  start(): void {
    const latest = this.reports[this.reports.length - 1];
    const latestMs = latest ? Date.parse(latest.generatedAt) : 0;
    if (!latest || !Number.isFinite(latestMs) || Date.now() - latestMs >= this.intervalMs) {
      this.generate('scheduled'); // ensure there's always at least one fresh report
    }
    this.timer = setInterval(() => this.generate('scheduled'), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  generate(trigger: 'scheduled' | 'manual'): ReportRecord {
    const snapshot = this.leaderboard.getLeaderboard('global', 'daily', 10);
    const record: ReportRecord = { id: crypto.randomUUID(), trigger, ...snapshot };
    this.reports.push(record);
    this.onReportsChanged?.(this.reports);
    return record;
  }

  history(limit = 20): ReportRecord[] {
    return this.reports.slice(-limit).reverse();
  }

  restore(records: ReportRecord[]): void {
    this.reports = records ?? [];
  }

  serialize(): ReportRecord[] {
    return this.reports;
  }
}
