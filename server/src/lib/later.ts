/**
 * Work that must not hold up the answer, such as the activity log and filing a written proof: it runs after the
 * response through Next's after(). Outside a request (tests, scripts) after() throws, and the work starts at once
 * instead. A failure is caught and logged with a short reason (host and status, or the error's name): never data.
 */

import { after } from "next/server";
import { HttpError } from "./http";

/** Work started outside a request that has not finished yet. */
const pending = new Set<Promise<void>>();

export function later(task: () => unknown, label = "task"): void {
  const run = async () => {
    try {
      await task();
    } catch (err) {
      console.warn(`Later: ${label} failed (${reasonOf(err)})`);
    }
  };
  try {
    after(run);
  } catch {
    const started = run();
    pending.add(started);
    void started.finally(() => pending.delete(started));
  }
}

/** Waits until the work started outside a request has finished (for tests). */
export async function settleLater(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}

function reasonOf(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  return err instanceof Error ? err.name : "error";
}
