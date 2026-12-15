import { createScheduledController, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { JOBS } from "../src/index";
import { resetDb, stubFetch } from "./helpers";

const CRON = "5 5 * * *";

function trigger(cron: string, scheduledTime = 1_800_000_000_000): Promise<void> {
  return worker.scheduled(createScheduledController({ cron, scheduledTime }), env);
}

describe("JOBS", () => {
  it("has a job for each cron in wrangler.jsonc", () => {
    expect(Object.keys(JOBS).sort()).toEqual(
      ["* * * * *", "*/30 0-14,22-23 * * *", "0 23 * * *"].sort(),
    );
  });

  it("targets the JST date for match-day threads", async () => {
    const requests = stubFetch(() => new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"));
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    await trigger("0 23 * * *", Date.UTC(2026, 9, 30, 23, 0));
    expect(requests.map((r) => r.url)).toEqual([env.MATCH_CALENDAR_ICS_URL]);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ date: "2026-10-31" }));
  });
});

describe("scheduled", () => {
  beforeEach(resetDb);
  afterEach(() => {
    delete JOBS[CRON];
  });

  it("runs the job registered for the cron with its scheduled time", async () => {
    const run = vi.fn(async () => {});
    JOBS[CRON] = { name: "test", run };
    await trigger(CRON, 123);
    expect(run).toHaveBeenCalledWith(env, 123);
  });

  it("ignores an unknown cron", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await trigger("0 0 1 1 *");
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ cron: "0 0 1 1 *" }));
  });

  it("skips while the previous run holds the lease", async () => {
    await env.DB.prepare("INSERT INTO leases VALUES ('test', 'other', ?)")
      .bind(Number.MAX_SAFE_INTEGER)
      .run();
    const run = vi.fn(async () => {});
    JOBS[CRON] = { name: "test", run };
    await trigger(CRON);
    expect(run).not.toHaveBeenCalled();
  });

  it("logs and rethrows job failures", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    JOBS[CRON] = { name: "test", run: async () => Promise.reject(new Error("boom")) };
    await expect(trigger(CRON)).rejects.toThrow("boom");
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ job: "test" }));
  });
});
