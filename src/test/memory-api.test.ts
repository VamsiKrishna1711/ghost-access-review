import { describe, expect, it, vi } from "vitest";

import { buildCases } from "@/lib/ghost/ledger";
import { buildMemoryDocs } from "@/lib/ghost/memory-docs";
import { adviceInputSchema, checkInputSchema, retainInputSchema } from "@/lib/memory-contract";
import { checkDocs, memoryStatus, remoteAdvice, retainDocs } from "@/lib/memory-service.server";

import { decide, seed } from "./ghost-fixtures";

const KEY = "hs_test_key_do_not_leak";
const ENV = {
  HINDSIGHT_API_KEY: KEY,
  HINDSIGHT_BASE_URL: "https://hindsight.example.test/",
  GHOST_SYNC_PASSCODE: "correct-horse-battery",
};
const PASS = "correct-horse-battery";

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
function mockFetch(routes: (c: Call) => { status?: number; json?: unknown }) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const r = routes(call);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  });
  return { fn, calls };
}

const docs = () => {
  const events = decide(seed(), "GA-1002", "escalate", { id: "dec-abc" });
  return buildMemoryDocs(events, buildCases(events));
};
const adviceInput = (hardExpiry: boolean) => ({
  grantId: "GA-1013",
  caseFile: "Grant GA-1013 …",
  recallQuery: "Past decisions for prod-payments-db",
  hardExpiry,
  baseline: "recommend_removal" as const,
});

