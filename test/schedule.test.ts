import { describe, expect, it } from "vitest";
import { findEntry, parseScheduleHtml } from "../src/schedule";
import fixture from "./fixtures/games.html?raw";

describe("parseScheduleHtml", () => {
  it("extracts each match with round, clubs and venue", async () => {
    expect(await parseScheduleHtml(fixture)).toEqual([
      {
        month: 10,
        day: 10,
        round: "J2 第10節",
        clubs: ["甲府", "栃木C"],
        venue: "JIT リサイクルインク スタジアム",
      },
      {
        month: 10,
        day: 18,
        round: "J2 第11節",
        clubs: ["いわき", "甲府"],
        venue: "ハワイアンズスタジアムいわき",
      },
      {
        month: 2,
        day: 20,
        round: "J2 第23節",
        clubs: ["磐田", "甲府"],
        venue: "ヤマハスタジアム(磐田)",
      },
      {
        month: 9,
        day: 2,
        round: "ルヴァンカップ 1stラウンド 1回戦",
        clubs: ["FC大阪", "甲府"],
        venue: "たけびしスタジアム京都",
      },
      {
        month: 8,
        day: 26,
        round: "天皇杯 2回戦",
        clubs: ["札幌", "甲府"],
        venue: "大和ハウス プレミストドーム",
      },
      { month: 7, day: 25, round: null, clubs: ["松本", "甲府"], venue: "サンプロ アルウィン" },
    ]);
  });

  it("returns nothing for an unrelated page", async () => {
    expect(await parseScheduleHtml("<html><body><p>メンテナンス中</p></body></html>")).toEqual([]);
  });
});

describe("findEntry", () => {
  it("matches by month, day and opponent", async () => {
    const entries = await parseScheduleHtml(fixture);
    expect(findEntry(entries, "2027-02-20", "磐田")?.round).toBe("J2 第23節");
    expect(findEntry(entries, "2027-02-20", "湘南")).toBeUndefined();
    expect(findEntry(entries, "2027-02-21", "磐田")).toBeUndefined();
  });
});
