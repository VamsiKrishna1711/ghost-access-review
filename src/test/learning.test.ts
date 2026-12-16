import { describe, expect, it } from "vitest";

import { buildCases } from "@/lib/ghost/ledger";
import { extractPrecedents, similarity } from "@/lib/ghost/learning";

import { decide, seed, view } from "./ghost-fixtures";

describe("learning from reviewer decisions", () => {
  it("without any decision, memory equals the rule-only answer", () => {
    const { a, m } = view(seed(), "GA-1011");
    expect(a.baseline).toBe("escalate");
    expect(m.recommendation).toBe("escalate");
    expect(m.altered).toBe(false);
    expect(m.matches).toHaveLength(0);
  });

  it("a past decision on the same pattern changes the recommendation for a similar case", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", {
      until: "2027-01-14",
      id: "dec-a",
    });
    const { a, m } = view(events, "GA-1011");
    expect(a.baseline).toBe("escalate"); // rules are unchanged
    expect(m.recommendation).toBe("temporary_exception");
    expect(m.altered).toBe(true);
    expect(m.matches.map((x) => x.precedent.eventId)).toEqual(["dec-a"]); // cited
    expect(m.suggestedExceptionDays).toBe(30);
  });

  it("does not leak a preference onto an unrelated pattern", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", { until: "2027-01-14" });
    const { m } = view(events, "GA-1012"); // dormant admin on another system
    expect(m.matches).toHaveLength(0);
    expect(m.altered).toBe(false);
  });

  it("never lets a preference override a hard expiry", () => {
    // Reviewer gave an exception on an expired prod-db grant…
    const events = decide(seed(), "GA-1001", "temporary_exception", { until: "2027-01-14" });
    // …the twin case is also past its hard expiry: memory must not soften it.
    const { a, m } = view(events, "GA-1013");
    expect(a.hardExpiry).toBe(true);
    expect(m.matches.length).toBeGreaterThan(0);
    expect(m.recommendation).toBe("recommend_removal");
    expect(m.blockedByHardExpiry).toBe("temporary_exception");
    expect(m.altered).toBe(false);
  });

  it("needs more than a shared reason: a different resource and privilege is not a precedent", () => {
    const events = decide(seed(), "GA-1003", "escalate"); // project ended, owner on gcp
    const { m } = view(events, "GA-1014"); // project ended, read on vpn
    expect(m.matches).toHaveLength(0);
  });

  it("with split precedents the most recent equally-similar decision wins", () => {
    let events = decide(seed(), "GA-1002", "temporary_exception", {
      until: "2027-01-14",
      id: "d1",
      at: "2026-12-15T12:10:00.000Z",
    });
    events = decide(events, "GA-1011", "escalate", { id: "d2", at: "2026-12-15T12:20:00.000Z" });
    events = [
      ...events,
      {
        id: "g-2000",
        at: "2026-12-15T12:30:00.000Z",
        actor: "c.varga",
        type: "grant.created",
        payload: {
          grantId: "GA-2000",
          personId: "P-900",
          personName: "Test Person",
          team: "Finance",
          resource: "aws-billing-console",
          privilege: "write",
          reason: "Budgets",
        },
      },
      {
        id: "t-2000",
        at: "2026-12-15T12:40:00.000Z",
        actor: "hr-feed",
        type: "role.transferred",
        payload: { personId: "P-900", fromTeam: "Finance", toTeam: "Legal" },
      },
    ];
    const { m } = view(events, "GA-2000");
    expect(m.matches.map((x) => x.precedent.eventId).sort()).toEqual(["d1", "d2"]);
    expect(m.recommendation).toBe("escalate");
  });

  it("scores shared reasons, resource and privilege", () => {
    const events = decide(seed(), "GA-1002", "escalate");
    const p = extractPrecedents(events, buildCases(events), "2026-12-15")[0];
    expect(p).toBeDefined();
    if (!p) return;
    expect(
      similarity(
        { signals: ["ROLE_TRANSFER"], resource: "aws-billing-console", privilege: "write" },
        p,
      ),
    ).toBe(1);
    expect(
      similarity({ signals: ["ROLE_TRANSFER"], resource: "other", privilege: "read" }, p),
    ).toBe(0.6);
    expect(
      similarity({ signals: ["DORMANT"], resource: "aws-billing-console", privilege: "write" }, p),
    ).toBe(0);
  });

  it("a decided case leaves the queue and reopening brings it back", () => {
    let events = decide(seed(), "GA-1002", "escalate", { id: "d1" });
    expect(view(events, "GA-1002").a.needsReview).toBe(false);
    events = [
      ...events,
      {
        id: "re-1",
        at: "2026-12-15T13:00:00.000Z",
        actor: "tester",
        type: "case.reopened",
        payload: { grantId: "GA-1002", reason: "New info" },
      },
    ];
    const v = view(events, "GA-1002");
    expect(v.a.needsReview).toBe(true);
    expect(v.c.decisions).toHaveLength(1); // audit history is kept
  });
});
