import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../src/ics";
import { type Match, openingMessage, parseEvent, threadTitle } from "../src/match";

function event(
  summary: string,
  location = "",
  date = "2026-10-31",
  time: string | null = "14:05",
): CalendarEvent {
  return { summary, location, date, time };
}

function parse(summary: string, location = "", date?: string, time?: string | null): Match {
  const match = parseEvent(event(summary, location, date, time));
  if (match === null) throw new Error(`unparseable: ${summary}`);
  return match;
}

describe("parseEvent", () => {
  it("parses an away match", () => {
    expect(parse("[Ｊ２]:[A]VS今治 [キックオフ時間]14:05", "アシさと")).toEqual({
      date: "2026-10-31",
      kickoff: "14:05",
      competition: "J2",
      round: null,
      home: "今治",
      away: "甲府",
      opponent: "今治",
      venue: "アシさと",
    });
  });

  it("parses a home match", () => {
    const match = parse("[Ｊ２]:[H]VS新潟 [キックオフ時間]14:00");
    expect([match.home, match.away, match.opponent]).toEqual(["甲府", "新潟", "新潟"]);
  });

  it("normalizes fullwidth characters", () => {
    const match = parse("[Ｊ２]:[A]VS栃木Ｃ", "ＪＩＴス");
    expect(match.opponent).toBe("栃木C");
    expect(match.venue).toBe("JITス");
  });

  it("keeps an undecided kickoff as null", () => {
    const match = parse("[Ｊ２]:[A]VS磐田", "", "2027-02-20", null);
    expect(match.date).toBe("2027-02-20");
    expect(match.kickoff).toBeNull();
  });

  it("ignores a garbled kickoff suffix", () => {
    // 配信元が折り返し時に壊した文字（U+FFFD）がそのまま含まれることがある
    expect(parse("[Ｊ２・Ｊ３百年構想]:[H]VSいわき [キックオフ時���]14:00").opponent).toBe(
      "いわき",
    );
  });

  it("returns null for an unparseable summary", () => {
    expect(parseEvent(event("J2 山形-甲府"))).toBeNull();
  });
});

describe("threadTitle", () => {
  it("uses the opponent for league matches", () => {
    expect(threadTitle(parse("[Ｊ２]:[A]VS今治"))).toBe("10/31 今治");
  });

  it("does not zero-pad the date", () => {
    expect(threadTitle(parse("[Ｊ２]:[A]VS磐田", "", "2027-02-07", null))).toBe("2/7 磐田");
  });

  it("abbreviates the Levain Cup", () => {
    expect(threadTitle(parse("[YLC]:[A]VSFC大阪"))).toBe("10/31 FC大阪（ルヴァン）");
  });

  it("adds the Emperor's Cup", () => {
    expect(threadTitle(parse("[天皇杯]:[A]VS鹿島"))).toBe("10/31 鹿島（天皇杯）");
  });

  it("uses an unknown competition as is", () => {
    expect(threadTitle(parse("[Ｊ２・Ｊ３百年構想]:[H]VS福島"))).toBe(
      "10/31 福島（J2・J3百年構想）",
    );
  });
});

describe("openingMessage", () => {
  it("lists competition, card, kickoff and venue", () => {
    expect(openingMessage(parse("[Ｊ２]:[A]VS今治 [キックオフ時間]14:05", "アシさと"))).toBe(
      "J2\n今治 vs 甲府\nキックオフ: 14:05\n会場: アシさと",
    );
  });

  it("prefers the round from the club schedule", () => {
    const match = parse(
      "[Ｊ２]:[A]VSいわき [キックオフ時間]13:00",
      "ハワスタ",
      "2026-10-18",
      "13:00",
    );
    expect(
      openingMessage({ ...match, round: "J2 第11節", venue: "ハワイアンズスタジアムいわき" }),
    ).toBe("J2 第11節\nいわき vs 甲府\nキックオフ: 13:00\n会場: ハワイアンズスタジアムいわき");
  });

  it("spells out the Levain Cup", () => {
    expect(openingMessage(parse("[YLC]:[A]VSFC大阪")).startsWith("ルヴァンカップ\n")).toBe(true);
  });

  it("shows an undecided kickoff", () => {
    expect(openingMessage(parse("[Ｊ２]:[A]VS磐田", "", "2027-02-20", null))).toContain(
      "キックオフ: 未定",
    );
  });

  it("omits a missing venue", () => {
    expect(openingMessage(parse("[Ｊ２]:[A]VS今治"))).not.toContain("会場");
  });
});
