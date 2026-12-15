import { type Attachment, type Embed, sendWebhookEmbeds } from "./discord";
import { log } from "./log";
import { LOGO_URL } from "./news";
import type { Store } from "./store";
import {
  downloadVideo,
  fetchLatestPostId,
  fetchPostsSince,
  type Media,
  type Post,
  postUrl,
} from "./x";

const USERNAME = "vfk_official";
const AUTHOR_NAME = `ヴァンフォーレ甲府 (@${USERNAME})`;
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
export function buildEmbeds(post: Post, videoAttached = false): Embed[] {
  const url = postUrl(USERNAME, post.id);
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

  const embed: Embed = {
    author: { name: AUTHOR_NAME, url, icon_url: LOGO_URL },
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

async function sendVideo(webhookUrl: string, post: Post, attachment: Attachment): Promise<void> {
  try {
    await sendWebhookEmbeds(webhookUrl, [], [attachment]);
  } catch (error) {
    log.warn("failed to send video", { post: post.id, error: String(error) });
    await sendWebhookEmbeds(webhookUrl, [{ description: videoLink(postUrl(USERNAME, post.id)) }]);
  }
}

export async function runXPosts(
  env: Env,
  store: Store,
  clock: () => number = Date.now,
): Promise<void> {
  const startedAt = clock();
  const cursor = `x:${env.X_USER_ID}`;
  const savedId = await store.getCursor(cursor);

  if (!savedId) {
    // 初回は基準点だけ記録する。送ると過去の投稿がまとめて流れてしまう
    const latestId = await fetchLatestPostId(env.X_BEARER_TOKEN, env.X_USER_ID);
    if (latestId !== null) await store.setCursor(cursor, latestId);
    log.info("initialized latest post id", { latestId });
    return;
  }

  const posts = await fetchPostsSince(env.X_BEARER_TOKEN, env.X_USER_ID, savedId);
  if (posts.length === 0) {
    log.info("no new posts");
    return;
  }

  // 1 件ごとに保存し、送信に失敗したら次回はその投稿から再開する
  for (const post of posts) {
    if (clock() - startedAt > RUN_BUDGET_MS) {
      log.warn("run budget exceeded; remaining posts are left for the next run", { next: post.id });
      return;
    }
    log.info("sending post", { post: post.id });
    const attachment = await videoAttachment(post);
    // Discord は同じメッセージ内の添付ファイルを embed より上に表示するので、動画は別に送る
    await sendWebhookEmbeds(env.DISCORD_WEBHOOK_URL_X, buildEmbeds(post, attachment !== null));
    // 動画の送信より先に保存する。後だと、動画で失敗したときに次回も投稿が重ねて送られる
    await store.setCursor(cursor, post.id);
    if (attachment !== null) await sendVideo(env.DISCORD_WEBHOOK_URL_X, post, attachment);
  }
}
