import { createThread, postMessage } from "./discord";
import { eventsOn, fetchCalendar } from "./ics";
import { log } from "./log";
import { openingMessage, parseEvent, threadTitle } from "./match";
import type { Store } from "./store";

export async function runMatchThreads(env: Env, store: Store, targetDate: string): Promise<void> {
  const events = eventsOn(await fetchCalendar(env.MATCH_CALENDAR_ICS_URL), targetDate);
  if (events.length === 0) {
    log.info("no events", { date: targetDate });
    return;
  }
  log.info("events found", { date: targetDate, count: events.length });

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
    await postMessage(env.DISCORD_BOT_TOKEN, threadId, openingMessage(match));
    await store.markMatchThread(key, threadId);
    log.info("created thread", { threadId, key });
  }
}
