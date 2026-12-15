/**
 * Minimal Hindsight HTTP client (https://hindsight.vectorize.io), server-side only.
 * Shapes follow the Hindsight OpenAPI document (HTTP API 1.3.x):
 *   PUT  /v1/default/banks/{bank}                      create or update a bank
 *   POST /v1/default/banks/{bank}/memories             retain
 *   POST /v1/default/banks/{bank}/memories/recall      recall
 *   POST /v1/default/banks/{bank}/reflect              reflect
 *   GET  /v1/default/banks/{bank}/documents/{id}       document status
 *   GET  /v1/default/banks/{bank}/operations/{id}      async operation status
 */

export type HindsightConfig = { apiKey: string; baseUrl: string; bankId: string };
export type Env = Record<string, string | undefined>;

export const DEFAULT_BANK_ID = "ghost-access-reviews";
export const KEY_ENV = "HINDSIGHT_API_KEY";
export const BASE_ENV = "HINDSIGHT_BASE_URL";
/** Accepted spelling for the key when the canonical name is absent. Official host only. */
export const KEY_ALIAS = "Hindsight";
export const OFFICIAL_BASE_URL = "https://api.hindsight.vectorize.io";

export type KeySource = typeof KEY_ENV | typeof KEY_ALIAS;
export type BaseSource = "custom" | "official_default";
export type HindsightConfigResult =
  | { ok: true; config: HindsightConfig; keySource: KeySource; baseSource: BaseSource }
  /** aliasBlocked: the alias key exists but a custom address is set, which needs the canonical key. */
  | { ok: false; missing: string[]; aliasBlocked: boolean };

/**
 * Canonical setup: HINDSIGHT_API_KEY plus HINDSIGHT_BASE_URL (any http(s) server).
 * Alias setup: a key stored as `Hindsight` is used only when the canonical key is absent, and
 * only against the official HTTPS host. The alias key is never sent to a custom address.
 */
export function readHindsightConfig(env: Env): HindsightConfigResult {
  const canonical = env[KEY_ENV]?.trim();
  const base = env[BASE_ENV]?.trim().replace(/\/+$/, "");
  const baseValid = Boolean(base && /^https?:\/\//.test(base));
  const bankId = bankIdFrom(env);
  if (canonical) {
    if (!base || !baseValid) return { ok: false, missing: [BASE_ENV], aliasBlocked: false };
    return {
      ok: true,
      config: { apiKey: canonical, baseUrl: base, bankId },
      keySource: KEY_ENV,
      baseSource: "custom",
    };
  }
  const alias = env[KEY_ALIAS]?.trim();
  if (alias) {
    if (!base || base.toLowerCase() === OFFICIAL_BASE_URL) {
      return {
        ok: true,
        config: { apiKey: alias, baseUrl: OFFICIAL_BASE_URL, bankId },
        keySource: KEY_ALIAS,
        baseSource: "official_default",
      };
    }
    return { ok: false, missing: [KEY_ENV], aliasBlocked: true };
  }
  const missing = [KEY_ENV];
  if (!baseValid) missing.push(BASE_ENV);
  return { ok: false, missing, aliasBlocked: false };
}

export function bankIdFrom(env: Env): string {
  const raw = env["HINDSIGHT_BANK_ID"]?.trim();
  return raw && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : DEFAULT_BANK_ID;
}

export class HindsightError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly timeout = false,
  ) {
    super(message);
    this.name = "HindsightError";
  }
}

export type RetainItem = {
  content: string;
  document_id: string;
  timestamp: string;
  context: string;
  tags: string[];
  metadata: Record<string, string>;
};

