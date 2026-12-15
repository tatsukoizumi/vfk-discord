import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOGO_URL } from "../src/news";
import { Store } from "../src/store";
import type { Media, Post } from "../src/x";
import { buildEmbeds, RUN_BUDGET_MS, runXPosts } from "../src/x-posts";
import { json, resetDb, stubFetch } from "./helpers";

const POST_URL = "https://x.com/vfk_official/status/101";
const PREVIEW = "https://pbs.twimg.com/v.jpg";
const MP4 = "https://video.twimg.com/v.mp4";
const LINK = (id: string) => `▶ [動画・GIF を X で見る](https://x.com/vfk_official/status/${id})`;

const photo = (name: string): Media => ({
  type: "photo",
  url: `https://pbs.twimg.com/media/${name}.jpg`,
  previewImageUrl: null,
  variants: [],
});

const video = (type = "video"): Media => ({
  type,
  url: null,
  previewImageUrl: PREVIEW,
  variants: [{ url: MP4, contentType: "video/mp4", bitRate: 1000 }],
});

const post = (id = "101", text = "本文", media: Media[] = []): Post => ({ id, text, media });

describe("buildEmbeds", () => {
  it("builds a text-only embed", () => {
    expect(buildEmbeds(post())).toEqual([
      {
        author: { name: "ヴァンフォーレ甲府 (@vfk_official)", url: POST_URL, icon_url: LOGO_URL },
        url: POST_URL,
        description: "本文",
      },
    ]);
  });

  it("turns photos into a gallery of up to four", () => {
    const embeds = buildEmbeds(
      post(
        "101",
        "本文",
        [0, 1, 2, 3, 4].map((i) => photo(`p${i}`)),
      ),
    );
    expect(embeds).toHaveLength(4);
    expect(new Set(embeds.map((e) => e.url))).toEqual(new Set([POST_URL]));
    expect(embeds.map((e) => e.image)).toEqual(
      [0, 1, 2, 3].map((i) => ({ url: `https://pbs.twimg.com/media/p${i}.jpg` })),
    );
    expect(embeds[0]?.description).toBe("本文");
    expect(embeds.slice(1).every((e) => !("description" in e))).toBe(true);
  });

  it.each(["video", "animated_gif"])(
    "shows an unattached %s as a large preview with a link",
    (type) => {
      const [embed] = buildEmbeds(post("101", "本文", [video(type)]));
      expect(embed?.image).toEqual({ url: PREVIEW });
      expect(embed).not.toHaveProperty("thumbnail");
      expect(embed?.description).toBe(`本文\n\n${LINK("101")}`);
    },
  );

  it("leaves out the preview and link of an attached video", () => {
    const [embed] = buildEmbeds(post("101", "本文", [video()]), true);
    expect(embed).not.toHaveProperty("image");
    expect(embed?.description).toBe("本文");
  });

  it("adds the preview to the photo gallery", () => {
    const embeds = buildEmbeds(post("101", "本文", [photo("p0"), video()]));
    expect(embeds.map((e) => e.image)).toEqual([
      { url: "https://pbs.twimg.com/media/p0.jpg" },
      { url: PREVIEW },
    ]);
  });

  it("omits the description of a media-only post", () => {
    const [embed] = buildEmbeds(post("101", "", [photo("p0")]));
    expect(embed).not.toHaveProperty("description");
  });

  it("truncates long text by characters", () => {
    const [embed] = buildEmbeds(post("101", "𠮷".repeat(5000)));
    expect(embed?.description).toBe("𠮷".repeat(4096));
  });
});

/** X API の User Posts timeline の形にする（新しい順）。 */
function timeline(posts: Post[]): unknown {
  const media = posts.flatMap((p) =>
    p.media.map((m, i) => ({
      media_key: `${p.id}_${i}`,
      type: m.type,
      url: m.url ?? undefined,
      preview_image_url: m.previewImageUrl ?? undefined,
      variants: m.variants.map((v) => ({
        url: v.url,
        content_type: v.contentType,
        bit_rate: v.bitRate,
      })),
    })),
  );
  return {
    data: posts.toReversed().map((p) => ({
      id: p.id,
      text: p.text,
      attachments: { media_keys: p.media.map((_, i) => `${p.id}_${i}`) },
    })),
    includes: { media },
    meta: {},
  };
}

interface Sent {
  embeds: Record<string, unknown>[];
  files: string[];
}

