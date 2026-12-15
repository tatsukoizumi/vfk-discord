const API_BASE = "https://discord.com/api/v10";
export const USER_AGENT = "vfk-discord (https://github.com/tatsukoizumi/vfk-discord, 1.0)";
// テキストチャンネル内の公開スレッド
const CHANNEL_TYPE_PUBLIC_THREAD = 11;
// 3 日間投稿がなければ自動アーカイブ
const AUTO_ARCHIVE_MINUTES = 4320;

export type Embed = Record<string, unknown>;

export interface Attachment {
  filename: string;
  data: Uint8Array<ArrayBuffer>;
  contentType: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    // webhook の URL にはトークンが含まれるので、ホスト名だけをメッセージに出す
    super(url ? `HTTP ${status} from ${new URL(url).host}` : `HTTP ${status}`);
    this.name = "HttpError";
  }
}

export async function ensureOk(response: Response): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(response.status, response.url);
  }
  return response;
}

function botHeaders(botToken: string): Record<string, string> {
  return {
    Authorization: `Bot ${botToken}`,
    "User-Agent": USER_AGENT,
    "Content-Type": "application/json",
  };
}

export async function sendWebhookEmbeds(
  webhookUrl: string,
  embeds: Embed[],
  attachments: readonly Attachment[] = [],
): Promise<void> {
  const url = new URL(webhookUrl);
  // wait を付けないとメッセージの作成前に応答が返り、続けて送ると順序が入れ替わりうる
  url.searchParams.set("wait", "true");

  let init: RequestInit;
  if (attachments.length === 0) {
    init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embeds }),
    };
  } else {
    const form = new FormData();
    form.append(
      "payload_json",
      JSON.stringify({
        embeds,
        attachments: attachments.map((a, id) => ({ id, filename: a.filename })),
      }),
    );
    attachments.forEach((a, i) => {
      form.append(`files[${i}]`, new Blob([a.data], { type: a.contentType }), a.filename);
    });
    init = { method: "POST", body: form };
  }
  const response = await ensureOk(await fetch(url, init));
  await response.body?.cancel();
}

/** テキストチャンネルに公開スレッドを作り、スレッド ID を返す。 */
export async function createThread(
  botToken: string,
  channelId: string,
  name: string,
): Promise<string> {
  const response = await ensureOk(
    await fetch(`${API_BASE}/channels/${channelId}/threads`, {
      method: "POST",
      headers: botHeaders(botToken),
      body: JSON.stringify({
        name: name.slice(0, 100),
        type: CHANNEL_TYPE_PUBLIC_THREAD,
        auto_archive_duration: AUTO_ARCHIVE_MINUTES,
      }),
    }),
  );
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("id" in body)) {
    throw new TypeError("thread id missing in response");
  }
  return String(body.id);
}

export async function postMessage(
  botToken: string,
  channelId: string,
  content: string,
): Promise<void> {
  const response = await ensureOk(
    await fetch(`${API_BASE}/channels/${channelId}/messages`, {
      method: "POST",
      headers: botHeaders(botToken),
      body: JSON.stringify({ content }),
    }),
  );
  await response.body?.cancel();
}
