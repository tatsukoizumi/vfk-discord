import { type Attachment, type Embed, sendWebhookEmbeds } from "./discord";
import { log } from "./log";
import type { Store } from "./store";
import {
  downloadVideo,
  fetchLatestPostId,
  fetchPostsSince,
  fetchUserId,
  type Media,
  type Post,
  postUrl,
} from "./x";

/** wrangler.jsonc の X_ACCOUNTS の1件。 */
export interface Account {
  username: string;
  /** 省くと初回にユーザー名から引き、D1 に保存する */
  userId?: string;
  /** embed の投稿者名。省くと `@username` だけを出す */
  name?: string;
  iconUrl?: string;
  /** 送り先 webhook URL を入れた secret の名前 */
  webhook: string;
}
// Discord は url が同じ embed の画像を 1 つのギャラリーにまとめる（最大 4 枚）
const GALLERY_MAX = 4;
const DESCRIPTION_MAX = 4096;
const VIDEO_TYPES = new Set(["video", "animated_gif"]);
// Discord の添付は 1 ファイル 20 MiB まで（サーバーのブーストで上がるが、既定に合わせる）
const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
// リースの TTL（10 分）を超えて重複実行にならないよう、この時間を過ぎたら次の投稿に入らない
export const RUN_BUDGET_MS = 8 * 60 * 1000;

function firstVideo(post: Post): Media | undefined {
  return post.media.find((m) => VIDEO_TYPES.has(m.type));
}

function videoLink(url: string): string {
  return `▶ [動画・GIF を X で見る](${url})`;
}

/** 添付しない動画・GIF は、プレビュー画像を写真と同じギャラリーに並べて X へのリンクを付ける。 */
export function buildEmbeds(account: Account, post: Post, videoAttached = false): Embed[] {
  const url = postUrl(account.username, post.id);
  const attached = videoAttached ? firstVideo(post) : undefined;
  const images = post.media.flatMap((m) => (m.type === "photo" && m.url ? [m.url] : []));
  let hasUnattachedVideo = false;
  for (const media of post.media) {
    if (!VIDEO_TYPES.has(media.type) || media === attached) continue;
    hasUnattachedVideo = true;
    if (media.previewImageUrl) images.push(media.previewImageUrl);
  }
  const shown = images.slice(0, GALLERY_MAX);

  let description = post.text;
  if (hasUnattachedVideo) description = `${description}\n\n${videoLink(url)}`.trim();

  const handle = `@${account.username}`;
  const embed: Embed = {
    author: {
      name: account.name === undefined ? handle : `${account.name} (${handle})`,
      url,
      ...(account.iconUrl === undefined ? {} : { icon_url: account.iconUrl }),
    },
    url,
  };
  // サロゲートペアの途中で切らないよう、UTF-16 単位ではなく文字単位で切る
  if (description) embed.description = Array.from(description).slice(0, DESCRIPTION_MAX).join("");
  const [first, ...rest] = shown;
  if (first !== undefined) embed.image = { url: first };
  return [embed, ...rest.map((image) => ({ url, image: { url: image } }))];
}

async function videoAttachment(post: Post): Promise<Attachment | null> {
  const video = firstVideo(post);
  if (video === undefined) return null;
  const data = await downloadVideo(video, ATTACHMENT_MAX_BYTES);
  if (data === null) {
    log.info("no video variant fits the attachment limit", { post: post.id });
    return null;
  }
  return { filename: `${post.id}.mp4`, data, contentType: "video/mp4" };
}

async function sendVideo(
  webhookUrl: string,
  username: string,
  post: Post,
  attachment: Attachment,
): Promise<void> {
  try {
    await sendWebhookEmbeds(webhookUrl, [], [attachment]);
  } catch (error) {
    log.warn("failed to send video", { post: post.id, error: String(error) });
    await sendWebhookEmbeds(webhookUrl, [{ description: videoLink(postUrl(username, post.id)) }]);
  }
}

function optionalField(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError(`X_ACCOUNTS: ${key} must be a string`);
  return value;
}

