import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runMatchThreads } from "../src/match-threads";
import { Store } from "../src/store";
import { json, resetDb, stubFetch } from "./helpers";

const ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT",
  "DTSTART;TZID=Asia/Tokyo:20261031T140500",
  "SUMMARY:[Ｊ２]:[A]VS今治 [キックオフ時間]14:05",
  "LOCATION:アシさと",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;TZID=Asia/Tokyo:20261031T190000",
  "SUMMARY:練習試合 甲府-山梨学院",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("runMatchThreads", () => {
  const store = new Store(env.DB);
  beforeEach(async () => {
    await resetDb();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  function serve(): Request[] {
    return stubFetch((request) => {
      if (request.url === env.MATCH_CALENDAR_ICS_URL) return new Response(ICS);
      if (request.url.endsWith("/threads")) return json({ id: "999" });
      return json({ id: "1" });
    });
  }

  it("creates the thread before posting the opening message", async () => {
    const requests = serve();

    await runMatchThreads(env, store, "2026-10-31");

    const discord = requests.filter((r) => r.url.includes("discord.com"));
    expect(discord.map((r) => new URL(r.url).pathname)).toEqual([
      `/api/v10/channels/${env.DISCORD_MATCH_CHANNEL_ID}/threads`,
      "/api/v10/channels/999/messages",
    ]);
    expect(await discord[0]?.json()).toMatchObject({ name: "10/31 今治" });
    expect(await discord[1]?.json()).toEqual({
      content: "J2\n今治 vs 甲府\nキックオフ: 14:05\n会場: アシさと",
    });
    expect(await store.matchThreadExists("2026-10-31_今治")).toBe(true);
  });

  it("skips matches whose thread already exists", async () => {
    await store.markMatchThread("2026-10-31_今治", "999");
    const requests = serve();

    await runMatchThreads(env, store, "2026-10-31");

    expect(requests.filter((r) => r.url.includes("discord.com"))).toEqual([]);
  });

  it("does nothing on a day without matches", async () => {
    const requests = serve();
    await runMatchThreads(env, store, "2026-11-01");
    expect(requests.map((r) => r.url)).toEqual([env.MATCH_CALENDAR_ICS_URL]);
  });

  it("sends the bot token and a user agent", async () => {
    const requests = serve();
    await runMatchThreads(env, store, "2026-10-31");
    expect(requests[0]?.headers.get("User-Agent")).toContain("vfk-discord");
    expect(requests[1]?.headers.get("Authorization")).toBe(`Bot ${env.DISCORD_BOT_TOKEN}`);
  });
});
