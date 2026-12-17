import { ensureOk, USER_AGENT } from "./discord";
import { decodeEntities } from "./html";

const SCHEDULE_URL = "https://www.ventforet.jp/games";

/** クラブ公式の日程ページの1試合分。ページに年は載っていない。 */
export interface ScheduleEntry {
  month: number;
  day: number;
  /** 大会と節（`J2 第11節`・`天皇杯 2回戦`）。練習試合など欄が無ければ null */
  round: string | null;
  /** ホーム、アウェイの順 */
  clubs: string[];
  venue: string | null;
}

interface Draft {
  date: string | null;
  round: string | null;
  clubs: string[];
  venue: string | null;
}

/** 公式サイトは `&nbsp` をセミコロン無しで書くので、文字参照を戻す前に空白にする。 */
function clean(text: string): string {
  return decodeEntities(text.replace(/&nbsp;?/g, " "))
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
}

/** 本文の1行目を `J2 第11節` の形にしたいので、冠スポンサー名とシーズン表記を落とす。 */
function cleanRound(text: string): string | null {
  const round = clean(text)
    .replace(/^明治安田/, "")
    .replace(/^\d{4}\/\d{2}/, "")
    .trim();
  return round === "" ? null : round;
}

export async function parseScheduleHtml(html: string): Promise<ScheduleEntry[]> {
  const drafts: Draft[] = [];
  let current: Draft | null = null;

  const capture = (assign: (draft: Draft, text: string) => void) => {
    let buffer: string | null = null;
    return {
      element(el: Element) {
        const draft = current;
        if (draft === null) return;
        buffer = "";
        el.onEndTag(() => {
          assign(draft, buffer ?? "");
          buffer = null;
        });
      },
      text(chunk: Text) {
        if (buffer !== null) buffer += chunk.text;
      },
    };
  };

  const rewriter = new HTMLRewriter()
    .on(".gameScheduleList__item", {
      element() {
        current = { date: null, round: null, clubs: [], venue: null };
        drafts.push(current);
      },
    })
    // ホーム・アウェイ・中立地で要素名が変わる（`__head__home|away|no`）
    .on(
      ".gameScheduleList__head div",
      capture((draft, text) => {
        draft.venue ??= clean(text) || null;
      }),
    )
    .on(
      ".gameScheduleList__season",
      capture((draft, text) => {
        draft.round = cleanRound(text);
      }),
    )
    .on(
      ".gameScheduleList__date strong",
      capture((draft, text) => {
        draft.date = clean(text);
      }),
    )
    .on(
      ".gameScheduleList__clubName",
      capture((draft, text) => {
        draft.clubs.push(clean(text));
      }),
    );
  await rewriter.transform(new Response(html)).arrayBuffer();

  const entries: ScheduleEntry[] = [];
  for (const { date, round, clubs, venue } of drafts) {
    const m = /^(\d{1,2})\.(\d{1,2})$/.exec(date ?? "");
    if (m === null) continue;
    entries.push({ month: Number(m[1]), day: Number(m[2]), round, clubs, venue });
  }
  return entries;
}

export async function fetchSchedule(): Promise<ScheduleEntry[]> {
  const response = await ensureOk(
    await fetch(SCHEDULE_URL, { headers: { "User-Agent": USER_AGENT } }),
  );
  return parseScheduleHtml(await response.text());
}

/** date（YYYY-MM-DD）に opponent と戦う試合を探す。 */
export function findEntry(
  entries: ScheduleEntry[],
  date: string,
  opponent: string,
): ScheduleEntry | undefined {
  const [, month, day] = date.split("-").map(Number);
  return entries.find((e) => e.month === month && e.day === day && e.clubs.includes(opponent));
}
