import { createHash, timingSafeEqual } from "node:crypto";

import {
  HindsightError,
  bankIdFrom,
  createHindsightClient,
  readHindsightConfig,
  type Env,
  type HindsightClient,
  type HindsightFact,
} from "./hindsight.server";
import { CITATIONS_KEPT, RECALL_KEPT } from "./memory-contract";
import type {
  AdviceInput,
  AdviceResult,
  CheckInput,
  CheckResult,
  DocCheck,
  Failure,
  MemoryStatus,
  Rec,
  RemoteMemory,
  RetainInput,
  RetainResult,
} from "./memory-contract";

export const GUARD_ENV = "GHOST_SYNC_PASSCODE";
const TAG = "ghost-access";
const RECS: readonly Rec[] = ["recommend_removal", "temporary_exception", "escalate", "keep"];

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type ServiceDeps = {
  env: Env;
  passcode: string | null | undefined;
  fetch?: FetchLike;
  retries?: number;
};

/** Names and sources only, never a value. `now` is the moment the running server answered. */
export function memoryStatus(env: Env, now: Date = new Date()): MemoryStatus {
  const cfg = readHindsightConfig(env);
  const guardConfigured = guardValue(env) !== null;
  const missing = cfg.ok ? [] : [...cfg.missing];
  if (!guardConfigured) missing.push(GUARD_ENV);
  return {
    hindsightConfigured: cfg.ok,
    guardConfigured,
    missing,
    bankId: bankIdFrom(env),
    keySource: cfg.ok ? cfg.keySource : null,
    baseSource: cfg.ok ? cfg.baseSource : null,
    aliasBlocked: cfg.ok ? false : cfg.aliasBlocked,
    checkedAt: now.toISOString(),
  };
}

function guardValue(env: Env): string | null {
  const v = env[GUARD_ENV]?.trim();
  return v && v.length >= 8 ? v : null;
}

/**
 * Every endpoint that can spend Hindsight credits goes through this.
 * Fails closed: with no passcode configured on the server, nothing is callable.
 */
function authorize(deps: ServiceDeps): { ok: true; client: HindsightClient } | Failure {
  const expected = guardValue(deps.env);
  if (!expected) {
    return {
      ok: false,
      code: "guard_not_configured",
      message: `Cloud sync is locked: ${GUARD_ENV} (8+ characters) is not set on the server.`,
    };
  }
  const given = deps.passcode ?? "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  if (!given || !timingSafeEqual(a, b)) {
    return { ok: false, code: "unauthorized", message: "Sync passcode is missing or wrong." };
  }
  const cfg = readHindsightConfig(deps.env);
  if (!cfg.ok) {
    return {
      ok: false,
      code: "not_configured",
      message: cfg.aliasBlocked
        ? "Hindsight is not configured on the server: the key stored as Hindsight only works with the official address. A custom HINDSIGHT_BASE_URL needs HINDSIGHT_API_KEY."
        : `Hindsight is not configured on the server (missing ${cfg.missing.join(", ")}).`,
    };
  }
  const opts = deps.retries === undefined ? {} : { retries: deps.retries, backoffMs: 1 };
  return { ok: true, client: createHindsightClient(cfg.config, deps.fetch ?? fetch, opts) };
}

function failure(err: unknown): Failure {
  if (err instanceof HindsightError) {
    if (err.timeout) return { ok: false, code: "timeout", message: err.message };
    const out: Failure = {
      ok: false,
      code: "upstream_error",
      message:
        err.status === 401 || err.status === 403
          ? "Hindsight rejected the server's API key."
          : err.message,
    };
    if (err.status) out.status = err.status;
    return out;
  }
  console.error("[memory] unexpected error", err instanceof Error ? err.message : "unknown");
  return { ok: false, code: "upstream_error", message: "Unexpected error talking to Hindsight." };
}

