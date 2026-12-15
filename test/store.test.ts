import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/store";
import { resetDb } from "./helpers";

describe("Store", () => {
  const store = new Store(env.DB);
  beforeEach(resetDb);

  it("returns null for an unknown cursor", async () => {
    expect(await store.getCursor("news:MATCH")).toBeNull();
  });

  it("overwrites a cursor", async () => {
    await store.setCursor("news:MATCH", "1");
    await store.setCursor("news:MATCH", "2");
    expect(await store.getCursor("news:MATCH")).toBe("2");
  });

  it("records match threads", async () => {
    expect(await store.matchThreadExists("2026-09-05_山形")).toBe(false);
    await store.markMatchThread("2026-09-05_山形", "999");
    expect(await store.matchThreadExists("2026-09-05_山形")).toBe(true);
  });
});
