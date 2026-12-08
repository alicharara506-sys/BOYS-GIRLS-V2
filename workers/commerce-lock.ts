import { DurableObject } from "cloudflare:workers";

// D1 has no multi-statement transactions, so every save action (sale, stock, return...) takes
// this single shop-wide lease first. One holder at a time; a lease expires so a crashed request
// cannot block the till.
export const LEASE_MS = 30_000;
export class CommerceLock extends DurableObject {
  private holder: { id: string; expires: number } | null = null;
  private waiters: (() => void)[] = [];
  async acquire(waitMs = 15_000): Promise<string | null> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      if (!this.holder || this.holder.expires <= Date.now()) {
        const id = crypto.randomUUID();
        this.holder = { id, expires: Date.now() + LEASE_MS };
        return id;
      }
      if (Date.now() >= deadline) return null;
      // Woken by release, or re-checked every second in case the holder's lease expired.
      await new Promise<void>((resolve) => { this.waiters.push(resolve); setTimeout(resolve, 1000); });
    }
  }
  async release(id: string) {
    if (this.holder?.id !== id) return;
    this.holder = null;
    for (const wake of this.waiters.splice(0)) wake();
  }
}