/** X_ACCOUNTS は手で書く設定なので、形が違えば最初の実行で気づけるように投げる。 */
export function parseAccounts(value: unknown): Account[] {
  if (!Array.isArray(value)) throw new TypeError("X_ACCOUNTS must be an array");
  return value.map((item: unknown) => {
    if (typeof item !== "object" || item === null) throw new TypeError("X_ACCOUNTS: bad entry");
    const raw = item as Record<string, unknown>;
    const username = optionalField(raw, "username");
    const webhook = optionalField(raw, "webhook");
    if (!username || !webhook) throw new TypeError("X_ACCOUNTS: username and webhook are required");
    const account: Account = { username, webhook };
    for (const key of ["userId", "name", "iconUrl"] as const) {
      const field = optionalField(raw, key);
      if (field !== undefined) account[key] = field;
    }
    return account;
  });
}

function webhookUrl(env: Env, name: string): string | null {
  // 送り先の secret はアカウントごとに名前を設定で決めるので、Env の型には現れない
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" && value !== "" ? value : null;
}

async function resolveUserId(env: Env, store: Store, account: Account): Promise<string | null> {
  if (account.userId !== undefined) return account.userId;
  const key = `x-user:${account.username}`;
  const saved = await store.getCursor(key);
  if (saved) return saved;
  const userId = await fetchUserId(env.X_BEARER_TOKEN, account.username);
  if (userId !== null) await store.setCursor(key, userId);
  return userId;
}

/** 戻り値は時間切れで打ち切ったか。 */
async function runAccount(
  env: Env,
  store: Store,
  account: Account,
  isOverBudget: () => boolean,
): Promise<boolean> {
  const webhook = webhookUrl(env, account.webhook);
  if (webhook === null) {
    log.warn("skipped account without webhook secret", {
      username: account.username,
      secret: account.webhook,
    });
    return false;
  }
  const userId = await resolveUserId(env, store, account);
  if (userId === null) {
    log.warn("x user not found", { username: account.username });
    return false;
  }

  const cursor = `x:${userId}`;
  const savedId = await store.getCursor(cursor);

  if (!savedId) {
    // 初回は基準点だけ記録する。送ると過去の投稿がまとめて流れてしまう
    const latestId = await fetchLatestPostId(env.X_BEARER_TOKEN, userId);
    if (latestId !== null) await store.setCursor(cursor, latestId);
    log.info("initialized latest post id", { username: account.username, latestId });
    return false;
  }

  const posts = await fetchPostsSince(env.X_BEARER_TOKEN, userId, savedId);
  if (posts.length === 0) {
    log.info("no new posts", { username: account.username });
    return false;
  }

  // 1 件ごとに保存し、送信に失敗したら次回はその投稿から再開する
  for (const post of posts) {
    if (isOverBudget()) {
      log.warn("run budget exceeded; remaining posts are left for the next run", { next: post.id });
      return true;
    }
    log.info("sending post", { username: account.username, post: post.id });
    const attachment = await videoAttachment(post);
    // Discord は同じメッセージ内の添付ファイルを embed より上に表示するので、動画は別に送る
    await sendWebhookEmbeds(webhook, buildEmbeds(account, post, attachment !== null));
    // 動画の送信より先に保存する。後だと、動画で失敗したときに次回も投稿が重ねて送られる
    await store.setCursor(cursor, post.id);
    if (attachment !== null) await sendVideo(webhook, account.username, post, attachment);
  }
  return false;
}

export async function runXPosts(
  env: Env,
  store: Store,
  clock: () => number = Date.now,
): Promise<void> {
  const startedAt = clock();
  const isOverBudget = () => clock() - startedAt > RUN_BUDGET_MS;
  let failure: unknown = null;
  for (const account of parseAccounts(env.X_ACCOUNTS)) {
    // 1つのアカウントの失敗（webhook の削除など）で他のアカウントの通知を止めない
    try {
      if (await runAccount(env, store, account, isOverBudget)) return;
    } catch (error) {
      log.error("x account failed", error, { username: account.username });
      failure ??= error;
    }
  }
  if (failure !== null) throw failure;
}
