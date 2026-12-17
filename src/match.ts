import type { CalendarEvent } from "./ics";

const HOME_TEAM = "甲府";

const LEAGUES = new Set(["J1", "J2", "J3"]);
// スレッド名の括弧書き。未登録の大会は大会名をそのまま使う
const CUP_SUFFIXES: Record<string, string> = { YLC: "ルヴァン" };
const COMPETITION_NAMES: Record<string, string> = { YLC: "ルヴァンカップ" };

// J リーグ公式カレンダーの件名: `[J2]:[A]VS今治 [キックオフ時間]14:05`（キックオフ未定なら後半なし）
const SUMMARY = /^\[(?<competition>[^\]]+)\]:\[(?<side>[HA])\]VS(?<opponent>\S+)/;

export interface Match {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM。終日イベント（キックオフ未定）は null */
  kickoff: string | null;
  competition: string;
  /** 大会と節（`J2 第11節`）。ICS には無く、クラブ公式の日程ページで補う */
  round: string | null;
  home: string;
  away: string;
  opponent: string;
  venue: string;
}

/** 全角英数字（`Ｊ２`・`栃木Ｃ`）を半角にそろえる。 */
function normalize(text: string): string {
  return text.normalize("NFKC").trim();
}

/** カレンダーイベントを Match にする。件名を解釈できなければ null。 */
export function parseEvent(event: CalendarEvent): Match | null {
  const groups = SUMMARY.exec(normalize(event.summary))?.groups;
  const { competition, side, opponent } = groups ?? {};
  if (competition === undefined || side === undefined || opponent === undefined) return null;
  const [home, away] = side === "H" ? [HOME_TEAM, opponent] : [opponent, HOME_TEAM];
  return {
    date: event.date,
    kickoff: event.time,
    competition,
    round: null,
    home,
    away,
    opponent,
    venue: normalize(event.location),
  };
}

export function threadTitle(match: Match): string {
  const [, month, day] = match.date.split("-").map(Number);
  const dateLabel = `${month}/${day}`;
  if (LEAGUES.has(match.competition)) return `${dateLabel} ${match.opponent}`;
  const suffix = CUP_SUFFIXES[match.competition] ?? match.competition;
  return `${dateLabel} ${match.opponent}（${suffix}）`;
}

export function openingMessage(match: Match): string {
  const lines = [
    match.round ?? COMPETITION_NAMES[match.competition] ?? match.competition,
    `${match.home} vs ${match.away}`,
    `キックオフ: ${match.kickoff ?? "未定"}`,
  ];
  if (match.venue) lines.push(`会場: ${match.venue}`);
  return lines.join("\n");
}
