import {
  eventSchema,
  exportSchema,
  type Decision,
  type EventOf,
  type LedgerEvent,
  type Privilege,
} from "./types";

export type CaseException = {
  eventId: string;
  at: string;
  until: string;
  rationale: string;
  source: "exception" | "decision";
};

export type AccessCase = {
  grantId: string;
  personId: string;
  personName: string;
  originalTeam: string;
  currentTeam: string;
  resource: string;
  privilege: Privilege;
  reason: string;
  grantedAt: string;
  grantedBy: string;
  expiresAt?: string;
  project?: string;
  monthlySeatCostInr?: number;
  projectEndedAt?: string;
  projectEndedEventId?: string;
  transfers: { eventId: string; at: string; from: string; to: string }[];
  lastUsedAt?: string;
  lastUsedEventId?: string;
  exceptions: CaseException[];
  decisions: EventOf<"decision.recorded">[];
  lastDecision?: EventOf<"decision.recorded">;
  /** "decided" only while the latest decision still stands. */
  status: "open" | "decided";
  reopenedAt?: string;
  /** Evidence arrived after the last decision, so the case is back in the queue. */
  newEvidenceSinceDecision: boolean;
  /** Every event that touches this case, oldest first. */
  timeline: LedgerEvent[];
};

export function sortEvents(events: readonly LedgerEvent[]): LedgerEvent[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i)
    .map((x) => x.e);
}

/**
 * Splits the log at a review date (YYYY-MM-DD, UTC). `applied` is what the projection, the
 * precedents and the rules may use on that date; `later` is everything dated after it.
 * Nothing is dropped: both halves stay in storage and in every export.
 */
export function eventsAsOf(
  events: readonly LedgerEvent[],
  reviewDay: string,
): { applied: LedgerEvent[]; later: LedgerEvent[] } {
  const applied: LedgerEvent[] = [];
  const later: LedgerEvent[] = [];
  for (const e of events)
    (new Date(e.at).toISOString().slice(0, 10) <= reviewDay ? applied : later).push(e);
  return { applied, later };
}

/** Pure projection: the case list is always rebuilt from the event log. */
export function buildCases(events: readonly LedgerEvent[]): AccessCase[] {
  const cases = new Map<string, AccessCase>();
  const touch = (c: AccessCase, e: LedgerEvent, evidence: boolean) => {
    c.timeline.push(e);
    if (evidence && c.status === "decided") {
      c.status = "open";
      c.newEvidenceSinceDecision = true;
    }
  };

  for (const e of sortEvents(events)) {
    switch (e.type) {
      case "grant.created": {
        const p = e.payload;
        if (cases.has(p.grantId)) break;
        const c: AccessCase = {
          grantId: p.grantId,
          personId: p.personId,
          personName: p.personName,
          originalTeam: p.team,
          currentTeam: p.team,
          resource: p.resource,
          privilege: p.privilege,
          reason: p.reason,
          grantedAt: e.at,
          grantedBy: e.actor,
          transfers: [],
          exceptions: [],
          decisions: [],
          status: "open",
          newEvidenceSinceDecision: false,
          timeline: [e],
        };
        if (p.expiresAt) c.expiresAt = p.expiresAt;
        if (p.project) c.project = p.project;
        if (p.monthlySeatCostInr !== undefined) c.monthlySeatCostInr = p.monthlySeatCostInr;
        cases.set(p.grantId, c);
        break;
      }
      case "role.transferred":
        for (const c of cases.values()) {
          if (c.personId !== e.payload.personId) continue;
          c.currentTeam = e.payload.toTeam;
          c.transfers.push({
            eventId: e.id,
            at: e.at,
            from: e.payload.fromTeam,
            to: e.payload.toTeam,
          });
          touch(c, e, true);
        }
        break;
      case "project.ended":
        for (const c of cases.values()) {
          if (c.project !== e.payload.project || c.projectEndedAt) continue;
          c.projectEndedAt = e.at;
          c.projectEndedEventId = e.id;
          touch(c, e, true);
        }
        break;
      case "access.used": {
        const c = cases.get(e.payload.grantId);
        if (!c) break;
        c.lastUsedAt = e.at;
        c.lastUsedEventId = e.id;
        touch(c, e, false);
        break;
      }
      case "exception.granted": {
        const c = cases.get(e.payload.grantId);
        if (!c) break;
        c.exceptions.push({
          eventId: e.id,
          at: e.at,
          until: e.payload.until,
          rationale: e.payload.rationale,
          source: "exception",
        });
        touch(c, e, true);
        break;
      }
      case "decision.recorded": {
        const c = cases.get(e.payload.grantId);
        if (!c) break;
        c.decisions.push(e);
        c.lastDecision = e;
        c.status = "decided";
        c.newEvidenceSinceDecision = false;
        if (e.payload.decision === "temporary_exception" && e.payload.exceptionUntil) {
          c.exceptions.push({
            eventId: e.id,
            at: e.at,
            until: e.payload.exceptionUntil,
            rationale: e.payload.rationale,
            source: "decision",
          });
        }
        c.timeline.push(e);
        break;
      }
      case "case.reopened": {
        const c = cases.get(e.payload.grantId);
        if (!c) break;
        c.status = "open";
        c.reopenedAt = e.at;
        c.timeline.push(e);
        break;
      }
    }
  }
  return [...cases.values()];
}

export type ValidationResult =
  { ok: true; events: LedgerEvent[] } | { ok: false; errors: string[] };

/**
 * Validates a whole ledger: schema per event, unique ids, references to known
 * grants, and that a temporary exception ends after the day it was decided.
 */