function serve(options: {
  posts?: Post[];
  latest?: Post[];
  failOn?: string;
  attachmentStatus?: number;
  videoLength?: string;
}): Sent[] {
  const sent: Sent[] = [];
  stubFetch(async (request) => {
    const url = new URL(request.url);
    if (url.host === "api.x.com") {
      return json(
        timeline(url.searchParams.has("since_id") ? (options.posts ?? []) : (options.latest ?? [])),
      );
    }
    if (request.url === MP4) {
      return request.method === "HEAD"
        ? new Response(null, { headers: { "Content-Length": options.videoLength ?? "3" } })
        : new Response("mp4");
    }
    if (request.headers.get("Content-Type")?.startsWith("multipart/form-data")) {
      if (options.attachmentStatus !== undefined)
        return new Response(null, { status: options.attachmentStatus });
      const form = await request.formData();
      const payload = JSON.parse(String(form.get("payload_json"))) as Sent;
      const file = form.get("files[0]") as File;
      sent.push({ embeds: payload.embeds, files: [`${file.name}:${await file.text()}`] });
      return json({ id: "m" });
    }
    const { embeds } = (await request.json()) as { embeds: Record<string, unknown>[] };
    if (options.failOn !== undefined && String(embeds[0]?.url).endsWith(options.failOn)) {
      return new Response(null, { status: 500 });
    }
    sent.push({ embeds, files: [] });
    return json({ id: "m" });
  });
  return sent;
}

const sentIds = (sent: Sent[]) =>
  sent.map((s) =>
    String(s.embeds[0]?.url ?? "")
      .split("/")
      .at(-1),
  );

describe("runXPosts", () => {
  const store = new Store(env.DB);
  const cursor = `x:${env.X_USER_ID}`;
  beforeEach(async () => {
    await resetDb();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("records the latest post on the first run without sending", async () => {
    const sent = serve({ latest: [post("100")] });
    await runXPosts(env, store);
    expect(await store.getCursor(cursor)).toBe("100");
    expect(sent).toEqual([]);
  });

  it("keeps the cursor empty when the first run finds no posts", async () => {
    serve({ latest: [] });
    await runXPosts(env, store);
    expect(await store.getCursor(cursor)).toBeNull();
  });

  it("sends new posts oldest first", async () => {
    await store.setCursor(cursor, "100");
    const sent = serve({ posts: [post("101"), post("102")] });
    await runXPosts(env, store);
    expect(sentIds(sent)).toEqual(["101", "102"]);
    expect(await store.getCursor(cursor)).toBe("102");
  });

  it("keeps the last sent id when a send fails", async () => {
    await store.setCursor(cursor, "100");
    const sent = serve({ posts: [post("101"), post("102"), post("103")], failOn: "102" });
    await expect(runXPosts(env, store)).rejects.toThrow("HTTP 500");
    expect(sentIds(sent)).toEqual(["101"]);
    expect(await store.getCursor(cursor)).toBe("101");
  });

  it("sends the video as a separate message after the post", async () => {
    await store.setCursor(cursor, "100");
    const sent = serve({ posts: [post("101", "本文", [video()])] });
    await runXPosts(env, store);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.embeds[0]?.url).toBe(POST_URL);
    expect(sent[0]?.embeds[0]).not.toHaveProperty("image");
    expect(sent[0]?.files).toEqual([]);
    expect(sent[1]).toEqual({ embeds: [], files: ["101.mp4:mp4"] });
  });

  it("falls back to the preview when no variant fits", async () => {
    await store.setCursor(cursor, "100");
    const sent = serve({
      posts: [post("101", "本文", [video()])],
      videoLength: String(21 * 1024 * 1024),
    });
    await runXPosts(env, store);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.embeds[0]?.image).toEqual({ url: PREVIEW });
  });

  it.each([413, 500])("replaces a video rejected with %i by a link", async (status) => {
    await store.setCursor(cursor, "100");
    const sent = serve({ posts: [post("101", "本文", [video()])], attachmentStatus: status });
    await runXPosts(env, store);
    expect(sent.at(-1)).toEqual({ embeds: [{ description: LINK("101") }], files: [] });
    expect(await store.getCursor(cursor)).toBe("101");
  });

  it("leaves the remaining posts for the next run once the budget is spent", async () => {
    await store.setCursor(cursor, "100");
    const sent = serve({ posts: [post("101"), post("102")] });
    const times = [0, 0, RUN_BUDGET_MS + 1];
    await runXPosts(env, store, () => times.shift() ?? Number.POSITIVE_INFINITY);
    expect(sentIds(sent)).toEqual(["101"]);
    expect(await store.getCursor(cursor)).toBe("101");
  });
});
