import { describe, expect, it } from "vitest";
import { createBoardWatch, oneAtATime } from "@/lib/mo/live-cards";

describe("createBoardWatch", () => {
  it("asks for the board the moment a tool of Mo is done, once", () => {
    const watch = createBoardWatch();
    expect(watch({ type: "tool_call", id: "t1", name: "mcp__mo__creatives" })).toBe(false);
    expect(watch({ type: "delta" })).toBe(false);
    expect(watch({ type: "tool_result", id: "t1" })).toBe(true);
    // The stream replayed after a reconnection.
    expect(watch({ type: "tool_result", id: "t1" })).toBe(false);
  });
  it("ignores the other servers, an unknown call and a tool that failed", () => {
    const watch = createBoardWatch();
    watch({ type: "tool_call", id: "a", name: "mcp__meta-ads-impulse__Get_Campaigns1" });
    watch({ type: "tool_call", id: "b", name: "mcp__mo__metrics" });
    expect(watch({ type: "tool_result", id: "a" })).toBe(false);
    expect(watch({ type: "tool_result", id: "zzz" })).toBe(false);
    expect(watch({ type: "tool_result", id: "b", is_error: true })).toBe(false);
  });
});

describe("oneAtATime", () => {
  it("never overlaps, and reads once more when asked during a read", async () => {
    const ends: Array<() => void> = [];
    let reads = 0;
    const run = oneAtATime(() => { reads++; return new Promise<void>((r) => ends.push(r)); });
    run(); run(); run();
    expect(reads).toBe(1);
    ends[0](); await new Promise((r) => setTimeout(r, 0));
    expect(reads).toBe(2);
    ends[1](); await new Promise((r) => setTimeout(r, 0));
    expect(reads).toBe(2);
  });
  it("goes on after a read that failed", async () => {
    let reads = 0;
    const run = oneAtATime(async () => { reads++; throw new Error("réseau"); });
    run(); await new Promise((r) => setTimeout(r, 0)); run();
    expect(reads).toBe(2);
  });
});