/** Why a retain acknowledgment cannot be trusted, or null when it covers the whole batch. */
function retainAckProblem(ack: unknown, submitted: number): string | null {
  if (typeof ack !== "object" || ack === null || Array.isArray(ack))
    return "Hindsight returned a malformed acknowledgment; nothing was marked as sent.";
  const a = ack as Record<string, unknown>;
  const count = a["items_count"];
  const op = a["operation_id"];
  if (
    typeof a["success"] !== "boolean" ||
    typeof a["async"] !== "boolean" ||
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 0 ||
    (op !== undefined && op !== null && typeof op !== "string")
  )
    return "Hindsight returned a malformed acknowledgment; nothing was marked as sent.";
  if (!a["success"]) return "Hindsight did not accept the documents; nothing was marked as sent.";
  if (count !== submitted)
    return `Hindsight acknowledged ${count} of ${submitted} documents; nothing was marked as sent.`;
  return null;
}

export async function retainDocs(input: RetainInput, deps: ServiceDeps): Promise<RetainResult> {
  const auth = authorize(deps);
  if (!auth.ok) return auth;
  try {
    await auth.client.ensureBank();
    const res = await auth.client.retain(
      input.docs.map((d) => ({
        content: d.content,
        document_id: d.documentId,
        timestamp: d.timestamp,
        context: d.context,
        tags: d.tags,
        metadata: d.metadata,
      })),
    );
    // Only a complete, well-formed acknowledgment counts. Anything else leaves the
    // documents unsent on the client, so they are retried rather than shown as accepted.
    const ack: unknown = res;
    const bad = retainAckProblem(ack, input.docs.length);
    if (bad) {
      console.error("[memory] retain acknowledgment rejected:", bad);
      return { ok: false, code: "upstream_error", message: bad };
    }
    return {
      ok: true,
      bankId: auth.client.bankId,
      accepted: input.docs.map((d) => d.documentId),
      operationId: res.operation_id ?? null,
      async: res.async,
    };
  } catch (err) {
    return failure(err);
  }
}

type OpState =
  /** No operation to wait for: none was given, or Hindsight no longer has a record of it. */
  | { kind: "none" }
  | { kind: "completed" }
  | { kind: "running" }
  | { kind: "failed"; error: string }
  /** The answer was malformed or about another operation: never treated as finished. */
  | { kind: "unknown" };
const NO_OP: OpState = { kind: "none" };

function readOperation(raw: unknown, operationId: string): OpState {
  if (raw === null || raw === undefined) return NO_OP;
  if (typeof raw !== "object" || Array.isArray(raw)) return { kind: "unknown" };
  const o = raw as Record<string, unknown>;
  const status = o["status"];
  if (o["operation_id"] !== operationId || typeof status !== "string") return { kind: "unknown" };
  if (status === "completed") return { kind: "completed" };
  if (status === "pending" || status === "processing") return { kind: "running" };
  if (status === "not_found") return NO_OP;
  if (status === "failed" || status === "cancelled") {
    const msg = o["error_message"];
    return {
      kind: "failed",
      error: typeof msg === "string" && msg ? msg.slice(0, 200) : `Indexing ${status}`,
    };
  }
  return { kind: "unknown" };
}

/** Memory units of a document, or 0 unless the answer is well-formed and about this document. */
function indexedUnits(raw: unknown, documentId: string, bankId: string): number {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return 0;
  const d = raw as Record<string, unknown>;
  const units = d["memory_unit_count"];
  if (d["id"] !== documentId) return 0;
  if (d["bank_id"] !== undefined && d["bank_id"] !== bankId) return 0;
  return typeof units === "number" && Number.isInteger(units) && units > 0 ? units : 0;
}

export async function checkDocs(input: CheckInput, deps: ServiceDeps): Promise<CheckResult> {
  const auth = authorize(deps);
  if (!auth.ok) return auth;
  const { client } = auth;
  try {
    const opIds = [...new Set(input.docs.flatMap((d) => (d.operationId ? [d.operationId] : [])))];
    const ops = new Map<string, OpState>();
    await Promise.all(
      opIds.map(async (id) => {
        ops.set(id, readOperation(await client.getOperation(id), id));
      }),
    );
    const docs: DocCheck[] = [];
    for (let i = 0; i < input.docs.length; i += 8) {
      const chunk = input.docs.slice(i, i + 8);
      const found = await Promise.all(chunk.map((d) => client.getDocument(d.documentId)));
      chunk.forEach((d, j) => {
        // Zero unless Hindsight returned this very document, in this bank, with a valid count.
        const units = indexedUnits(found[j], d.documentId, client.bankId);
        const op: OpState = d.operationId ? (ops.get(d.operationId) ?? { kind: "unknown" }) : NO_OP;
        if (op.kind === "failed") {
          docs.push({
            documentId: d.documentId,
            state: "failed",
            memoryUnits: units,
            error: op.error,
          });
        } else if (units > 0 && (op.kind === "none" || op.kind === "completed")) {
          docs.push({ documentId: d.documentId, state: "confirmed", memoryUnits: units });
        } else {
          docs.push({ documentId: d.documentId, state: "pending", memoryUnits: units });
        }
      });
    }
    return { ok: true, bankId: client.bankId, docs };
  } catch (err) {
    return failure(err);
  }
}

