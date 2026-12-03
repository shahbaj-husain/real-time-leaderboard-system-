/**
 * A minimal, dependency-free stand-in for a Redis sorted set.
 *
 * It implements the handful of ZSET operations this project needs —
 * ZADD, ZINCRBY, ZSCORE, ZRANK, ZREVRANK, ZRANGE, ZREVRANGE, ZCARD —
 * with the same semantics real Redis uses (ties break by member name,
 * ascending). Every service in this app talks to leaderboards only
 * through this interface, so swapping in real Redis later means
 * replacing this one file with a thin wrapper around a client like
 * `ioredis` — the rest of the app doesn't change. See the README
 * section "Swapping in real Redis" for exactly what that swap looks
 * like.
 *
 * The one thing this class does NOT give you that real Redis would is
 * O(log n) ranked inserts — `zrank`/`zrange` resort an array on demand
 * (cached until the next write). Fine at demo/dev scale; see the
 * README's "Limitations" section for the production note.
 */
export class SortedSet {
  private scores = new Map<string, number>();
  private order: string[] = [];
  private dirty = false;

  zadd(member: string, score: number): number {
    this.scores.set(member, score);
    this.dirty = true;
    return score;
  }

  zincrby(member: string, delta: number): number {
    const next = (this.scores.get(member) ?? 0) + delta;
    this.zadd(member, next);
    return next;
  }

  zscore(member: string): number | null {
    return this.scores.has(member) ? (this.scores.get(member) as number) : null;
  }

  zcard(): number {
    return this.scores.size;
  }

  /** 0-based ascending rank (lowest score = rank 0), like Redis ZRANK. */
  zrank(member: string): number | null {
    if (!this.scores.has(member)) return null;
    this.resort();
    return this.order.indexOf(member);
  }

  /** 0-based descending rank (highest score = rank 0), like Redis ZREVRANK. */
  zrevrank(member: string): number | null {
    const rank = this.zrank(member);
    if (rank === null) return null;
    return this.scores.size - 1 - rank;
  }

  /** Ascending slice [start, stop] inclusive, like ZRANGE key start stop WITHSCORES. */
  zrange(start: number, stop: number): Array<{ member: string; score: number }> {
    this.resort();
    return this.slice(this.order, start, stop);
  }

  /** Descending slice [start, stop] inclusive, like ZREVRANGE key start stop WITHSCORES. */
  zrevrange(start: number, stop: number): Array<{ member: string; score: number }> {
    this.resort();
    const reversed = [...this.order].reverse();
    return this.slice(reversed, start, stop);
  }

  toEntries(): Array<[string, number]> {
    return Array.from(this.scores.entries());
  }

  static fromEntries(entries: Array<[string, number]>): SortedSet {
    const set = new SortedSet();
    for (const [member, score] of entries) set.zadd(member, score);
    return set;
  }

  private resort(): void {
    if (!this.dirty) return;
    this.order = Array.from(this.scores.keys()).sort((a, b) => {
      const diff = (this.scores.get(a) as number) - (this.scores.get(b) as number);
      if (diff !== 0) return diff;
      return a < b ? -1 : a > b ? 1 : 0;
    });
    this.dirty = false;
  }

  private slice(arr: string[], start: number, stop: number): Array<{ member: string; score: number }> {
    const len = arr.length;
    const normalize = (i: number) => (i < 0 ? Math.max(len + i, 0) : i);
    const s = normalize(start);
    const e = stop === -1 ? len - 1 : normalize(stop);
    if (len === 0 || s > e || s >= len) return [];
    return arr.slice(s, e + 1).map((member) => ({ member, score: this.scores.get(member) as number }));
  }
}
