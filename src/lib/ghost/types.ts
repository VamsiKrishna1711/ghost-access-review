import { z } from "zod";

/** Decisions a human reviewer can record. Ghost Access never changes IAM itself. */
export const DECISIONS = ["recommend_removal", "temporary_exception", "escalate"] as const;
export type Decision = (typeof DECISIONS)[number];
export type Recommendation = Decision | "keep";

export const PRIVILEGES = ["read", "write", "admin", "owner"] as const;
export type Privilege = (typeof PRIVILEGES)[number];

export const RISK_LEVELS = ["critical", "high", "medium", "low", "safe"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

const isoInstant = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)) && v.includes("T"), "must be an ISO date-time");
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "must be a real date");
const text = (max: number) => z.string().trim().min(1).max(max);
const grantId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/, "letters, digits, - and _ only");

const base = {
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/, "letters, digits, - and _ only"),
  at: isoInstant,
  actor: text(80),
};

export const decisionBasisSchema = z.object({
  riskLevel: z.enum(RISK_LEVELS),
  signals: z.array(z.string().max(40)).max(12),
  baseline: z.enum([...DECISIONS, "keep"]),
  withMemory: z.enum([...DECISIONS, "keep"]),
  hardExpiry: z.boolean(),
  citedEventIds: z.array(z.string().max(64)).max(40),
});
export type DecisionBasis = z.infer<typeof decisionBasisSchema>;

export const eventSchema = z.discriminatedUnion("type", [
  z.object({
    ...base,
    type: z.literal("grant.created"),
    payload: z.object({
      grantId,
      personId: text(40),
      personName: text(80),
      team: text(60),
      resource: text(80),
      privilege: z.enum(PRIVILEGES),
      reason: text(300),
      expiresAt: day.optional(),
      project: text(80).optional(),
      /** Recurring monthly cost of this seat in rupees, as stated by the data owner. */
      monthlySeatCostInr: z.number().min(0).max(99_999_999).optional(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("role.transferred"),
    payload: z.object({ personId: text(40), fromTeam: text(60), toTeam: text(60) }),
  }),
  z.object({
    ...base,
    type: z.literal("project.ended"),
    payload: z.object({ project: text(80) }),
  }),
  z.object({
    ...base,
    type: z.literal("access.used"),
    payload: z.object({ grantId }),
  }),
  z.object({
    ...base,
    type: z.literal("exception.granted"),
    payload: z.object({ grantId, until: day, rationale: text(500) }),
  }),
  z.object({
    ...base,
    type: z.literal("decision.recorded"),
    payload: z.object({
      grantId,
      decision: z.enum(DECISIONS),
      rationale: text(1000),
      exceptionUntil: day.optional(),
      basis: decisionBasisSchema,
    }),
  }),
  z.object({
    ...base,
    type: z.literal("case.reopened"),
    payload: z.object({ grantId, reason: text(500) }),
  }),
]);

export type LedgerEvent = z.infer<typeof eventSchema>;
export type EventType = LedgerEvent["type"];
export type EventOf<T extends EventType> = Extract<LedgerEvent, { type: T }>;

export const EVENT_LABELS: Record<EventType, string> = {
  "grant.created": "Grant created",
  "role.transferred": "Role transfer",
  "project.ended": "Project ended",
  "access.used": "Access used",
  "exception.granted": "Exception granted",
  "decision.recorded": "Reviewer decision",
  "case.reopened": "Case reopened",
};

export const DECISION_LABELS: Record<Recommendation, string> = {
  recommend_removal: "Recommend removal",
  temporary_exception: "Temporary exception",
  escalate: "Escalate",
  keep: "Keep · no action",
};

export const exportSchema = z.object({
  app: z.literal("ghost-access"),
  version: z.literal(1),
  exportedAt: isoInstant,
  events: z.array(z.unknown()).max(5000),
  /** Only on a "Save demo" file: marks it as the synthetic demo, with its review date. */
  kind: z.literal("demo-save").optional(),
  /** The pinned review date, or null when the review date followed the calendar. */
  reviewDate: day.nullable().optional(),
  reviewer: z.string().trim().min(1).max(80).optional(),
});

export function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function dayDiff(fromDay: string, toDayStr: string): number {
  return Math.round(
    (Date.parse(`${toDayStr}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86_400_000,
  );
}
export function addDays(d: string, n: number): string {
  return toDay(new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000));
}
