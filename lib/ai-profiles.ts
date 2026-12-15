/**
 * Named model / effort profiles for the relay (server/relay.mjs).
 *
 * One place decides which model each AI surface runs on, so token spend is a
 * product decision rather than a per-route accident:
 *
 * - STAFF_CHAT: the internal chats that drive MCP tools (console /ai,
 *   dashboard copilot, report chat). Opus 5 at LOW effort: the strongest model
 *   for tool orchestration, with the smallest thinking budget — most of the
 *   value there is in reading tool results, not in long deliberation.
 * - HQ_CONTEXT: the deterministic "what do we know about this client" lookup
 *   in HQ before a report. A few file reads and a compact brief: Sonnet, low
 *   effort, short turn cap.
 * - ROUTINE_COMPOSE: the conversation that writes a routine with a
 *   consultant (lib/routines). It reads real accounts and Sheets, then has to
 *   produce a plan that validates: Opus at MEDIUM effort, 20 turns.
 * - CLIENT_ALERT_COMPOSE: the conversation that turns a consultant's request
 *   into an alert (lib/client-alerts). No tool: the figures are given with the
 *   message and the result is checked by code. Sonnet at MEDIUM effort.
 * - One-shot writers (report body, creative analysis, action plans) keep the
 *   relay default (no profile): everything they need is inline in the prompt.
 *
 * Overridable without a deploy through env vars on Vercel.
 */

import type { RelayEffort, RelayModel } from "@/lib/relay-chat";

export interface AiProfile {
  model: RelayModel;
  effort: RelayEffort;
  maxTurns?: number;
}

const MODELS: ReadonlySet<string> = new Set<RelayModel>(["sonnet", "opus", "fable"]);
const EFFORTS: ReadonlySet<string> = new Set<RelayEffort>(["low", "medium", "high"]);

function fromEnv(modelVar: string, effortVar: string, fallback: AiProfile): AiProfile {
  const model = process.env[modelVar];
  const effort = process.env[effortVar];
  return {
    ...fallback,
    model: model && MODELS.has(model) ? (model as RelayModel) : fallback.model,
    effort: effort && EFFORTS.has(effort) ? (effort as RelayEffort) : fallback.effort,
  };
}

/** Staff chats with MCP tools: console /ai, copilote dashboard, chat rapport. */
export const STAFF_CHAT_PROFILE: AiProfile = fromEnv("AI_STAFF_MODEL", "AI_STAFF_EFFORT", { model: "opus", effort: "low" });
/** Mo (voice, cards): speed first — Sonnet low, few turns. */
export const MO_PROFILE: AiProfile = fromEnv("AI_MO_MODEL", "AI_MO_EFFORT", { model: "sonnet", effort: "low", maxTurns: 12 });

/** The texts of a monthly (lib/mo/monthly-writer.ts): one call, everything inline, the person is waiting in front of it. */
export const MONTHLY_WRITE_PROFILE: AiProfile = fromEnv("AI_MONTHLY_MODEL", "AI_MONTHLY_EFFORT", { model: "opus", effort: "low", maxTurns: 1 });

/** HQ client-context lookup before a report (lib/hq-client-context.ts). */
export const HQ_CONTEXT_PROFILE: AiProfile = fromEnv("AI_HQ_MODEL", "AI_HQ_EFFORT", { model: "sonnet", effort: "low", maxTurns: 15 });

/** Routine composer: conversation that ends on a validated plan of steps (app/api/routines/[id]/assistant). */
export const ROUTINE_COMPOSE_PROFILE: AiProfile = fromEnv("AI_ROUTINE_MODEL", "AI_ROUTINE_EFFORT", { model: "opus", effort: "medium", maxTurns: 20 });

/** Alert composer: no tool, the series are in the message (app/api/client-alerts/[id]/assistant). */
export const CLIENT_ALERT_COMPOSE_PROFILE: AiProfile = fromEnv("AI_ALERT_MODEL", "AI_ALERT_EFFORT", { model: "sonnet", effort: "medium", maxTurns: 2 });

/** Pilotage assistant: no tool, the client's accounts and figures are in the message; its proposals go through the preview (app/api/pilot/assistant). */
/** Personas of a client (lib/hq-persona.ts): one long answer, no tools. */
export const PERSONA_PROFILE: AiProfile = fromEnv("AI_PERSONA_MODEL", "AI_PERSONA_EFFORT", { model: "opus", effort: "medium", maxTurns: 1 });

export const PILOT_ASSISTANT_PROFILE: AiProfile = fromEnv("AI_PILOT_MODEL", "AI_PILOT_EFFORT", { model: "opus", effort: "low", maxTurns: 2 });
