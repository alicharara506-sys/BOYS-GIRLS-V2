import { DurableObject } from "cloudflare:workers";

type Entry = { key: string; failed: number; pending: number; until: number };
type Lease = { id: string; keys: string; expires: number };
const WINDOW = 15 * 60 * 1000;

// One shared coordinator preserves the Node limiter's email+IP reservations across isolates.
// SQLite keeps the window intact when the object is evicted or the Worker is updated.
export class AttemptRateLimiter extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, failed INTEGER NOT NULL, pending INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS leases (id TEXT PRIMARY KEY, keys TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS lease_expiry ON leases(expires);
    `);
  }
  private finish(id: string, failed: boolean, clearKey?: string) {
    const sql = this.ctx.storage.sql;
    const lease = sql.exec<Lease>("SELECT * FROM leases WHERE id = ?", id).toArray()[0];
    if (!lease) return;
    for (const key of JSON.parse(lease.keys) as string[])
      sql.exec("UPDATE attempts SET pending = max(0, pending - 1), failed = failed + ?, until = CASE WHEN ? THEN ? ELSE until END WHERE key = ?", failed ? 1 : 0, failed ? 1 : 0, Date.now() + WINDOW, key);
    if (!failed && clearKey) sql.exec("UPDATE attempts SET failed = 0 WHERE key = ?", clearKey);
    sql.exec("DELETE FROM leases WHERE id = ?", id);
  }
  async fetch(request: Request) {
    const input = await request.json() as { action: string; keys?: { key: string; limit: number }[]; id?: string; failed?: boolean; clearKey?: string };
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql, now = Date.now();
      for (const lease of sql.exec<Lease>("SELECT * FROM leases WHERE expires <= ?", now).toArray()) this.finish(lease.id, true);
      sql.exec("DELETE FROM attempts WHERE pending = 0 AND until <= ?", now);
      if (input.action === "finish") {
        this.finish(input.id || "", Boolean(input.failed), input.clearKey);
        return Response.json({ finished: true });
      }
      const keys = [...new Map((input.keys || []).map((item) => [item.key, item])).values()];
      if (!keys.length || keys.length > 2) return new Response("Invalid reservation", { status: 400 });
      let missing = 0;
      for (const { key, limit } of keys) {
        const entry = sql.exec<Entry>("SELECT * FROM attempts WHERE key = ?", key).toArray()[0];
        if (!entry) missing++;
        if (entry && (entry.until > now ? entry.failed : 0) + entry.pending >= limit) return Response.json({ id: null });
      }
      const count = sql.exec<{ count: number }>("SELECT count(*) AS count FROM attempts").one().count;
      if (count + missing > 5000) return Response.json({ id: null });
      for (const { key } of keys) {
        sql.exec("INSERT INTO attempts(key, failed, pending, until) VALUES (?, 0, 1, ?) ON CONFLICT(key) DO UPDATE SET failed = CASE WHEN until <= ? THEN 0 ELSE failed END, pending = pending + 1", key, now + WINDOW, now);
      }
      const id = crypto.randomUUID();
      sql.exec("INSERT INTO leases(id, keys, expires) VALUES (?, ?, ?)", id, JSON.stringify(keys.map(({ key }) => key)), now + 60000);
      return Response.json({ id });
    });
  }
}
