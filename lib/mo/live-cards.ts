/**
 * When to read the board again while a turn of Mo runs. The tools of the
 * « mo » server lay their cards themselves, and the relay already announces
 * the end of each tool (`tool_result` in the job's stream): the board is read
 * at that very moment instead of at the next tick of a 2 s poll. The poll
 * stays, slower, for what the stream does not announce (a card laid in the
 * background, an event lost in a reconnection).
 *
 * Pure: the page gives the events and the read function (components/mo/mo-page.tsx).
 */

import type { JobEvent } from "@/lib/ai-job-client";

/** The fallback poll: the stream is what normally brings the cards. */
export const LIVE_POLL_MS = 6000;

const MO_TOOL_PREFIX = "mcp__mo__";

/** Feeds on the events of one turn; true when one says the board may have changed. */
export function createBoardWatch(): (event: Pick<JobEvent, "type" | "id" | "name" | "is_error">) => boolean {
  const moCalls = new Set<string>();
  return (event) => {
    if (event.type === "tool_call") {
      if (event.id && event.name?.startsWith(MO_TOOL_PREFIX)) moCalls.add(event.id);
      return false;
    }
    if (event.type !== "tool_result" || !event.id) return false;
    // Once per call: a stream read again after a reconnection does not read the board twice.
    return moCalls.delete(event.id) && event.is_error !== true;
  };
}

/**
 * One read at a time: a request that comes while a read is under way asks for
 * exactly one more after it (the card may have landed after the first read
 * left), never a pile of them.
 */
export function oneAtATime(read: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  const run = () => {
    if (running) { again = true; return; }
    running = true;
    void read().catch(() => undefined).finally(() => {
      running = false;
      if (again) { again = false; run(); }
    });
  };
  return run;
}
