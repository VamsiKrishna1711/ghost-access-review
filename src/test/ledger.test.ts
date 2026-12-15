import { describe, expect, it } from "vitest";

import { buildCases, buildExport, parseImport, validateEvents } from "@/lib/ghost/ledger";
import { buildMemoryDocs, documentIdFor, eventIdFromDocumentId } from "@/lib/ghost/memory-docs";

import { NOW, decide, seed } from "./ghost-fixtures";

describe("event-sourced ledger", () => {
  it("seed is valid, has unique ids and covers every scenario", () => {
    const v = validateEvents(seed());
    expect(v.ok).toBe(true);
    const cases = buildCases(seed());
    expect(new Set(cases.map((c) => c.grantId)).size).toBe(cases.length);
    expect(cases.length).toBe(14);
  });

  it("export then import round-trips exactly", () => {
    const events = decide(seed(), "GA-1002", "temporary_exception", { until: "2027-01-14" });
    const res = parseImport(JSON.stringify(buildExport(events, NOW)));
    expect(res.ok).toBe(true);
    if (res.ok) expect(buildCases(res.events)).toEqual(buildCases(events));
  });

  it.each([
    ["not json", "{oops"],
    ["wrong wrapper", JSON.stringify({ events: [] })],
    [
      "empty",
      JSON.stringify({
        app: "ghost-access",
        version: 1,
        exportedAt: NOW.toISOString(),
        events: [],
      }),
    ],
  ])("rejects import: %s", (_n, text) => {
    expect(parseImport(text).ok).toBe(false);
  });

  it("rejects duplicate ids, unknown grants and bad exception dates", () => {
    const s = seed();
    const first = s[0];
    if (!first) throw new Error("seed empty");
    expect(validateEvents([...s, first]).ok).toBe(false);
    expect(
      validateEvents([
        ...s,
        {
          id: "x-001",
          at: NOW.toISOString(),
          actor: "t",
          type: "access.used",
          payload: { grantId: "GA-9999" },
        },
      ]).ok,
    ).toBe(false);
    expect(
      validateEvents([
        ...s,
        {
          id: "x-002",
          at: NOW.toISOString(),
          actor: "t",
          type: "exception.granted",
          payload: { grantId: "GA-1001", until: "2026-12-15", rationale: "r" },
        },
      ]).ok,
    ).toBe(false);
  });

  it("a temporary exception must carry a future end date; other decisions must not", () => {
    const noDate = decide(seed(), "GA-1002", "temporary_exception");
    const past = decide(seed(), "GA-1002", "temporary_exception", { until: "2026-12-15" });
    const future = decide(seed(), "GA-1002", "temporary_exception", { until: "2026-12-16" });
    const stray = decide(seed(), "GA-1002", "escalate", { until: "2027-01-01" });
    expect(validateEvents(noDate).ok).toBe(false);
    expect(validateEvents(past).ok).toBe(false);
    expect(validateEvents(future).ok).toBe(true);
    expect(validateEvents(stray).ok).toBe(false);
  });

  it("new evidence after a decision puts the case back in the queue", () => {
    const events = [
      ...decide(seed(), "GA-1010", "escalate", { id: "d1" }),
      {
        id: "tr-1",
        at: "2026-12-15T14:00:00.000Z",
        actor: "hr-feed",
        type: "role.transferred" as const,
        payload: { personId: "P-472", fromTeam: "Design", toTeam: "Marketing" },
      },
    ];
    const c = buildCases(events).find((x) => x.grantId === "GA-1010");
    expect(c?.status).toBe("open");
    expect(c?.newEvidenceSinceDecision).toBe(true);
  });
});

describe("memory documents", () => {
  it("gives every event one document with a stable, reversible id", () => {
    const events = decide(seed(), "GA-1002", "escalate", { id: "dec-abc" });
    const docs = buildMemoryDocs(events, buildCases(events));
    expect(docs).toHaveLength(events.length);
    expect(new Set(docs.map((d) => d.documentId)).size).toBe(docs.length);
    const again = buildMemoryDocs(events, buildCases(events));
    expect(again.map((d) => d.documentId)).toEqual(docs.map((d) => d.documentId));
    const dec = docs.find((d) => d.kind === "decision");
    expect(dec?.documentId).toBe("ga-dec-dec-abc");
    expect(eventIdFromDocumentId(dec?.documentId)).toBe("dec-abc");
    expect(documentIdFor({ id: "evt-0001", type: "grant.created" })).toBe("ga-evt-evt-0001");
    expect(dec?.content).toContain("ESCALATE");
    expect(dec?.tags).toEqual(
      expect.arrayContaining(["ghost-access", "grant:GA-1002", "decision:escalate"]),
    );
  });
});