export type HindsightFact = {
  id?: string | null;
  text: string;
  type?: string | null;
  document_id?: string | null;
  occurred_start?: string | null;
  mentioned_at?: string | null;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

export function createHindsightClient(
  config: HindsightConfig,
  fetchImpl: FetchLike = fetch,
  opts: { retries?: number; backoffMs?: number } = {},
) {
  const retries = opts.retries ?? 2;
  const backoffMs = opts.backoffMs ?? 400;
  const bank = `${config.baseUrl}/v1/default/banks/${encodeURIComponent(config.bankId)}`;

  async function call<T>(
    method: string,
    url: string,
    body?: unknown,
    timeoutMs = 25_000,
  ): Promise<T> {
    let last: HindsightError | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, backoffMs * 2 ** (attempt - 1)));
      try {
        const init: RequestInit = {
          method,
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          signal: AbortSignal.timeout(timeoutMs),
        };
        if (body !== undefined) init.body = JSON.stringify(body);
        const res = await fetchImpl(url, init);
        if (res.ok) return (await res.json()) as T;
        // Server-side log only; the caller gets a short, key-free message. The key is removed
        // before the text is shortened, in case the provider echoes it back.
        const detail = (await res.text().catch(() => ""))
          .split(config.apiKey)
          .join("[redacted]")
          .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [redacted]")
          .slice(0, 300);
        console.error(`[hindsight] ${method} ${new URL(url).pathname} -> ${res.status} ${detail}`);
        last = new HindsightError(`Hindsight answered ${res.status}`, res.status);
        if (!RETRYABLE.has(res.status)) throw last;
      } catch (err) {
        if (err instanceof HindsightError) {
          if (!RETRYABLE.has(err.status)) throw err;
          last = err;
          continue;
        }
        const timeout =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        console.error(
          `[hindsight] ${method} ${new URL(url).pathname} failed: ${timeout ? "timeout" : "network"}`,
        );
        last = new HindsightError(
          timeout ? "Hindsight did not answer in time" : "Could not reach Hindsight",
          0,
          timeout,
        );
      }
    }
    throw last ?? new HindsightError("Could not reach Hindsight", 0);
  }

  return {
    bankId: config.bankId,
    ensureBank: () =>
      call<unknown>("PUT", bank, {
        name: "Ghost Access reviews",
        mission:
          "Remember access-review evidence and human reviewer decisions for Ghost Access, so later reviews of similar stale privileges can cite what reviewers decided before and why.",
      }),
    retain: (items: RetainItem[]) =>
      call<{ success: boolean; items_count: number; async: boolean; operation_id?: string | null }>(
        "POST",
        `${bank}/memories`,
        { items, async: true },
      ),
    recall: (query: string, tags: string[]) =>
      call<{ results: HindsightFact[] }>("POST", `${bank}/memories/recall`, {
        query,
        budget: "mid",
        max_tokens: 2048,
        tags,
        tags_match: "any",
      }),
    reflect: (query: string, tags: string[], responseSchema: Record<string, unknown>) =>
      call<{
        text: string;
        based_on?: { memories?: HindsightFact[] } | null;
        structured_output?: Record<string, unknown> | null;
      }>(
        "POST",
        `${bank}/reflect`,
        {
          query,
          budget: "low",
          max_tokens: 1024,
          include: { facts: {} },
          response_schema: responseSchema,
          tags,
          tags_match: "any",
        },
        55_000,
      ),
    /** Null when the document does not exist (yet). */
    getDocument: async (documentId: string) => {
      try {
        return await call<{ id: string; memory_unit_count: number }>(
          "GET",
          `${bank}/documents/${encodeURIComponent(documentId)}`,
        );
      } catch (err) {
        if (err instanceof HindsightError && err.status === 404) return null;
        throw err;
      }
    },
    getOperation: async (operationId: string) => {
      try {
        return await call<{ operation_id: string; status: string; error_message?: string | null }>(
          "GET",
          `${bank}/operations/${encodeURIComponent(operationId)}`,
        );
      } catch (err) {
        if (err instanceof HindsightError && err.status === 404) return null;
        throw err;
      }
    },
  };
}

export type HindsightClient = ReturnType<typeof createHindsightClient>;
