import { ensureOk } from "./discord";
import { decodeEntities } from "./html";
import { log } from "./log";

const API_BASE = "https://api.x.com/2";
const MAX_RESULTS = "100";
// 引用ポストは本人の投稿として返るので除外されない
const EXCLUDE = "replies,retweets";
const POST_FIELDS = {
  "tweet.fields": "entities,attachments",
  expansions: "attachments.media_keys",
  "media.fields": "type,url,preview_image_url,variants",
};

interface Variant {
  url: string;
  contentType: string;
  /** HLS（application/x-mpegURL）には無い */
  bitRate: number | null;
}

export interface Media {
  /** photo / video / animated_gif */
  type: string;
  /** photo のみ */
  url: string | null;
  /** video / animated_gif のみ */
  previewImageUrl: string | null;
  /** video / animated_gif のみ */
  variants: Variant[];
}

export interface Post {
  id: string;
  text: string;
  media: Media[];
}

export function postUrl(username: string, postId: string): string {
  return `https://x.com/${username}/status/${postId}`;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`unexpected response: ${JSON.stringify(value)}`);
  }
  return value as Json;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`unexpected response: ${JSON.stringify(value)}`);
  return value;
}

const optionalString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const optionalInt = (value: unknown): number | null =>
  Number.isInteger(value) ? (value as number) : null;

function parseVariants(raw: unknown): Variant[] {
  return asArray(raw ?? []).map((item) => {
    const variant = asObject(item);
    return {
      url: String(variant.url ?? ""),
      contentType: String(variant.content_type ?? ""),
      bitRate: optionalInt(variant.bit_rate),
    };
  });
}

/** t.co を展開し、添付メディアを指す t.co は消す（画像は embed に出すため）。 */
function displayText(post: Json): string {
  let text = String(post.text ?? "");
  const entities = asObject(post.entities ?? {});
  for (const raw of asArray(entities.urls ?? [])) {
    const url = asObject(raw);
    const short = String(url.url ?? "");
    if (!short) continue;
    if (url.media_key || String(url.display_url ?? "").startsWith("pic.")) {
      text = text.replaceAll(short, "");
    } else {
      text = text.replaceAll(short, String(url.expanded_url ?? short));
    }
  }
  // X API の text は &amp; などが HTML エスケープされたまま返る
  return decodeEntities(text).trim();
}

/** User Posts timeline のレスポンスから、新しい順の投稿と next_token を取り出す。 */
export function parsePage(body: unknown): { posts: Post[]; nextToken: string | null } {
  const root = asObject(body);
  const includes = asObject(root.includes ?? {});
  const mediaByKey = new Map<string, Media>();
  for (const raw of asArray(includes.media ?? [])) {
    const media = asObject(raw);
    mediaByKey.set(String(media.media_key), {
      type: String(media.type ?? ""),
      url: optionalString(media.url),
      previewImageUrl: optionalString(media.preview_image_url),
      variants: parseVariants(media.variants),
    });
  }

  const posts = asArray(root.data ?? []).map((raw): Post => {
    const post = asObject(raw);
    const attachments = asObject(post.attachments ?? {});
    const keys = asArray(attachments.media_keys ?? []).map(String);
    return {
      id: String(post.id),
      text: displayText(post),
      media: keys.flatMap((key) => mediaByKey.get(key) ?? []),
    };
  });

  return { posts, nextToken: optionalString(asObject(root.meta ?? {}).next_token) };
}

async function getPage(
  bearerToken: string,
  userId: string,
  params: Record<string, string>,
): Promise<unknown> {
  const url = new URL(`${API_BASE}/users/${userId}/tweets`);
  for (const [key, value] of Object.entries({ exclude: EXCLUDE, ...params })) {
    url.searchParams.set(key, value);
  }
  const response = await ensureOk(
    await fetch(url, { headers: { Authorization: `Bearer ${bearerToken}` } }),
  );
  return response.json();
}

/** ユーザー名から user ID を引く。存在しなければ null。User read として1回 $0.01 かかる。 */
export async function fetchUserId(bearerToken: string, username: string): Promise<string | null> {
  const url = `${API_BASE}/users/by/username/${encodeURIComponent(username)}`;
  const response = await ensureOk(
    await fetch(url, { headers: { Authorization: `Bearer ${bearerToken}` } }),
  );
  // 存在しないユーザーは 200 で data の無い（errors だけの）レスポンスになる
  const root = asObject(await response.json());
  return optionalString(asObject(root.data ?? {}).id);
}

export async function fetchLatestPostId(
  bearerToken: string,
  userId: string,
): Promise<string | null> {
  // 課金は返った投稿数に比例するので、API が許す最小の 5 件だけ取る
  const { posts } = parsePage(await getPage(bearerToken, userId, { max_results: "5" }));
  return posts[0]?.id ?? null;
}

/** sinceId より新しい投稿を古い順に返す。 */
export async function fetchPostsSince(
  bearerToken: string,
  userId: string,
  sinceId: string,
): Promise<Post[]> {
  const posts: Post[] = [];
  let params: Record<string, string> = {
    since_id: sinceId,
    max_results: MAX_RESULTS,
    ...POST_FIELDS,
  };
  for (;;) {
    const page = parsePage(await getPage(bearerToken, userId, params));
    posts.push(...page.posts);
    if (page.nextToken === null) break;
    params = { ...params, pagination_token: page.nextToken };
  }
  return posts.reverse();
}

async function contentLength(url: string): Promise<number | null> {
  const response = await ensureOk(await fetch(url, { method: "HEAD" }));
  const length = response.headers.get("Content-Length");
  return length !== null && /^\d+$/.test(length) ? Number(length) : null;
}

/** HEAD の Content-Length が実際と違っても上限を超えて読み込まないよう、流しながら数える。 */
async function download(url: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const response = await ensureOk(await fetch(url));
  if (response.body === null) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

/** maxBytes 以下の mp4 のうち bit_rate が最大のものを取得する。収まるものが無ければ null。 */
export async function downloadVideo(
  media: Media,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const mp4s = media.variants
    .filter((v) => v.contentType === "video/mp4")
    .sort((a, b) => (b.bitRate ?? 0) - (a.bitRate ?? 0));
  for (const variant of mp4s) {
    try {
      const size = await contentLength(variant.url);
      if (size === null || size > maxBytes) continue;
      const data = await download(variant.url, maxBytes);
      if (data !== null) return data;
    } catch (error) {
      log.warn("failed to fetch video variant", { url: variant.url, error: String(error) });
    }
  }
  return null;
}
