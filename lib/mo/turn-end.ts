/**
 * The end of a turn read from the board: did Mo answer, must the board be read
 * again, is a failure announced. Shared by the board (mo-page) and the orb of
 * the other pages (mo-dock). Client-safe, tested without a browser.
 *
 * The question is stored before the job starts, so the answer of the running
 * turn is the assistant message that comes after the last question. Nothing is
 * remembered from the start of the turn: counting the answers stopped working
 * once a board is full (MO_MAX_MESSAGES: each turn adds two messages and drops
 * two), and what a tab remembers is stale as soon as another tab, the orb or a
 * detached frame touches the same board.
 */

import type { JobOutcome } from "@/lib/ai-job-client";
import { modelHistory, type MoMessage } from "@/lib/mo/model";

/** The answer to the last question of the board, or null while it has none (an older answer is never returned). */
export function answerToLastQuestion(messages: MoMessage[]): MoMessage | null {
  const last = modelHistory(messages).at(-1);
  return last?.role === "assistant" ? last : null;
}

export interface TurnEnd {
  answer: MoMessage | null;
  /** The job is done but its answer is not on the board yet (slow write): read again. */
  readAgain: boolean;
  /** What to announce when the reading stops here, null when there is nothing wrong. */
  failure: string | null;
}

/** `messages` = the board as just read, null when it could not be read. */
export function judgeTurnEnd(messages: MoMessage[] | null, outcome: JobOutcome): TurnEnd {
  const answer = messages ? answerToLastQuestion(messages) : null;
  return {
    answer,
    // A stopped or failed turn may have no answer: not waited for.
    readAgain: !messages || (!answer && outcome === "done"),
    failure: outcome === "failed" ? "La réponse a échoué." : answer || outcome === "stopped" ? null : "Mo n'a pas répondu.",
  };
}
