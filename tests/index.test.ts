import { describe, test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { CostTracker } from "../src/tracker";
import { BudgetManager } from "../src/budget";
import { CeilingEnforcer } from "../src/enforcer";
import { calculateCost, MODEL_PRICING } from "../src/providers";

const dir = mkdtempSync(join(tmpdir(), "cost-optimizer-test-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
});

describe("providers", () => {
  test("calculateCost prices known models per million tokens", () => {
    const pricing = MODEL_PRICING["gpt-4o"];
    const cost = calculateCost("gpt-4o", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(pricing.promptTokens + pricing.completionTokens, 6);
  });

  test("unknown models fall back to a conservative estimate", () => {
    const cost = calculateCost("totally-unknown-model", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo((1_000_000 * 0.5 + 1_000_000 * 1.5) / 1_000_000, 6);
  });
});

describe("CostTracker", () => {
  test("records usage and summarizes daily / monthly / session spend", () => {
    const tracker = new CostTracker(dir);
    tracker.recordUsage("agent-1", "sess-1", "gpt-4o", 1000, 1000);
    tracker.recordUsage("agent-1", "sess-2", "gpt-4o-mini", 1000, 1000);

    const session = tracker.getSummary("agent-1", "sess-1");
    expect(session.sessionTotal).toBeCloseTo(0.02, 6);

    const all = tracker.getSummary("agent-1");
    expect(all.dailyTotal).toBeCloseTo(0.02 + 0.00075, 6);
    expect(all.monthlyTotal).toBeCloseTo(0.02 + 0.00075, 6);
    expect(tracker.getRecords().length).toBeGreaterThanOrEqual(2);
  });
});

describe("BudgetManager", () => {
  test("stores and retrieves agent budgets", () => {
    const budgets = new BudgetManager(dir);
    budgets.setBudget({
      agentId: "agent-1",
      dailyLimit: 100,
      sessionLimit: 10,
      monthlyLimit: 1000,
      currency: "USD",
    });
    const budget = budgets.getBudget("agent-1");
    expect(budget.sessionLimit).toBe(10);
    expect(budget.currency).toBe("USD");
  });
});

describe("CeilingEnforcer", () => {
  test("allows spend under budget and blocks once the session ceiling is hit", () => {
    const tracker = new CostTracker(dir);
    const budgets = new BudgetManager(dir);
    budgets.setBudget({
      agentId: "agent-2",
      dailyLimit: 100,
      sessionLimit: 0.01,
      monthlyLimit: 1000,
      currency: "USD",
    });
    const enforcer = new CeilingEnforcer(tracker, budgets);

    expect(enforcer.check("agent-2", "sess-A").allowed).toBe(true);

    tracker.recordUsage("agent-2", "sess-A", "gpt-4o", 1000, 1000);

    const verdict = enforcer.check("agent-2", "sess-A");
    expect(verdict.allowed).toBe(false);
    expect(verdict.remainingBudget).toBe(0);
    expect(verdict.reason).toContain("Session budget");
  });
});
