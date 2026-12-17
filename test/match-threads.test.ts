import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runMatchThreads } from "../src/match-threads";
import { Store } from "../src/store";
import schedule from "./fixtures/games.html?raw";
import { json, resetDb, stubFetch } from "./helpers";

const ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT",
  "DTSTART;TZID=Asia/Tokyo:20261018T130000",
  "SUMMARY:[Ｊ２]:[A]VSいわき [キックオフ時間]13:00",
  "LOCATION:ハワスタ",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;TZID=Asia/Tokyo:20261018T190000",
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

  const SCHEDULE_URL = "https://www.ventforet.jp/games";
  const FALLBACK_MESSAGE = "J2\nいわき vs 甲府\nキックオフ: 13:00\n会場: ハワスタ";

  function serve(scheduleResponse = () => new Response(schedule)): Request[] {
    return stubFetch((request) => {
      if (request.url === env.MATCH_CALENDAR_ICS_URL) return new Response(ICS);
      if (request.url === SCHEDULE_URL) return scheduleResponse();
      if (request.url.endsWith("/threads")) return json({ id: "999" });
      return json({ id: "1" });
    });
  }

  it("creates the thread before posting the opening message", async () => {
    const requests = serve();

    await runMatchThreads(env, store, "2026-10-18");

    const discord = requests.filter((r) => r.url.includes("discord.com"));
    expect(discord.map((r) => new URL(r.url).pathname)).toEqual([
      `/api/v10/channels/${env.DISCORD_MATCH_CHANNEL_ID}/threads`,
      "/api/v10/channels/999/messages",
    ]);
    expect(await discord[0]?.json()).toMatchObject({ name: "10/18 いわき" });
    expect(await discord[1]?.json()).toEqual({
      content: "J2 第11節\nいわき vs 甲府\nキックオフ: 13:00\n会場: ハワイアンズスタジアムいわき",
    });
    expect(await store.matchThreadExists("2026-10-18_いわき")).toBe(true);
  });

  it("falls back to the calendar when the schedule page fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const requests = serve(() => new Response("", { status: 503 }));

    await runMatchThreads(env, store, "2026-10-18");

    const message = requests.find((r) => r.url.endsWith("/messages"));
    expect(await message?.json()).toEqual({ content: FALLBACK_MESSAGE });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ message: "could not load schedule" }),
    );
  });

  it("falls back to the calendar when the schedule has no such match", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const requests = serve(() => new Response("<html><body></body></html>"));

    await runMatchThreads(env, store, "2026-10-18");

    const message = requests.find((r) => r.url.endsWith("/messages"));
    expect(await message?.json()).toEqual({ content: FALLBACK_MESSAGE });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ message: "no schedule entry for match", opponent: "いわき" }),
    );
  });

  it("skips matches whose thread already exists", async () => {
    await store.markMatchThread("2026-10-18_いわき", "999");
    const requests = serve();

    await runMatchThreads(env, store, "2026-10-18");

    expect(requests.filter((r) => r.url.includes("discord.com"))).toEqual([]);
  });

  it("does nothing on a day without matches", async () => {
    const requests = serve();
    await runMatchThreads(env, store, "2026-11-01");
    expect(requests.map((r) => r.url)).toEqual([env.MATCH_CALENDAR_ICS_URL]);
  });

  it("sends the bot token and a user agent", async () => {
    const requests = serve();
    await runMatchThreads(env, store, "2026-10-18");
    const discord = requests.find((r) => r.url.includes("discord.com"));
    expect(requests[0]?.headers.get("User-Agent")).toContain("vfk-discord");
    expect(requests[1]?.headers.get("User-Agent")).toContain("vfk-discord");
    expect(discord?.headers.get("Authorization")).toBe(`Bot ${env.DISCORD_BOT_TOKEN}`);
  });
});
