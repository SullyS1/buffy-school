/** Small token bucket, keyed by proxy session. Keeps memory tiny. */

interface Bucket {
  tokens: number;
  updated: number;
}

export class TokenBucket {
  private buckets = new Map<string, Bucket>();
  private lastSweep = Date.now();
  private readonly capacity: number;
  private readonly refillPerSecond: number;

  constructor(capacity: number, refillPerSecond: number) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
  }

  take(key: string): boolean {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updated: now };
      this.buckets.set(key, bucket);
    } else {
      const elapsed = (now - bucket.updated) / 1000;
      if (elapsed > 0) {
        bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
        bucket.updated = now;
      }
    }
    this.sweep(now);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updated > 300_000) this.buckets.delete(key);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}
