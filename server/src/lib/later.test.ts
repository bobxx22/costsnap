import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("next/server");
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("later", () => {
  it("outside a request, starts the work at once and lets a test wait for it", async () => {
    const { later, settleLater } = await import("./later");
    const done: string[] = [];
    later(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      done.push("slow");
    });
    later(() => done.push("quick"));
    expect(done).toEqual(["quick"]);
    await settleLater();
    expect(done).toEqual(["quick", "slow"]);
  });

  it("never throws, and logs only a short reason", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { later, settleLater } = await import("./later");
    // The same copy of the module as later's, after the reset between tests.
    const { HttpError } = await import("./http");
    later(() => {
      throw new HttpError(503, "project.supabase.example", "project.supabase.example: HTTP 503");
    }, "audit read");
    later(async () => {
      throw new Error("a message that may hold data");
    }, "file proof");
    await settleLater();
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      "Later: audit read failed (project.supabase.example: HTTP 503)",
      "Later: file proof failed (Error)",
    ]);
  });

  it("inside a request, hands the work to after() so it runs once the answer is sent", async () => {
    const scheduled: Array<() => unknown> = [];
    vi.doMock("next/server", () => ({ after: (task: () => unknown) => void scheduled.push(task) }));
    const { later } = await import("./later");
    const task = vi.fn();
    later(task);
    expect(task).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    await scheduled[0]!();
    expect(task).toHaveBeenCalledTimes(1);
  });
});