const toRemote = (f: HindsightFact, i: number): RemoteMemory => ({
  id: f.id ?? `fact-${i}`,
  text: f.text.slice(0, 600),
  type: f.type ?? null,
  documentId: f.document_id ?? null,
  occurredAt: f.occurred_start ?? f.mentioned_at ?? null,
});

export const ADVICE_SCHEMA = {
  type: "object",
  properties: {
    recommendation: { type: "string", enum: [...RECS] },
    rationale: { type: "string" },
  },
  required: ["recommendation", "rationale"],
} as const;

export function buildAdvicePrompt(input: AdviceInput): string {
  return [
    "You assist a human access reviewer. You never change access yourself; you only advise.",
    "CASE FILE (from the local ledger):",
    input.caseFile,
    "",
    `The deterministic rule engine recommends: ${input.baseline}.`,
    `Hard expiry passed: ${input.hardExpiry ? "YES" : "no"}.`,
    "",
    "Using what you remember about earlier reviewer decisions and evidence for similar grants,",
    "recommend exactly one of: recommend_removal, temporary_exception, escalate, keep.",
    "Rules: if a hard expiry has passed you must answer recommend_removal.",
    "A reviewer decision is ONLY a memory that came from a document recorded as an",
    '"Access review decision ... by reviewer ...". A project ending, a role transfer, a grant',
    "expiring, an access being used or an exception being approved is evidence, NOT a reviewer",
    "decision: never describe such a memory as something a reviewer decided or preferred.",
    "A reviewer decision that was later replaced by another decision on the same grant, or",
    "whose case was reopened afterwards, no longer stands: do not rely on it.",
    "A temporary exception whose end date has passed no longer stands either.",
    "A reviewer decision is a precedent only for a grant on the same resource with the same",
    "privilege as this one; do not rely on a decision about another resource or privilege.",
    "Name only the reviewer decisions you actually remember, by grant. If you remember no",
    'reviewer decision for a similar grant, say exactly "No prior reviewer decision found" and',
    "base your answer on the case file and rules alone. Do not invent precedents.",
    "Answer in at most four sentences.",
  ].join("\n");
}

export async function remoteAdvice(input: AdviceInput, deps: ServiceDeps): Promise<AdviceResult> {
  const auth = authorize(deps);
  if (!auth.ok) return auth;
  const { client } = auth;
  try {
    const [recall, reflect] = await Promise.all([
      client.recall(input.recallQuery, [TAG]),
      client.reflect(buildAdvicePrompt(input), [TAG], ADVICE_SCHEMA),
    ]);
    const raw = reflect.structured_output?.["recommendation"];
    const model =
      typeof raw === "string" && (RECS as readonly string[]).includes(raw) ? (raw as Rec) : null;
    // The hard-expiry rule is enforced here, on the server, after the model answers.
    const overridden = input.hardExpiry && model !== null && model !== "recommend_removal";
    return {
      ok: true,
      grantId: input.grantId,
      bankId: client.bankId,
      generatedAt: new Date().toISOString(),
      text: reflect.text.slice(0, 4000),
      modelRecommendation: model,
      recommendation: input.hardExpiry ? "recommend_removal" : model,
      overriddenByHardExpiry: overridden,
      citations: (reflect.based_on?.memories ?? []).slice(0, CITATIONS_KEPT).map(toRemote),
      recalled: recall.results.slice(0, RECALL_KEPT).map(toRemote),
    };
  } catch (err) {
    return failure(err);
  }
}
