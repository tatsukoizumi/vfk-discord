import { env } from "cloudflare:test";
import { vi } from "vitest";

type Handler = (request: Request) => Response | Promise<Response>;

/** globalThis.fetch を差し替え、受け取ったリクエストを記録する。 */
export function stubFetch(handler: Handler): Request[] {
  const requests: Request[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return handler(request);
  });
  return requests;
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export async function resetDb(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM cursors"),
    env.DB.prepare("DELETE FROM match_threads"),
    env.DB.prepare("DELETE FROM leases"),
  ]);
}
