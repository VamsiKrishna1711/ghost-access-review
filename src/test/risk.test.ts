import { describe, expect, it } from "vitest";

import { buildCases } from "@/lib/ghost/ledger";
import { assess } from "@/lib/ghost/risk";

import { NOW, decide, seed, view } from "./ghost-fixtures";

const level = (id: string, now = NOW) => view(seed(), id, now).a;

describe("risk engine", () => {
  it("is deterministic: same ledger and date give the same assessment", () => {
    const [a, b] = [buildCases(seed()), buildCases(seed())];
    expect(a.map((c) => assess(c, NOW))).toEqual(b.map((c) => assess(c, NOW)));
  });

  it("marks an expired grant critical with a hard expiry and recommends removal", () => {
    const a = level("GA-1001");
    expect(a.level).toBe("critical");
    expect(a.hardExpiry).toBe(true);
    expect(a.baseline).toBe("recommend_removal");
    expect(a.signals.map((s) => s.code)).toContain("EXPIRED_GRANT");
  });

  it("marks a lapsed exception critical with a hard expiry", () => {
    const a = level("GA-1004");
    expect(a.level).toBe("critical");
    expect(a.hardExpiry).toBe(true);
    expect(a.signals.map((s) => s.code)).toContain("EXPIRED_EXCEPTION");
  });

  it("keeps a grant under an active exception out of the queue, even if the grant date passed", () => {
    const a = level("GA-1005");
    expect(a.hardExpiry).toBe(false);
    expect(a.level).toBe("low");
    expect(a.baseline).toBe("keep");
    expect(a.needsReview).toBe(false);
  });

  it("flags a role transfer and cites the transfer event", () => {
    const { a, c } = view(seed(), "GA-1002");
    const s = a.signals.find((x) => x.code === "ROLE_TRANSFER");
    expect(a.level).toBe("medium");
    expect(a.baseline).toBe("escalate");
    expect(s?.eventIds).toEqual([c.transfers[0]?.eventId]);
  });

  it("rates a transferred, dormant super admin high", () => {
    const a = level("GA-1006");
    expect(a.signals.map((s) => s.code)).toEqual(
      expect.arrayContaining(["ROLE_TRANSFER", "DORMANT", "PRIVILEGED"]),
    );
    expect(a.level).toBe("high");
    expect(a.baseline).toBe("recommend_removal");
  });

  it("flags grants whose project ended", () => {
    expect(level("GA-1003").level).toBe("high");
    expect(level("GA-1014").signals.map((s) => s.code)).toContain("PROJECT_ENDED");
  });

  it("leaves in-date, in-use grants safe and out of the queue", () => {
    for (const id of ["GA-1009", "GA-1010"]) {
      const a = level(id);
      expect(a.level).toBe("safe");
      expect(a.needsReview).toBe(false);
    }
  });

  it("makes no IAM change: assessing never mutates the case", () => {
    const c = buildCases(seed()).find((x) => x.grantId === "GA-1001");
    const before = JSON.stringify(c);
    if (c) assess(c, NOW);
    expect(JSON.stringify(c)).toBe(before);
  });
});

describe("expiry dates", () => {
  it("a grant is valid on its expiry day and expired the day after", () => {
    // GA-1008 expires 9 days after the seed date: 2026-12-24.
    expect(level("GA-1008", new Date("2026-12-24T23:00:00Z")).hardExpiry).toBe(false);
    expect(level("GA-1008", new Date("2026-12-25T00:30:00Z")).hardExpiry).toBe(true);
  });

  it("warns before expiry", () => {
    expect(level("GA-1008").signals.map((s) => s.code)).toContain("EXPIRING_SOON");
  });

  it("an active exception becomes a hard expiry the day after it ends", () => {
    // GA-1005 exception ends 45 days after the seed date: 2027-01-29.
    expect(level("GA-1005", new Date("2027-01-29T12:00:00Z")).hardExpiry).toBe(false);
    const after = level("GA-1005", new Date("2027-01-30T12:00:00Z"));
    expect(after.hardExpiry).toBe(true);
    expect(after.level).toBe("critical");
  });

  it("a reviewer's temporary exception clears the queue until its date, then returns as critical", () => {
    const events = decide(seed(), "GA-1001", "temporary_exception", { until: "2027-01-10" });
    const during = view(events, "GA-1001", new Date("2027-01-10T12:00:00Z")).a;
    expect(during.hardExpiry).toBe(false);
    expect(during.needsReview).toBe(false);
    const after = view(events, "GA-1001", new Date("2027-01-11T12:00:00Z")).a;
    expect(after.hardExpiry).toBe(true);
    expect(after.needsReview).toBe(true);
  });
});
