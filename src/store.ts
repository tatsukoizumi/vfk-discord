export class Store {
  constructor(private readonly db: D1Database) {}

  async getCursor(name: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT value FROM cursors WHERE name = ?")
      .bind(name)
      .first<{ value: string }>();
    return row?.value ?? null;
  }

  async setCursor(name: string, value: string): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO cursors (name, value) VALUES (?1, ?2) " +
          "ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      )
      .bind(name, value)
      .run();
  }

  async matchThreadExists(key: string): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM match_threads WHERE key = ?")
      .bind(key)
      .first();
    return row !== null;
  }

  async markMatchThread(key: string, threadId: string): Promise<void> {
    await this.db
      .prepare("INSERT OR REPLACE INTO match_threads (key, thread_id) VALUES (?1, ?2)")
      .bind(key, threadId)
      .run();
  }
}
