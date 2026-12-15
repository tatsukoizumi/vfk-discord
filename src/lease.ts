// Cron の wall-clock 上限（15 分）より短くする。落ちた実行のリースが次の実行を長く止めないため
export const LEASE_TTL_MS = 10 * 60 * 1000;

async function acquire(
  db: D1Database,
  name: string,
  holder: string,
  now: number,
): Promise<boolean> {
  // D1 は単一プライマリの SQLite なので、この 1 文は原子的に評価される
  const row = await db
    .prepare(
      "INSERT INTO leases (name, holder, expires_at) VALUES (?1, ?2, ?3) " +
        "ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at " +
        "WHERE leases.expires_at <= ?4 RETURNING holder",
    )
    .bind(name, holder, now + LEASE_TTL_MS, now)
    .first<{ holder: string }>();
  return row?.holder === holder;
}

async function release(db: D1Database, name: string, holder: string): Promise<void> {
  await db.prepare("DELETE FROM leases WHERE name = ?1 AND holder = ?2").bind(name, holder).run();
}

/** リースを取れたときだけ fn を実行し、実行したかを返す。 */
export async function withLease(
  db: D1Database,
  name: string,
  fn: () => Promise<void>,
  now: number = Date.now(),
): Promise<boolean> {
  const holder = crypto.randomUUID();
  if (!(await acquire(db, name, holder, now))) return false;
  try {
    await fn();
  } finally {
    await release(db, name, holder);
  }
  return true;
}
