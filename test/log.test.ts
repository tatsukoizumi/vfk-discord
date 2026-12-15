import { describe, expect, it, vi } from "vitest";
import { log } from "../src/log";

describe("log", () => {
  it("writes structured entries with a level", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    log.warn("could not parse event", { summary: "x" });
    expect(spy).toHaveBeenCalledWith({
      level: "warn",
      message: "could not parse event",
      summary: "x",
    });
  });

  it("includes the stack trace of errors", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    log.error("job failed", new Error("boom"), { job: "x" });
    const [entry] = spy.mock.calls[0] ?? [];
    expect(entry).toMatchObject({ level: "error", message: "job failed", job: "x" });
    expect(entry.error).toContain("Error: boom");
  });
});