export function validateEvents(raw: readonly unknown[]): ValidationResult {
  const errors: string[] = [];
  const parsed: LedgerEvent[] = [];
  raw.forEach((item, i) => {
    const r = eventSchema.safeParse(item);
    if (!r.success) {
      const issue = r.error.issues[0];
      errors.push(
        `Event ${i + 1}: ${issue ? `${issue.path.join(".") || "event"} ${issue.message}` : "invalid"}`,
      );
    } else parsed.push(r.data);
  });
  if (errors.length) return { ok: false, errors: errors.slice(0, 8) };

  const ids = new Set<string>();
  const grants = new Map<string, string>();
  for (const e of parsed) {
    if (ids.has(e.id)) errors.push(`Duplicate event id "${e.id}"`);
    ids.add(e.id);
    if (e.type === "grant.created") {
      if (grants.has(e.payload.grantId)) errors.push(`Duplicate grant "${e.payload.grantId}"`);
      else grants.set(e.payload.grantId, e.at);
    }
  }
  for (const e of parsed) {
    if ("grantId" in e.payload && e.type !== "grant.created") {
      const grantedAt = grants.get(e.payload.grantId);
      if (!grantedAt) errors.push(`${e.id}: unknown grant "${e.payload.grantId}"`);
      else if (Date.parse(e.at) < Date.parse(grantedAt))
        errors.push(`${e.id}: dated before grant ${e.payload.grantId} was created`);
    }
    if (e.type === "decision.recorded") {
      const { decision, exceptionUntil } = e.payload;
      if (decision === "temporary_exception") {
        if (!exceptionUntil) errors.push(`${e.id}: temporary exception needs an end date`);
        else if (exceptionUntil <= e.at.slice(0, 10))
          errors.push(`${e.id}: exception end date must be after the decision date`);
      } else if (exceptionUntil) {
        errors.push(`${e.id}: only a temporary exception may carry an end date`);
      }
    }
    if (e.type === "exception.granted" && e.payload.until <= e.at.slice(0, 10)) {
      errors.push(`${e.id}: exception end date must be after the day it was granted`);
    }
  }
  if (errors.length) return { ok: false, errors: errors.slice(0, 8) };
  return { ok: true, events: sortEvents(parsed) };
}

export function parseImport(jsonText: string): ValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return { ok: false, errors: ["File is not valid JSON."] };
  }
  const wrapper = exportSchema.safeParse(data);
  if (!wrapper.success) {
    return {
      ok: false,
      errors: ['Not a Ghost Access export (expected { app: "ghost-access", version: 1, events }).'],
    };
  }
  if (wrapper.data.events.length === 0) return { ok: false, errors: ["Export has no events."] };
  return validateEvents(wrapper.data.events);
}

export function buildExport(events: readonly LedgerEvent[], now: Date) {
  return {
    app: "ghost-access" as const,
    version: 1 as const,
    exportedAt: now.toISOString(),
    events: sortEvents(events),
  };
}

/** Everything "Save demo" writes: the complete event log and the review date. Nothing else. */
export type DemoSave = {
  events: LedgerEvent[];
  /** Pinned review date, or null when it followed the calendar. */
  asOf: string | null;
  reviewer: string;
  exportedAt: string;
};

export function buildDemoSave(
  state: { events: readonly LedgerEvent[]; asOf: string | null; reviewer: string },
  now: Date,
) {
  return {
    ...buildExport(state.events, now),
    kind: "demo-save" as const,
    reviewDate: state.asOf,
    reviewer: state.reviewer,
  };
}

export const MAX_SAVE_CHARS = 4_000_000;

/**
 * Reads a "Save demo" file. All or nothing: the whole log must validate, the file must say it
 * is a demo save, and it must not hold events from an uploaded pilot snapshot.
 */
export function parseDemoSave(
  jsonText: string,
): { ok: true; save: DemoSave } | { ok: false; errors: string[] } {
  if (jsonText.length > MAX_SAVE_CHARS) return { ok: false, errors: ["The file is too large."] };
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return { ok: false, errors: ["File is not valid JSON."] };
  }
  const wrapper = exportSchema.safeParse(data);
  if (!wrapper.success)
    return {
      ok: false,
      errors: ["Not a Ghost Access demo save, or its review date or reviewer is malformed."],
    };
  if (wrapper.data.kind !== "demo-save")
    return {
      ok: false,
      errors: [
        'Not a "Save demo" file. Only a file made with Save demo can be restored here; a plain ledger export is imported in Settings.',
      ],
    };
  if (wrapper.data.events.length === 0) return { ok: false, errors: ["The file has no events."] };
  const v = validateEvents(wrapper.data.events);
  if (!v.ok) return v;
  if (v.events.some((e) => e.id.startsWith("csv-")))
    return {
      ok: false,
      errors: ["This file holds events from an uploaded snapshot. It cannot become the demo."],
    };
  return {
    ok: true,
    save: {
      events: v.events,
      asOf: wrapper.data.reviewDate ?? null,
      reviewer: wrapper.data.reviewer ?? "reviewer",
      exportedAt: wrapper.data.exportedAt,
    },
  };
}

/** Unique, never reused: time + random suffix. Only called from event handlers. */
export function newEventId(existing: readonly LedgerEvent[], prefix = "evt"): string {
  const ids = new Set(existing.map((e) => e.id));
  for (;;) {
    const id = `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (!ids.has(id)) return id;
  }
}

export type DecisionInput = {
  decision: Decision;
  rationale: string;
  exceptionUntil?: string;
};
