import { describe, expect, it } from "vitest";
import { createThread, HttpError, postMessage, sendWebhookEmbeds } from "../src/discord";
import { json, stubFetch } from "./helpers";

const WEBHOOK_URL = "https://discord.com/api/webhooks/1/abc";

describe("sendWebhookEmbeds", () => {
  it("posts embeds as JSON and waits for the message", async () => {
    const requests = stubFetch(() => json({ id: "1" }));
    await sendWebhookEmbeds(WEBHOOK_URL, [{ title: "t" }]);

    const [request] = requests;
    expect(request?.url).toBe(`${WEBHOOK_URL}?wait=true`);
    expect(await request?.json()).toEqual({ embeds: [{ title: "t" }] });
  });

  it("sends attachments as multipart", async () => {
    const requests = stubFetch(() => json({ id: "1" }));
    const data = new TextEncoder().encode("mp4");
    await sendWebhookEmbeds(
      WEBHOOK_URL,
      [],
      [{ filename: "1.mp4", data, contentType: "video/mp4" }],
    );

    const form = await requests[0]?.formData();
    expect(JSON.parse(String(form?.get("payload_json")))).toEqual({
      embeds: [],
      attachments: [{ id: 0, filename: "1.mp4" }],
    });
    const file = form?.get("files[0]");
    expect(file).toBeInstanceOf(File);
    expect(await (file as File).text()).toBe("mp4");
    expect((file as File).name).toBe("1.mp4");
  });

  it("throws HttpError without leaking the token", async () => {
    stubFetch(() => new Response("too large", { status: 413 }));
    const error = await sendWebhookEmbeds(WEBHOOK_URL, []).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(413);
    expect((error as HttpError).message).not.toContain("abc");
  });
});

describe("bot API", () => {
  it("creates a public thread and returns its id", async () => {
    const requests = stubFetch(() => json({ id: "999" }));
    expect(await createThread("token", "123", "あ".repeat(120))).toBe("999");

    const [request] = requests;
    expect(request?.url).toBe("https://discord.com/api/v10/channels/123/threads");
    expect(request?.headers.get("Authorization")).toBe("Bot token");
    expect(await request?.json()).toEqual({
      name: "あ".repeat(100),
      type: 11,
      auto_archive_duration: 4320,
    });
  });

  it("posts a message to a channel", async () => {
    const requests = stubFetch(() => json({ id: "1" }));
    await postMessage("token", "999", "hello");
    expect(requests[0]?.url).toBe("https://discord.com/api/v10/channels/999/messages");
    expect(await requests[0]?.json()).toEqual({ content: "hello" });
  });
});
