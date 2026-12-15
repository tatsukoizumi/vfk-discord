import { ensureOk, sendWebhookEmbeds, USER_AGENT } from "./discord";
import { decodeEntities } from "./html";
import { log } from "./log";
import type { Store } from "./store";

const TOP_URL = "https://www.ventforet.jp";
export const LOGO_URL =
  "https://cdn.www.ventforet.jp/system/images/club/95/original/27.png?1330092232";
const AUTHOR_NAME = "ヴァンフォーレ甲府公式";

// カテゴリごとにチャンネルを分けたいので、チャンネルごとに Webhook を使い分ける
const CATEGORIES = [
  { name: "MATCH", path: "match", webhook: (env: Env) => env.DISCORD_WEBHOOK_URL_MATCH },
  { name: "TEAM", path: "team", webhook: (env: Env) => env.DISCORD_WEBHOOK_URL_TEAM },
  { name: "OTHER", path: "other", webhook: (env: Env) => env.DISCORD_WEBHOOK_URL_OTHER },
] as const;

export interface NewsItem {
  id: string;
  url: string;
  title: string;
  image: string;
}

interface Draft {
  href: string | null;
  title: string | null;
  image: string | null;
}

export async function parseNewsHtml(html: string, indexUrl: string): Promise<NewsItem[]> {
  const drafts: Draft[] = [];
  let current: Draft | null = null;
  let inTitle = false;

  const rewriter = new HTMLRewriter()
    .on("a.newsList__item", {
      element(el) {
        current = { href: el.getAttribute("href"), title: null, image: null };
        drafts.push(current);
      },
    })
    .on("a.newsList__item .top-news__information__detail", {
      element(el) {
        if (current === null || current.title !== null) return;
        current.title = "";
        inTitle = true;
        el.onEndTag(() => {
          inTitle = false;
        });
      },
      text(chunk) {
        if (inTitle && current?.title != null) current.title += chunk.text;
      },
    })
    .on("a.newsList__item .newsList__itemImage img", {
      element(el) {
        if (current !== null && current.image === null) current.image = el.getAttribute("src");
      },
    });
  await rewriter.transform(new Response(html)).arrayBuffer();

  const items: NewsItem[] = [];
  for (const { href, title, image } of drafts) {
    if (href === null || title === null || image === null) continue;
    const id = decodeEntities(href).split("/").at(-1) ?? "";
    items.push({
      id,
      url: `${indexUrl}/${id}`,
      title: decodeEntities(title),
      image: decodeEntities(image),
    });
  }
  return items;
}

export async function runNews(env: Env, store: Store): Promise<void> {
  for (const category of CATEGORIES) {
    const indexUrl = `${TOP_URL}/news/${category.path}`;
    // 公式サイトは User-Agent の無いリクエストを 403 で拒む。Workers の fetch は既定で付けない
    const response = await ensureOk(
      await fetch(indexUrl, { headers: { "User-Agent": USER_AGENT } }),
    );
    const items = await parseNewsHtml(await response.text(), indexUrl);

    // 保存済みの最新 ID 以降（より新しいもの）だけを対象にする
    const cursor = `news:${category.name}`;
    const savedId = await store.getCursor(cursor);
    const savedIndex = items.findIndex((item) => item.id === savedId);
    const newItems = savedIndex === -1 ? items : items.slice(0, savedIndex);
    const [latest] = newItems;
    if (latest === undefined) {
      log.info("no new items", { category: category.name });
      continue;
    }

    await store.setCursor(cursor, latest.id);

    // 古い順に送信する
    for (const item of newItems.toReversed()) {
      log.info("sending news", { id: item.id, title: item.title });
      await sendWebhookEmbeds(category.webhook(env), [
        {
          author: { name: AUTHOR_NAME, url: TOP_URL, icon_url: LOGO_URL },
          title: item.title,
          url: item.url,
          thumbnail: { url: item.image },
        },
      ]);
    }
  }
}
