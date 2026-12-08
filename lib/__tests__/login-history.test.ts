import { describe, expect, it } from "vitest";
import { isUnusual } from "@/lib/login-history";

describe("isUnusual", () => {
  it("first sign-in of an account is not unusual", () => {
    expect(isUnusual([], "1.2.3.4")).toBe(false);
  });
  it("a known address is not unusual", () => {
    expect(isUnusual(["1.2.3.4", "5.6.7.8"], "5.6.7.8")).toBe(false);
  });
  it("a new address on an account with a history is unusual", () => {
    expect(isUnusual(["1.2.3.4"], "9.9.9.9")).toBe(true);
  });
  it("an unknown address is never flagged", () => {
    expect(isUnusual(["1.2.3.4"], null)).toBe(false);
    expect(isUnusual([null], "9.9.9.9")).toBe(false);
  });
});
