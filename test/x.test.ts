import { describe, expect, it, vi } from "vitest";
import { downloadVideo, fetchLatestPostId, fetchPostsSince, type Media, parsePage } from "../src/x";
import emptyRaw from "./fixtures/x_posts_empty.json?raw";
import page1Raw from "./fixtures/x_posts_page1.json?raw";
import page2Raw from "./fixtures/x_posts_page2.json?raw";
import { json, stubFetch } from "./helpers";

const page1: unknown = JSON.parse(page1Raw);
const page2: unknown = JSON.parse(page2Raw);
const empty: unknown = JSON.parse(emptyRaw);
const LOW_MP4 = "https://video.twimg.com/amplify_video/2001/vid/avc1/640x360/low.mp4";
const HIGH_MP4 = "https://video.twimg.com/amplify_video/2001/vid/avc1/1280x720/high.mp4";
const NEXT_TOKEN = "7140dibdnow9c7btw4b0z0mf6bd2cyd8nv3ga3rqq1cqm";

function queries(requests: Request[]): URLSearchParams[] {
  return requests.map((r) => new URL(r.url).searchParams);
}

describe("parsePage", () => {
  it("parses posts, media and the next token", () => {
    expect(parsePage(page1)).toEqual({
      posts: [
        {
          id: "1993000000000000004",
          text:
            "【試合情報】11/29（日）ホームゲーム開催！チケット&イベント情報はこちら " +
            "https://www.ventforet.jp/news/match/20261124_01",
          media: [
            {
              type: "photo",
              url: "https://pbs.twimg.com/media/photo1.jpg",
              previewImageUrl: null,
              variants: [],
            },
            {
              type: "photo",
              url: "https://pbs.twimg.com/media/photo2.jpg",
              previewImageUrl: null,
              variants: [],
            },
          ],
        },
        {
          id: "1993000000000000003",
          text: "本日の練習の様子です",
          media: [
            {
              type: "video",
              url: null,
              previewImageUrl: "https://pbs.twimg.com/amplify_video_thumb/2001/img/preview.jpg",
              variants: [
                {
                  url: "https://video.twimg.com/amplify_video/2001/pl/playlist.m3u8",
                  contentType: "application/x-mpegURL",
                  bitRate: null,
                },
                { url: LOW_MP4, contentType: "video/mp4", bitRate: 632000 },
                { url: HIGH_MP4, contentType: "video/mp4", bitRate: 2176000 },
              ],
            },
          ],
        },
      ],
      nextToken: NEXT_TOKEN,
    });
  });

  it("parses a page without entities or media", () => {
    expect(parsePage(page2)).toEqual({
      posts: [{ id: "1993000000000000002", text: "チケット販売中です", media: [] }],
      nextToken: null,
    });
  });

  it("parses a page without data", () => {
    expect(parsePage(empty)).toEqual({ posts: [], nextToken: null });
  });

  it("rejects an unexpected body", () => {
    expect(() => parsePage([])).toThrow(TypeError);
  });
});

describe("fetchPostsSince", () => {
  it("follows pages and returns posts oldest first", async () => {
    const queue = [page1, page2];
    const requests = stubFetch(() => json(queue.shift()));

    const posts = await fetchPostsSince("token", "123", "1993000000000000001");

    expect(posts.map((p) => p.id)).toEqual([
      "1993000000000000002",
      "1993000000000000003",
      "1993000000000000004",
    ]);
    const params = queries(requests);
    expect(params.map((p) => p.get("pagination_token"))).toEqual([null, NEXT_TOKEN]);
    for (const p of params) {
      expect(p.get("since_id")).toBe("1993000000000000001");
      expect(p.get("exclude")).toBe("replies,retweets");
      expect(p.get("expansions")).toBe("attachments.media_keys");
    }
    expect(requests[0]?.headers.get("Authorization")).toBe("Bearer token");
  });
});

describe("fetchLatestPostId", () => {
  it("returns the newest post id without expanding media", async () => {
    const requests = stubFetch(() => json(page1));
    expect(await fetchLatestPostId("token", "123")).toBe("1993000000000000004");
    // 基準点の ID だけ要るので、メディアの展開は要求しない
    expect(queries(requests)[0]?.has("expansions")).toBe(false);
  });

  it("returns null without posts", async () => {
    stubFetch(() => json(empty));
    expect(await fetchLatestPostId("token", "123")).toBeNull();
  });
});

const VIDEO: Media = {
  type: "video",
  url: null,
  previewImageUrl: null,
  variants: [
    { url: "https://video.twimg.com/pl.m3u8", contentType: "application/x-mpegURL", bitRate: null },
    { url: LOW_MP4, contentType: "video/mp4", bitRate: 632000 },
    { url: HIGH_MP4, contentType: "video/mp4", bitRate: 2176000 },
  ],
};

/** URL ごとに Content-Length と本体を返し、GET した URL を記録する。 */
function serveVideos(options: {
  lengths: Record<string, string | null>;
  bodies?: Record<string, string>;
  failing?: string[];
}): string[] {
  const downloaded: string[] = [];
  stubFetch((request) => {
    if (options.failing?.includes(request.url)) throw new TypeError("network error");
    if (request.method === "HEAD") {
      const length = options.lengths[request.url];
      return new Response(null, { headers: length == null ? {} : { "Content-Length": length } });
    }
    downloaded.push(request.url);
    return new Response(options.bodies?.[request.url] ?? "");
  });
  return downloaded;
}

const text = (data: Uint8Array | null) => (data === null ? null : new TextDecoder().decode(data));

describe("downloadVideo", () => {
  it("picks the highest bit rate within the limit", async () => {
    const downloaded = serveVideos({
      lengths: { [HIGH_MP4]: "8", [LOW_MP4]: "4" },
      bodies: { [HIGH_MP4]: "high-mp4" },
    });
    expect(text(await downloadVideo(VIDEO, 10))).toBe("high-mp4");
    expect(downloaded).toEqual([HIGH_MP4]);
  });

  it("falls back to a smaller variant", async () => {
    const downloaded = serveVideos({
      lengths: { [HIGH_MP4]: "20", [LOW_MP4]: "4" },
      bodies: { [LOW_MP4]: "low!" },
    });
    expect(text(await downloadVideo(VIDEO, 10))).toBe("low!");
    expect(downloaded).toEqual([LOW_MP4]);
  });

  it("skips failed variants and unknown sizes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const downloaded = serveVideos({ lengths: { [LOW_MP4]: null }, failing: [HIGH_MP4] });
    expect(await downloadVideo(VIDEO, 10)).toBeNull();
    expect(downloaded).toEqual([]);
  });

  it("stops when the body exceeds the limit", async () => {
    // Content-Length が実際より小さく返っても、上限を超えた時点で打ち切る
    serveVideos({
      lengths: { [HIGH_MP4]: "4", [LOW_MP4]: "4" },
      bodies: { [HIGH_MP4]: "x".repeat(11), [LOW_MP4]: "y".repeat(11) },
    });
    expect(await downloadVideo(VIDEO, 10)).toBeNull();
  });

  it("returns null without mp4 variants", async () => {
    const gif: Media = { type: "animated_gif", url: null, previewImageUrl: null, variants: [] };
    expect(await downloadVideo(gif, 10)).toBeNull();
  });
});
