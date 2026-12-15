import { describe, expect, it, vi } from "vitest";
import { eventsOn, jstDate } from "../src/ics";

const encode = (s: string) => new TextEncoder().encode(s);
const SUMMARY = encode("[Ｊ２]:[A]VS今治 [キックオフ時間]14:05");
// J リーグのカレンダーと同じく、マルチバイト文字（「時」）の途中で折り返す
const FOLD_AT = SUMMARY.indexOf(encode("時")[0] ?? 0) + 1;

function concat(...parts: (string | Uint8Array)[]): Uint8Array {
  const chunks = parts.map((p) => (typeof p === "string" ? encode(p) : p));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

const ICS = concat(
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n",
  "BEGIN:VEVENT\r\nUID:1\r\nDTSTART;TZID=Asia/Tokyo:20261031T140500\r\n",
  "SUMMARY:",
  SUMMARY.slice(0, FOLD_AT),
  "\r\n ",
  SUMMARY.slice(FOLD_AT),
  "\r\nLOCATION:アシさと\r\nEND:VEVENT\r\n",
  "BEGIN:VEVENT\r\nUID:2\r\nDTSTART:20261030T153000Z\r\n",
  "SUMMARY:[Ｊ２]:[H]VS新潟\r\nEND:VEVENT\r\n",
  "BEGIN:VEVENT\r\nUID:3\r\nDTSTART;VALUE=DATE:20270220\r\n",
  "SUMMARY:[Ｊ２]:[A]VS磐田\r\nEND:VEVENT\r\n",
  "END:VCALENDAR\r\n",
);

describe("eventsOn", () => {
  it("unfolds a line split inside a multibyte character", () => {
    const [event] = eventsOn(ICS, "2026-10-31");
    expect(event?.summary).toBe("[Ｊ２]:[A]VS今治 [キックオフ時間]14:05");
    expect(event?.location).toBe("アシさと");
  });

  it("returns the JST start time", () => {
    const [event] = eventsOn(ICS, "2026-10-31");
    expect(event?.time).toBe("14:05");
  });

  it("judges the date in JST", () => {
    // 2026-10-30T15:30Z は JST では 10/31 00:30
    const events = eventsOn(ICS, "2026-10-31");
    expect(events.map((e) => e.summary)).toEqual([
      "[Ｊ２]:[A]VS今治 [キックオフ時間]14:05",
      "[Ｊ２]:[H]VS新潟",
    ]);
    expect(events[1]?.time).toBe("00:30");
    expect(eventsOn(ICS, "2026-10-30")).toEqual([]);
  });

  it("treats an all-day event as kickoff undecided", () => {
    expect(eventsOn(ICS, "2027-02-20")).toEqual([
      { summary: "[Ｊ２]:[A]VS磐田", location: "", date: "2027-02-20", time: null },
    ]);
  });

  it("unescapes TEXT values", () => {
    const ics = encode(
      "BEGIN:VEVENT\nDTSTART;VALUE=DATE:20270220\nSUMMARY:a\\, b\\; c\\\\d\\ne\nEND:VEVENT\n",
    );
    expect(eventsOn(ics, "2027-02-20")[0]?.summary).toBe("a, b; c\\d\ne");
  });

  it("skips events in other time zones", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const ics = encode(
      'BEGIN:VEVENT\nDTSTART;TZID="Europe/Paris":20270220T120000\nSUMMARY:x\nEND:VEVENT\n',
    );
    expect(eventsOn(ics, "2027-02-20")).toEqual([]);
  });
});

describe("jstDate", () => {
  it("uses the JST calendar date", () => {
    // 23:00 UTC の cron は JST の翌日 8:00
    expect(jstDate(Date.UTC(2026, 9, 30, 23, 0))).toBe("2026-10-31");
  });
});
