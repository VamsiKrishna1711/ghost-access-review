import { z } from "zod";

/** Client-safe request/response contract for the server-side Hindsight bridge. */

export const PASSCODE_HEADER = "x-ghost-sync-passcode";

/** How many Recall results and Reflect sources the server keeps. Nothing beyond them is credited. */
export const RECALL_KEPT = 8;
export const CITATIONS_KEPT = 12;

const docId = z.string().regex(/^ga-(dec|evt)-[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/);

export const memoryDocSchema = z.object({
  documentId: docId,
  kind: z.enum(["event", "decision"]),
  eventId: z.string().min(1).max(64),
  content: z.string().min(1).max(4000),
  context: z.string().min(1).max(200),
  timestamp: z.string().refine((v) => !Number.isNaN(Date.parse(v))),
  tags: z.array(z.string().min(1).max(100)).max(12),
  metadata: z.record(z.string().max(40), z.string().max(200)),
});

export const retainInputSchema = z.object({ docs: z.array(memoryDocSchema).min(1).max(25) });
export type RetainInput = z.infer<typeof retainInputSchema>;

export const checkInputSchema = z.object({
  docs: z
    .array(z.object({ documentId: docId, operationId: z.string().max(100).optional() }))
    .min(1)
    .max(40),
});
export type CheckInput = z.infer<typeof checkInputSchema>;

const recommendation = z.enum(["recommend_removal", "temporary_exception", "escalate", "keep"]);

export const adviceInputSchema = z.object({
  grantId: z.string().min(1).max(40),
  /** Plain-text case file built from the local ledger. */
  caseFile: z.string().min(1).max(4000),
  recallQuery: z.string().min(1).max(600),
  hardExpiry: z.boolean(),
  baseline: recommendation,
});
export type AdviceInput = z.infer<typeof adviceInputSchema>;

export type FailureCode =
  | "guard_not_configured"
  | "unauthorized"
  | "not_configured"
  | "invalid_input"
  | "upstream_error"
  | "timeout"
  /** Client-side only: an answer arrived for facts that no longer hold and was discarded. */
  | "stale";

export type Failure = { ok: false; code: FailureCode; message: string; status?: number };

export type MemoryStatus = {
  /** All Hindsight env vars are present on the server. */
  hindsightConfigured: boolean;
  /** The sync passcode env var is present, so guarded endpoints can be used. */
  guardConfigured: boolean;
  /** Names (never values) of missing server settings. */
  missing: string[];
  bankId: string;
  /** Which secret name supplied the Hindsight key. Never the key itself. */
  keySource: "HINDSIGHT_API_KEY" | "Hindsight" | null;
  /** Whether a custom address is set or the official one is used by default. */
  baseSource: "custom" | "official_default" | null;
  /** A key named `Hindsight` exists but is refused because a custom address is set. */
  aliasBlocked: boolean;
  /** When the running server produced this answer. */
  checkedAt: string;
};

export type RetainResult =
  | { ok: true; bankId: string; accepted: string[]; operationId: string | null; async: boolean }
  | Failure;

export type DocCheck = {
  documentId: string;
  state: "confirmed" | "pending" | "failed";
  memoryUnits: number;
  error?: string;
};
export type CheckResult = { ok: true; bankId: string; docs: DocCheck[] } | Failure;

export type RemoteMemory = {
  id: string;
  text: string;
  type: string | null;
  documentId: string | null;
  occurredAt: string | null;
};

export type Rec = z.infer<typeof recommendation>;

export type RemoteAdvice = {
  grantId: string;
  bankId: string;
  generatedAt: string;
  /** Hindsight reflect answer, verbatim. */
  text: string;
  /** What the model returned, before the hard-expiry rule. Null if it gave no structured answer. */
  modelRecommendation: Rec | null;
  /** Final recommendation after the hard-expiry rule. */
  recommendation: Rec | null;
  overriddenByHardExpiry: boolean;
  /** Memories reflect says its answer is based on. */
  citations: RemoteMemory[];
  /** Memories returned by recall for this case. */
  recalled: RemoteMemory[];
};
export type AdviceResult = ({ ok: true } & RemoteAdvice) | Failure;
