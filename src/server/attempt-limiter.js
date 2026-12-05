// Bound both active attempts and failures; never evict live entries to admit a new attacker key.
export class AttemptLimiter {
  constructor({
    windowMs = 15 * 60 * 1000,
    capacity = 5000,
    now = Date.now,
  } = {}) {
    this.windowMs = windowMs;
    this.capacity = capacity;
    this.now = now;
    this.entries = new Map();
  }
  clearFailures(key) {
    const entry = this.entries.get(key);
    if (entry) entry.failed = 0;
  }
  reserve(keys) {
    const now = this.now();
    for (const [key, entry] of this.entries)
      if (!entry.pending && entry.until <= now) this.entries.delete(key);
    const unique = [
      ...new Map(keys.map(({ key, limit }) => [key, { key, limit }])).values(),
    ];
    const missing = unique.filter(({ key }) => !this.entries.has(key)).length;
    if (this.entries.size + missing > this.capacity) return null;
    for (const { key, limit } of unique) {
      const entry = this.entries.get(key);
      if (
        entry &&
        (entry.until > now ? entry.failed : 0) + entry.pending >= limit
      )
        return null;
    }
    const held = unique.map(({ key }) => {
      let entry = this.entries.get(key);
      if (!entry) {
        entry = { failed: 0, pending: 0, until: now + this.windowMs };
        this.entries.set(key, entry);
      }
      if (entry.until <= now) entry.failed = 0;
      entry.pending++;
      return entry;
    });
    let finished = false;
    return (failed) => {
      if (finished) return;
      finished = true;
      for (const entry of held) {
        entry.pending--;
        if (failed) {
          entry.failed++;
          entry.until = this.now() + this.windowMs;
        }
      }
    };
  }
}
