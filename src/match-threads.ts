import { createThread, postMessage } from "./discord";
import { eventsOn, fetchCalendar } from "./ics";
import { log } from "./log";
import { type Match, openingMessage, parseEvent, threadTitle } from "./match";
import { fetchSchedule, findEntry, type ScheduleEntry } from "./schedule";
import type { Store } from "./store";

export async function runMatchThreads(env: Env, store: Store, targetDate: string): Promise<void> {
  const events = eventsOn(await fetchCalendar(env.MATCH_CALENDAR_ICS_URL), targetDate);
  if (events.length === 0) {
    log.info("no events", { date: targetDate });
    return;
  }
  log.info("events found", { date: targetDate, count: events.length });
  const schedule = await loadSchedule();

  for (const event of events) {
    const match = parseEvent(event);
    if (match === null) {
      // ICS の件名形式が変わった可能性があるので気づけるように warn にする
      log.warn("could not parse event", { summary: event.summary });
      continue;
    }

    const key = `${match.date}_${match.opponent}`;
    if (await store.matchThreadExists(key)) {
      log.info("thread already created", { key });
      continue;
    }

    // 先にスレッドを作ることで、途中失敗→再実行時にチャンネルへ孤児メッセージが残らない
    const threadId = await createThread(
      env.DISCORD_BOT_TOKEN,
      env.DISCORD_MATCH_CHANNEL_ID,
      threadTitle(match),
    );
    await postMessage(
      env.DISCORD_BOT_TOKEN,
      threadId,
      openingMessage(withSchedule(match, schedule)),
    );
    await store.markMatchThread(key, threadId);
    log.info("created thread", { threadId, key });
  }
}

/** 日程ページは本文を補うだけなので、取れなくてもスレッドは作る。 */
async function loadSchedule(): Promise<ScheduleEntry[]> {
  try {
    return await fetchSchedule();
  } catch (error) {
    log.warn("could not load schedule", {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function withSchedule(match: Match, schedule: ScheduleEntry[]): Match {
  const entry = findEntry(schedule, match.date, match.opponent);
  if (entry === undefined) {
    // 日程ページの構造が変わった可能性があるので気づけるように warn にする
    log.warn("no schedule entry for match", { date: match.date, opponent: match.opponent });
    return match;
  }
  return { ...match, round: entry.round, venue: entry.venue ?? match.venue };
}
