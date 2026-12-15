import { ensureOk, USER_AGENT } from "./discord";
import { log } from "./log";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface CalendarEvent {
  summary: string;
  location: string;
  /** JST の日付（YYYY-MM-DD） */
  date: string;
  /** JST のキックオフ（HH:MM）。終日イベント（キックオフ未定）は null */
  time: string | null;
}

interface Property {
  params: Map<string, string>;
  value: string;
}

export async function fetchCalendar(url: string): Promise<Uint8Array> {
  const response = await ensureOk(await fetch(url, { headers: { "User-Agent": USER_AGENT } }));
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * RFC 5545 の行折り返しをバイト列のまま戻してから UTF-8 として読む。
 * J リーグのカレンダーはマルチバイト文字の途中で折り返すため、行ごとに読むと文字化けする。
 */
function unfold(data: Uint8Array): string {
  const out: number[] = [];
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (byte === undefined) break;
    const crlf = byte === 0x0d && data[i + 1] === 0x0a;
    const lf = byte === 0x0a;
    if (crlf || lf) {
      const next = data[i + (crlf ? 2 : 1)];
      if (next === 0x20 || next === 0x09) {
        i += crlf ? 2 : 1;
        continue;
      }
    }
    out.push(byte);
  }
  return new TextDecoder().decode(new Uint8Array(out));
}

function parseLine(line: string): [string, Property] | null {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    if (ch !== ":" || quoted) continue;
    const [name = "", ...params] = line.slice(0, i).split(";");
    const paramMap = new Map(
      params.map((p) => {
        const eq = p.indexOf("=");
        return [p.slice(0, eq).toUpperCase(), p.slice(eq + 1).replace(/^"|"$/g, "")] as const;
      }),
    );
    return [name.toUpperCase(), { params: paramMap, value: line.slice(i + 1) }];
  }
  return null;
}

function unescapeText(value: string): string {
  return value.replace(/\\([,;nN\\])/g, (_, ch: string) => (ch === "n" || ch === "N" ? "\n" : ch));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** DTSTART を JST の日付と時刻にする。扱えない形式なら null。 */
function jstStart(prop: Property): { date: string; time: string | null } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(prop.value);
  if (m === null) return null;
  const [, y, mo, d, h, mi, , utc] = m;
  const date = `${y}-${mo}-${d}`;
  if (h === undefined || mi === undefined) return { date, time: null };
  if (utc === "Z") {
    const jst = new Date(
      Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)) + JST_OFFSET_MS,
    );
    return {
      date: jst.toISOString().slice(0, 10),
      time: `${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}`,
    };
  }
  // J リーグのカレンダーは TZID=Asia/Tokyo だけを使う。JST には夏時間が無いので、それ以外は扱わない
  const tzid = prop.params.get("TZID");
  if (tzid !== undefined && tzid !== "Asia/Tokyo") return null;
  return { date, time: `${h}:${mi}` };
}

function parseEvents(text: string): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  let props: Map<string, Property> | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line === "BEGIN:VEVENT") {
      props = new Map();
    } else if (line === "END:VEVENT" && props !== null) {
      const start = props.get("DTSTART");
      const summary = unescapeText(props.get("SUMMARY")?.value ?? "");
      const parsed = start === undefined ? null : jstStart(start);
      if (parsed === null) {
        log.warn("skipped event with unsupported DTSTART", { summary, dtstart: start?.value });
      } else {
        events.push({
          summary,
          location: unescapeText(props.get("LOCATION")?.value ?? ""),
          ...parsed,
        });
      }
      props = null;
    } else if (props !== null) {
      const parsed = parseLine(line);
      if (parsed !== null && !props.has(parsed[0])) props.set(...parsed);
    }
  }
  return events;
}

/** JST で targetDate（YYYY-MM-DD）に始まるイベントを返す。 */
export function eventsOn(data: Uint8Array, targetDate: string): CalendarEvent[] {
  return parseEvents(unfold(data)).filter((e) => e.date === targetDate);
}

export function jstDate(epochMs: number): string {
  return new Date(epochMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}
