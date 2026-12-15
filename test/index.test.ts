import { createScheduledController, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { JOBS } from "../src/index";
import { resetDb } from "./helpers";

const CRON = "5 5 * * *";

function trigger(cron: string, scheduledTime = 1_800_000_000_000): Promise<void> {
  return worker.scheduled(createScheduledController({ cron, scheduledTime }), env);
}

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
