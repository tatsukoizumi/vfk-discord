import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseNewsHtml, runNews } from "../src/news";
import { Store } from "../src/store";
import fixture from "./fixtures/news_match.html?raw";
import { json, resetDb, stubFetch } from "./helpers";

const INDEX_URL = "https://www.ventforet.jp/news/match";

describe("parseNewsHtml", () => {
  it("extracts items in page order", async () => {
    expect(await parseNewsHtml(fixture, INDEX_URL)).toEqual([
      {
        id: "20260902_02",
        url: "https://www.ventforet.jp/news/match/20260902_02",
        title: "9月5日（土）山形戦 チケット完売のお知らせ",
        image: "https://cdn.www.ventforet.jp/system/news_images/20260902_02.jpg",
      },
      {
        id: "20260902_01",
        url: "https://www.ventforet.jp/news/match/20260902_01",
        title: "9月2日（水）FC大阪戦 イベント情報",
        image: "https://cdn.www.ventforet.jp/system/news_images/20260902_01.jpg",
      },
      {
        id: "20260901_01",
        url: "https://www.ventforet.jp/news/match/20260901_01",
        title: "ファンクラブ会員限定イベントのご案内",
        image: "https://cdn.www.ventforet.jp/system/news_images/20260901_01.jpg",
      },
    ]);
  });

  it("returns nothing for an empty page", async () => {
    expect(await parseNewsHtml("<html><body></body></html>", INDEX_URL)).toEqual([]);
  });

  it("decodes character references and skips incomplete items", async () => {
    const html = `
      <a class="newsList__item" href="/news/team/1">
        <div class="newsList__itemImage"><img src="https://example.com/a.jpg?x=1&amp;y=2"></div>
        <div class="top-news__information__detail">A &amp; B &#x2014; C</div>
      </a>
      <a class="newsList__item" href="/news/team/2">
        <div class="top-news__information__detail">no image</div>
      </a>`;
    expect(await parseNewsHtml(html, "https://www.ventforet.jp/news/team")).toEqual([
      {
        id: "1",
        url: "https://www.ventforet.jp/news/team/1",
        title: "A & B — C",
        image: "https://example.com/a.jpg?x=1&y=2",
      },
    ]);
  });
});

describe("runNews", () => {
  const store = new Store(env.DB);
  beforeEach(async () => {
    await resetDb();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  function serve(): Request[] {
    return stubFetch((request) => {
      if (request.url === INDEX_URL) return new Response(fixture);
      if (request.url.startsWith("https://www.ventforet.jp/news/"))
        return new Response("<html></html>");
      return json({ id: "1" });
    });
  }

  it("sends items newer than the cursor, oldest first", async () => {
    await store.setCursor("news:MATCH", "20260901_01");
    const requests = serve();

    await runNews(env, store);

    const sent = requests.filter((r) => r.url.startsWith(env.DISCORD_WEBHOOK_URL_MATCH));
    const titles = await Promise.all(
      sent.map(async (r) => ((await r.json()) as { embeds: { title: string }[] }).embeds[0]?.title),
    );
    expect(titles).toEqual([
      "9月2日（水）FC大阪戦 イベント情報",
      "9月5日（土）山形戦 チケット完売のお知らせ",
    ]);
    expect(await store.getCursor("news:MATCH")).toBe("20260902_02");
  });

  it("sends a User-Agent to the news site", async () => {
    await store.setCursor("news:MATCH", "20260902_02");
    const requests = serve();

    await runNews(env, store);

    const index = requests.find((r) => r.url === INDEX_URL);
    expect(index?.headers.get("User-Agent")).toMatch(/^vfk-discord/);
  });

  it("builds the embed with author, link and thumbnail", async () => {
    await store.setCursor("news:MATCH", "20260902_01");
    const requests = serve();

    await runNews(env, store);

    const [request] = requests.filter((r) => r.url.startsWith(env.DISCORD_WEBHOOK_URL_MATCH));
    expect(await request?.json()).toEqual({
      embeds: [
        {
          author: {
            name: "ヴァンフォーレ甲府公式",
            url: "https://www.ventforet.jp",
            icon_url:
              "https://cdn.www.ventforet.jp/system/images/club/95/original/27.png?1330092232",
          },
          title: "9月5日（土）山形戦 チケット完売のお知らせ",
          url: "https://www.ventforet.jp/news/match/20260902_02",
          thumbnail: { url: "https://cdn.www.ventforet.jp/system/news_images/20260902_02.jpg" },
        },
      ],
    });
  });

  it("sends nothing when the cursor is the latest", async () => {
    await store.setCursor("news:MATCH", "20260902_02");
    const requests = serve();

    await runNews(env, store);

    expect(requests.filter((r) => r.url.includes("discord.com"))).toEqual([]);
  });
});