describe("guard: no unguarded paid endpoint", () => {
  it("fails closed when no passcode is configured on the server", async () => {
    const { fn } = mockFetch(() => ({}));
    const env = { ...ENV, GHOST_SYNC_PASSCODE: undefined };
    const r = await retainDocs(
      { docs: docs().slice(0, 1) },
      { env, passcode: "anything", fetch: fn },
    );
    expect(r).toMatchObject({ ok: false, code: "guard_not_configured" });
    expect(fn).not.toHaveBeenCalled();
  });

  it.each([[null], [""], ["wrong"]])(
    "rejects passcode %j without calling Hindsight",
    async (passcode) => {
      const { fn } = mockFetch(() => ({}));
      for (const r of [
        await retainDocs({ docs: docs().slice(0, 1) }, { env: ENV, passcode, fetch: fn }),
        await checkDocs(
          { docs: [{ documentId: "ga-evt-evt-0001" }] },
          { env: ENV, passcode, fetch: fn },
        ),
        await remoteAdvice(adviceInput(false), { env: ENV, passcode, fetch: fn }),
      ]) {
        expect(r).toMatchObject({ ok: false, code: "unauthorized" });
      }
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it("reports missing Hindsight settings by name only", async () => {
    const env = { GHOST_SYNC_PASSCODE: PASS };
    const { fn } = mockFetch(() => ({}));
    const r = await retainDocs({ docs: docs().slice(0, 1) }, { env, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({ ok: false, code: "not_configured" });
    expect(fn).not.toHaveBeenCalled();
    expect(memoryStatus(env, new Date("2026-12-15T12:00:00.000Z"))).toEqual({
      hindsightConfigured: false,
      guardConfigured: true,
      missing: ["HINDSIGHT_API_KEY", "HINDSIGHT_BASE_URL"],
      bankId: "ghost-access-reviews",
      keySource: null,
      baseSource: null,
      aliasBlocked: false,
      checkedAt: "2026-12-15T12:00:00.000Z",
    });
    expect(JSON.stringify(memoryStatus(ENV))).not.toContain(KEY);
  });
});

describe("Hindsight retain contract", () => {
  it("creates the isolated bank, then retains documents with stable ids", async () => {
    const { fn, calls } = mockFetch((c) =>
      c.method === "PUT"
        ? { json: {} }
        : {
            json: {
              success: true,
              bank_id: "b",
              items_count: 2,
              async: true,
              operation_id: "op-1",
            },
          },
    );
    const two = docs().slice(-2);
    const r = await retainDocs(
      { docs: two },
      { env: { ...ENV, HINDSIGHT_BANK_ID: "judges-bank" }, passcode: PASS, fetch: fn },
    );

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PUT https://hindsight.example.test/v1/default/banks/judges-bank",
      "POST https://hindsight.example.test/v1/default/banks/judges-bank/memories",
    ]);
    for (const c of calls) expect(c.headers["Authorization"]).toBe(`Bearer ${KEY}`);
    const body = calls[1]?.body as { async: boolean; items: Record<string, unknown>[] };
    expect(body.async).toBe(true);
    expect(body.items.map((i) => i["document_id"])).toEqual(two.map((d) => d.documentId));
    expect(body.items.at(-1)).toMatchObject({
      document_id: "ga-dec-dec-abc",
      timestamp: expect.any(String),
      context: expect.any(String),
      tags: expect.arrayContaining(["ghost-access", "decision:escalate"]),
      metadata: expect.objectContaining({ event_id: "dec-abc", decision: "escalate" }),
    });
    expect(r).toEqual({
      ok: true,
      bankId: "judges-bank",
      accepted: two.map((d) => d.documentId),
      operationId: "op-1",
      async: true,
    });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it.each([
    ["success: false", { success: false, items_count: 2, async: true, operation_id: "op-1" }],
    ["partial count", { success: true, items_count: 1, async: true, operation_id: "op-1" }],
    ["too many", { success: true, items_count: 3, async: true, operation_id: "op-1" }],
    ["zero count", { success: true, items_count: 0, async: true }],
    ["missing count", { success: true, async: true, operation_id: "op-1" }],
    ["count as text", { success: true, items_count: "2", async: true }],
    ["fractional count", { success: true, items_count: 1.5, async: true }],
    ["missing success", { items_count: 2, async: true }],
    ["success as text", { success: "true", items_count: 2, async: true }],
    ["missing async", { success: true, items_count: 2 }],
    ["operation id not text", { success: true, items_count: 2, async: true, operation_id: 7 }],
    ["empty object", {}],
    ["array", [{ success: true, items_count: 2, async: true }]],
    ["null", null],
  ])(
    "rejects a bad acknowledgment (%s) instead of marking documents accepted",
    async (_n, json) => {
      const { fn } = mockFetch((c) => (c.method === "PUT" ? { json: {} } : { json }));
      const r = await retainDocs(
        { docs: docs().slice(-2) },
        { env: ENV, passcode: PASS, fetch: fn, retries: 2 },
      );
      expect(r).toMatchObject({ ok: false, code: "upstream_error" });
      expect(r).not.toHaveProperty("accepted");
      expect(fn).toHaveBeenCalledTimes(2); // a 200 with a bad body is not retried
      expect(JSON.stringify(r)).not.toContain(KEY);
    },
  );

  it("accepts a full acknowledgment with no operation id", async () => {
    const { fn } = mockFetch((c) =>
      c.method === "PUT" ? { json: {} } : { json: { success: true, items_count: 3, async: false } },
    );
    const three = docs().slice(0, 3);
    const r = await retainDocs({ docs: three }, { env: ENV, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({
      ok: true,
      accepted: three.map((d) => d.documentId),
      operationId: null,
      async: false,
    });
  });

  it("retries a transient upstream error, then reports failure without the key", async () => {
    const { fn } = mockFetch(() => ({ status: 503 }));
    const r = await retainDocs(
      { docs: docs().slice(0, 1) },
      { env: ENV, passcode: PASS, fetch: fn, retries: 2 },
    );
    expect(fn).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({ ok: false, code: "upstream_error", status: 503 });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("does not retry a rejected key", async () => {
    const { fn } = mockFetch(() => ({ status: 401 }));
    const r = await retainDocs(
      { docs: docs().slice(0, 1) },
      { env: ENV, passcode: PASS, fetch: fn, retries: 2 },
    );
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, code: "upstream_error", status: 401 });
  });
});

describe("indexing status contract", () => {
  it("separates confirmed, pending and failed documents", async () => {
    const { fn, calls } = mockFetch((c) => {
      if (c.url.endsWith("/operations/op-ok"))
        return { json: { operation_id: "op-ok", status: "completed" } };
      if (c.url.endsWith("/operations/op-run"))
        return { json: { operation_id: "op-run", status: "processing" } };
      if (c.url.endsWith("/operations/op-bad"))
        return { json: { operation_id: "op-bad", status: "failed", error_message: "LLM quota" } };
      if (c.url.endsWith("/documents/ga-evt-aaa"))
        return { json: { id: "ga-evt-aaa", memory_unit_count: 3 } };
      return { status: 404 };
    });
    const r = await checkDocs(
      {
        docs: [
          { documentId: "ga-evt-aaa", operationId: "op-ok" },
          { documentId: "ga-evt-bbb", operationId: "op-run" },
          { documentId: "ga-evt-ccc", operationId: "op-bad" },
        ],
      },
      { env: ENV, passcode: PASS, fetch: fn },
    );
    expect(r.ok && r.docs).toEqual([
      { documentId: "ga-evt-aaa", state: "confirmed", memoryUnits: 3 },
      { documentId: "ga-evt-bbb", state: "pending", memoryUnits: 0 },
      { documentId: "ga-evt-ccc", state: "failed", memoryUnits: 0, error: "LLM quota" },
    ]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("indexing status: only a verified, indexed document is confirmed", () => {
  const BANK = "ghost-access-reviews";
  const ID = "ga-evt-aaa";
  const good = { id: ID, bank_id: BANK, memory_unit_count: 2 };
  async function check(doc: unknown, op?: unknown) {
    const { fn } = mockFetch((c) => {
      if (c.url.includes("/operations/")) return op === undefined ? { status: 404 } : { json: op };
      if (c.url.endsWith(`/documents/${ID}`))
        return doc === undefined ? { status: 404 } : { json: doc };
      return { status: 404 };
    });
    const r = await checkDocs(
      { docs: [op === NONE ? { documentId: ID } : { documentId: ID, operationId: "op-1" }] },
      { env: ENV, passcode: PASS, fetch: fn },
    );
    if (!r.ok) throw new Error(r.message);
    return r.docs[0];
  }
  const NONE = Symbol("no operation id sent");
  const done = { operation_id: "op-1", status: "completed" };

  it("uses the bank the fixtures assume", () => {
    expect(memoryStatus(ENV).bankId).toBe(BANK);
  });

  it("confirms a valid indexed document with no operation", async () => {
    expect(await check(good, NONE)).toEqual({ documentId: ID, state: "confirmed", memoryUnits: 2 });
  });

  it("confirms with a completed operation, or one Hindsight no longer knows", async () => {
    expect((await check(good, done))?.state).toBe("confirmed");
    expect((await check(good, undefined))?.state).toBe("confirmed"); // operation 404
    expect((await check(good, { operation_id: "op-1", status: "not_found" }))?.state).toBe(
      "confirmed",
    );
  });

  it.each([
    ["missing document", undefined],
    ["empty body", {}],
    ["array body", [good]],
    ["text body", "ok"],
    ["no id", { memory_unit_count: 2 }],
    ["another document's id", { ...good, id: "ga-evt-zzz" }],
    ["another bank", { ...good, bank_id: "someone-else" }],
    ["zero memories", { ...good, memory_unit_count: 0 }],
    ["negative count", { ...good, memory_unit_count: -1 }],
    ["count as text", { ...good, memory_unit_count: "2" }],
    ["fractional count", { ...good, memory_unit_count: 1.5 }],
    ["missing count", { id: ID, bank_id: BANK }],
  ])("does not confirm: %s", async (_n, doc) => {
    for (const op of [NONE, done]) {
      const r = await check(doc, op);
      expect(r).toEqual({ documentId: ID, state: "pending", memoryUnits: 0 });
    }
  });

  it.each([
    ["still queued", { operation_id: "op-1", status: "pending" }],
    ["still processing", { operation_id: "op-1", status: "processing" }],
    ["another operation's answer", { operation_id: "op-9", status: "completed" }],
    ["unknown status", { operation_id: "op-1", status: "done-ish" }],
    ["no status", { operation_id: "op-1" }],
    ["empty body", {}],
    ["array body", [done]],
  ])("does not confirm an indexed document while its operation is %s", async (_n, op) => {
    expect(await check(good, op)).toEqual({ documentId: ID, state: "pending", memoryUnits: 2 });
  });

  it.each([
    ["failed", "LLM quota", "LLM quota"],
    ["cancelled", null, "Indexing cancelled"],
  ])(
    "reports a %s operation as failed even if the document has memories",
    async (status, msg, shown) => {
      const r = await check(good, { operation_id: "op-1", status, error_message: msg });
      expect(r).toEqual({ documentId: ID, state: "failed", memoryUnits: 2, error: shown });
    },
  );
});

describe("recall + reflect advice contract", () => {
  const routes = (recommendation: string) => (c: Call) =>
    c.url.endsWith("/memories/recall")
      ? {
          json: {
            results: [
              {
                id: "m1",
                text: "Reviewer chose an exception for GA-1001",
                type: "experience",
                document_id: "ga-dec-dec-abc",
              },
            ],
          },
        }
      : {
          json: {
            text: "Earlier the reviewer granted an exception on the same database.",
            structured_output: { recommendation, rationale: "precedent" },
            based_on: {
              memories: [
                {
                  id: "m1",
                  text: "Reviewer chose an exception for GA-1001",
                  document_id: "ga-dec-dec-abc",
                },
              ],
            },
          },
        };

  it("calls recall and reflect with the memory tag and returns cited remote memories", async () => {
    const { fn, calls } = mockFetch(routes("temporary_exception"));
    const r = await remoteAdvice(adviceInput(false), { env: ENV, passcode: PASS, fetch: fn });
    const recall = calls.find((c) => c.url.endsWith("/memories/recall"));
    const reflect = calls.find((c) => c.url.endsWith("/reflect"));
    expect(recall?.body).toMatchObject({
      query: "Past decisions for prod-payments-db",
      tags: ["ghost-access"],
    });
    expect(reflect?.body).toMatchObject({
      include: { facts: {} },
      tags: ["ghost-access"],
      response_schema: { required: ["recommendation", "rationale"] },
    });
    expect((reflect?.body as { query: string }).query).toContain("Grant GA-1013");
    expect(r).toMatchObject({
      ok: true,
      recommendation: "temporary_exception",
      modelRecommendation: "temporary_exception",
      overriddenByHardExpiry: false,
      citations: [{ id: "m1", documentId: "ga-dec-dec-abc" }],
      recalled: [{ id: "m1", type: "experience" }],
    });
  });

  it("overrules the model when a hard expiry has passed", async () => {
    const { fn } = mockFetch(routes("temporary_exception"));
    const r = await remoteAdvice(adviceInput(true), { env: ENV, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({
      ok: true,
      modelRecommendation: "temporary_exception",
      recommendation: "recommend_removal",
      overriddenByHardExpiry: true,
    });
  });

  it("does not invent a recommendation when the model returns none", async () => {
    const { fn } = mockFetch((c) =>
      c.url.endsWith("/recall")
        ? { json: { results: [] } }
        : { json: { text: "I have no relevant memories." } },
    );
    const r = await remoteAdvice(adviceInput(false), { env: ENV, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({
      ok: true,
      recommendation: null,
      modelRecommendation: null,
      citations: [],
      recalled: [],
    });
  });
});

describe("input contract", () => {
  it("accepts real documents and rejects malformed ones", () => {
    expect(retainInputSchema.safeParse({ docs: docs().slice(0, 25) }).success).toBe(true);
    expect(retainInputSchema.safeParse({ docs: [] }).success).toBe(false);
    expect(retainInputSchema.safeParse({ docs: docs().slice(0, 26) }).success).toBe(false);
    const d = docs()[0];
    expect(retainInputSchema.safeParse({ docs: [{ ...d, documentId: "../../etc" }] }).success).toBe(
      false,
    );
    expect(checkInputSchema.safeParse({ docs: [{ documentId: "ga-evt-evt-0001" }] }).success).toBe(
      true,
    );
    expect(
      adviceInputSchema.safeParse({ ...adviceInput(true), baseline: "delete_everything" }).success,
    ).toBe(false);
  });
});

describe("key stored under the secret name `Hindsight` (alias)", () => {
  const ALIAS_KEY = "hs_alias_key_do_not_leak";
  const OFFICIAL = "https://api.hindsight.vectorize.io";
  const ALIAS_ENV = { Hindsight: ALIAS_KEY, GHOST_SYNC_PASSCODE: PASS };
  const ack = (c: Call) =>
    c.method === "PUT"
      ? { json: {} }
      : { json: { success: true, bank_id: "b", items_count: 1, async: true, operation_id: "op" } };
  const one = () => ({ docs: docs().slice(0, 1) });

  it("is used with the official address when the canonical key and address are absent", async () => {
    const { fn, calls } = mockFetch(ack);
    const r = await retainDocs(one(), { env: ALIAS_ENV, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({ ok: true });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.url.startsWith(`${OFFICIAL}/v1/default/banks/`)).toBe(true);
      expect(c.headers["Authorization"]).toBe(`Bearer ${ALIAS_KEY}`);
    }
    expect(memoryStatus(ALIAS_ENV)).toMatchObject({
      hindsightConfigured: true,
      guardConfigured: true,
      missing: [],
      keySource: "Hindsight",
      baseSource: "official_default",
      aliasBlocked: false,
    });
  });

  it.each([[`${OFFICIAL}/`], [OFFICIAL], ["HTTPS://API.HINDSIGHT.VECTORIZE.IO"], ["  "]])(
    "accepts HINDSIGHT_BASE_URL %j because it is the official address or blank",
    async (base) => {
      const { fn, calls } = mockFetch(ack);
      const env = { ...ALIAS_ENV, HINDSIGHT_BASE_URL: base };
      expect(await retainDocs(one(), { env, passcode: PASS, fetch: fn })).toMatchObject({
        ok: true,
      });
      expect(calls.every((c) => c.url.startsWith(`${OFFICIAL}/`))).toBe(true);
    },
  );

  it.each([
    ["https://hindsight.example.test"],
    ["http://api.hindsight.vectorize.io"],
    ["https://api.hindsight.vectorize.io.evil.test"],
    ["https://api.hindsight.vectorize.io/proxy"],
    ["https://evil.test/?x=https://api.hindsight.vectorize.io"],
    ["not a url"],
  ])("is never sent to custom address %j", async (base) => {
    const { fn } = mockFetch(ack);
    const env = { ...ALIAS_ENV, HINDSIGHT_BASE_URL: base };
    const r = await retainDocs(one(), { env, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({ ok: false, code: "not_configured" });
    expect(fn).not.toHaveBeenCalled();
    expect(memoryStatus(env)).toMatchObject({
      hindsightConfigured: false,
      missing: ["HINDSIGHT_API_KEY"],
      keySource: null,
      baseSource: null,
      aliasBlocked: true,
    });
    expect(JSON.stringify(r)).not.toContain(ALIAS_KEY);
  });

  it("is ignored when the canonical key exists", async () => {
    const { fn, calls } = mockFetch(ack);
    const env = { ...ENV, Hindsight: ALIAS_KEY };
    expect(await retainDocs(one(), { env, passcode: PASS, fetch: fn })).toMatchObject({ ok: true });
    for (const c of calls) {
      expect(c.url.startsWith("https://hindsight.example.test/")).toBe(true);
      expect(c.headers["Authorization"]).toBe(`Bearer ${KEY}`);
    }
    expect(JSON.stringify(calls)).not.toContain(ALIAS_KEY);
    expect(memoryStatus(env)).toMatchObject({
      keySource: "HINDSIGHT_API_KEY",
      baseSource: "custom",
    });
  });

  it("gives the canonical key no default address", async () => {
    const { fn } = mockFetch(ack);
    const env = { HINDSIGHT_API_KEY: KEY, Hindsight: ALIAS_KEY, GHOST_SYNC_PASSCODE: PASS };
    const r = await retainDocs(one(), { env, passcode: PASS, fetch: fn });
    expect(r).toMatchObject({ ok: false, code: "not_configured" });
    expect(fn).not.toHaveBeenCalled();
    expect(memoryStatus(env).missing).toEqual(["HINDSIGHT_BASE_URL"]);
  });

  it("does not match other spellings", () => {
    for (const name of ["hindsight", "HINDSIGHT", "Hindsight_API_KEY"]) {
      const s = memoryStatus({ [name]: ALIAS_KEY, GHOST_SYNC_PASSCODE: PASS });
      expect(s.hindsightConfigured).toBe(false);
    }
    expect(memoryStatus({ Hindsight: "   ", GHOST_SYNC_PASSCODE: PASS }).keySource).toBeNull();
  });

  it("keeps the passcode mandatory", async () => {
    const { fn } = mockFetch(ack);
    const noGuard = { Hindsight: ALIAS_KEY };
    const input = { docs: [{ documentId: "ga-evt-evt-0001" }] };
    expect(await retainDocs(one(), { env: noGuard, passcode: PASS, fetch: fn })).toMatchObject({
      ok: false,
      code: "guard_not_configured",
    });
    expect(memoryStatus(noGuard)).toMatchObject({
      hindsightConfigured: true,
      guardConfigured: false,
      missing: ["GHOST_SYNC_PASSCODE"],
    });
    const short = { ...ALIAS_ENV, GHOST_SYNC_PASSCODE: "short" };
    expect(await checkDocs(input, { env: short, passcode: "short", fetch: fn })).toMatchObject({
      ok: false,
      code: "guard_not_configured",
    });
    for (const passcode of [null, "", "wrong", ALIAS_KEY]) {
      for (const r of [
        await retainDocs(one(), { env: ALIAS_ENV, passcode, fetch: fn }),
        await checkDocs(input, { env: ALIAS_ENV, passcode, fetch: fn }),
        await remoteAdvice(adviceInput(false), { env: ALIAS_ENV, passcode, fetch: fn }),
      ]) {
        expect(r).toMatchObject({ ok: false, code: "unauthorized" });
      }
    }
    expect(fn).not.toHaveBeenCalled();
  });

  it("never appears in a status, a failure or a log line", async () => {
    const logged: unknown[] = [];
    const spies = (["error", "warn", "log", "info"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(...a)),
    );
    try {
      const outputs: unknown[] = [memoryStatus(ALIAS_ENV)];
      for (const status of [401, 403, 500]) {
        const { fn } = mockFetch(() => ({
          status,
          json: { detail: `bad token ${ALIAS_KEY}`, authorization: `Bearer ${ALIAS_KEY}` },
        }));
        const deps = { env: ALIAS_ENV, passcode: PASS, fetch: fn, retries: 0 };
        outputs.push(await retainDocs(one(), deps));
        outputs.push(await checkDocs({ docs: [{ documentId: "ga-evt-evt-0001" }] }, deps));
        outputs.push(await remoteAdvice(adviceInput(false), deps));
      }
      const thrower = vi.fn(async () => {
        throw new Error(`connect failed with Bearer ${ALIAS_KEY}`);
      });
      outputs.push(
        await retainDocs(one(), { env: ALIAS_ENV, passcode: PASS, fetch: thrower, retries: 0 }),
      );
      expect(outputs.length).toBe(11);
      expect(JSON.stringify(outputs)).not.toContain(ALIAS_KEY);
      expect(JSON.stringify(logged.map(String))).not.toContain(ALIAS_KEY);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("advice contract: what is kept from Recall and Reflect", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `m${i + 1}`,
      text: `memory ${i + 1}`,
      type: "experience",
      document_id: `ga-dec-dec-${String(i + 1).padStart(3, "0")}`,
    }));
  const routes = (c: Call) =>
    c.url.endsWith("/memories/recall")
      ? { json: { results: many(9) } }
      : {
          json: {
            text: "answer",
            structured_output: { recommendation: "temporary_exception", rationale: "r" },
            based_on: { memories: many(13) },
          },
        };

  it("keeps the first eight Recall results and the first twelve sources, nothing after", async () => {
    const { fn } = mockFetch(routes);
    const r = await remoteAdvice(adviceInput(false), { env: ENV, passcode: PASS, fetch: fn });
    if (!r.ok) throw new Error(r.message);
    expect(r.recalled.map((m) => m.documentId)).toEqual(many(8).map((m) => m.document_id));
    expect(r.recalled.some((m) => m.documentId === "ga-dec-dec-009")).toBe(false);
    expect(r.citations).toHaveLength(12);
    expect(r.citations.some((m) => m.documentId === "ga-dec-dec-013")).toBe(false);
  });

  it("past a hard expiry returns removal as final and keeps the model's action apart", async () => {
    const { fn } = mockFetch(routes);
    const r = await remoteAdvice(adviceInput(true), { env: ENV, passcode: PASS, fetch: fn });
    if (!r.ok) throw new Error(r.message);
    expect(r.recommendation).toBe("recommend_removal");
    expect(r.modelRecommendation).toBe("temporary_exception");
    expect(r.overriddenByHardExpiry).toBe(true);
  });
});
