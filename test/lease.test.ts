import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { LEASE_TTL_MS, withLease } from "../src/lease";
import { resetDb } from "./helpers";

const NOW = 1_800_000_000_000;

describe("withLease", () => {
  beforeEach(resetDb);

  it("runs and releases the lease", async () => {
    let calls = 0;
    expect(await withLease(env.DB, "x", async () => void calls++, NOW)).toBe(true);
    expect(await withLease(env.DB, "x", async () => void calls++, NOW)).toBe(true);
    expect(calls).toBe(2);
  });

  it("skips while another run holds the lease", async () => {
    let inner: boolean | undefined;
    await withLease(
      env.DB,
      "x",
      async () => {
        inner = await withLease(env.DB, "x", async () => {}, NOW + LEASE_TTL_MS - 1);
      },
      NOW,
    );
    expect(inner).toBe(false);
  });

  it("takes over an expired lease", async () => {
    await env.DB.prepare("INSERT INTO leases VALUES ('x', 'crashed', ?)").bind(NOW).run();
    expect(await withLease(env.DB, "x", async () => {}, NOW)).toBe(true);
  });

  it("keeps a lease taken over by another run", async () => {
    await withLease(
      env.DB,
      "x",
      async () => {
        await env.DB.prepare("UPDATE leases SET holder = 'other'").run();
      },
      NOW,
    );
    const row = await env.DB.prepare("SELECT holder FROM leases WHERE name = 'x'").first();
    expect(row).toEqual({ holder: "other" });
  });

  it("releases the lease when the job fails", async () => {
    await expect(
      withLease(env.DB, "x", async () => Promise.reject(new Error("boom")), NOW),
    ).rejects.toThrow("boom");
    expect(await withLease(env.DB, "x", async () => {}, NOW)).toBe(true);
  });

  it("separates leases by name", async () => {
    let other: boolean | undefined;
    await withLease(
      env.DB,
      "x",
      async () => {
        other = await withLease(env.DB, "news", async () => {}, NOW);
      },
      NOW,
    );
    expect(other).toBe(true);
  });
});
