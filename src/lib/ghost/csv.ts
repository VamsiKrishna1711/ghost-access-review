import { PRIVILEGES, type LedgerEvent, type Privilege } from "./types";

/**
 * CSV in and out for the pilot. Pure: no storage, no React, no network.
 * Reading is strict (a file with any bad row is rejected in full); writing is spreadsheet-safe.
 */

export const CSV_LIMITS = { maxChars: 512_000, maxRows: 1000, maxErrorsShown: 50 } as const;

export type SnapshotColumn = {
  name: string;
  required: boolean;
  format: string;
  example: string;
};

/** The exact headings of an access snapshot, in template order. */
export const SNAPSHOT_COLUMNS: readonly SnapshotColumn[] = [
  {
    name: "grant_id",
    required: true,
    format: "Stable id of this grant. 2–40 letters, digits, - or _. Unique in the file.",
    example: "GR-0001",
  },
  {
    name: "person_id",
    required: true,
    format: "Stable id of the person (employee id or login). Up to 40 characters.",
    example: "E-1042",
  },
  {
    name: "display_name",
    required: true,
    format: "Name shown to the reviewer. One name per person_id. Up to 80 characters.",
    example: "Meera Rao",
  },
  {
    name: "resource",
    required: true,
    format: "System, workspace or licence the access is on. Up to 80 characters.",
    example: "figma-design-org",
  },
  {
    name: "privilege",
    required: true,
    format: "One of: read, write, admin, owner.",
    example: "admin",
  },
  {
    name: "granted_on",
    required: true,
    format: "Date the access was given, YYYY-MM-DD. Not in the future.",
    example: "2025-01-15",
  },
  {
    name: "expires_on",
    required: false,
    format: "Date the access was meant to end, YYYY-MM-DD. Empty if none. Not before granted_on.",
    example: "2025-12-31",
  },
  {
    name: "last_used_on",
    required: false,
    format: "Last day it was used, YYYY-MM-DD. Empty if unknown. Between granted_on and today.",
    example: "2025-06-02",
  },
  {
    name: "monthly_seat_cost_inr",
    required: false,
    format:
      "Recurring monthly cost of this seat in rupees. Digits only, up to 2 decimals. Empty if unknown.",
    example: "1250.00",
  },
];

// ── Low-level CSV text ────────────────────────────────────────────────────
export type CsvTable =
  { ok: true; records: { row: number; cells: string[] }[] } | { ok: false; error: string };

/**
 * RFC 4180 reader: quoted fields, "" for a quote, commas and line breaks inside quotes,
 * CRLF or LF, optional UTF-8 BOM. Also accepts ; or tab when the heading line uses them.
 * `row` is the record's number as a spreadsheet shows it (headings are row 1).
 */
export function parseCsv(input: string): CsvTable {
  if (input.length > CSV_LIMITS.maxChars)
    return { ok: false, error: `File is larger than ${CSV_LIMITS.maxChars / 1000} kB.` };
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.includes("\u0000"))
    return { ok: false, error: "This is not a text CSV file (save as “CSV UTF-8”)." };
  const firstLine = text.slice(0, text.search(/\r|\n/) === -1 ? text.length : text.search(/\r|\n/));
  const delim =
    !firstLine.includes(",") && firstLine.includes(";")
      ? ";"
      : !firstLine.includes(",") && firstLine.includes("\t")
        ? "\t"
        : ",";

  const records: { row: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  let row = 1;
  const endCell = () => {
    cells.push(wasQuoted ? cell : cell.trim());
    cell = "";
    wasQuoted = false;
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c !== "")) records.push({ row, cells });
    cells = [];
    row++;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell.trim() === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      cell = "";
    } else if (ch === delim) endCell();
    else if (ch === "\n") endRecord();
    else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      endRecord();
    } else if (wasQuoted) {
      if (ch !== " ")
        return {
          ok: false,
          error: `Row ${row}: text after a closing quote. Quote the whole cell.`,
        };
    } else cell += ch;
    if (records.length > CSV_LIMITS.maxRows + 1)
      return {
        ok: false,
        error: `More than ${CSV_LIMITS.maxRows} data rows. Split the snapshot into smaller files.`,
      };
  }
  if (quoted) return { ok: false, error: `Row ${row}: a quoted cell is never closed.` };
  if (cell !== "" || cells.length > 0 || wasQuoted) endRecord();
  if (records.length > CSV_LIMITS.maxRows + 1)
    return {
      ok: false,
      error: `More than ${CSV_LIMITS.maxRows} data rows. Split the snapshot into smaller files.`,
    };
  return { ok: true, records };
}

/**
 * Writes CSV that is safe to open in a spreadsheet: every cell quoted, and text that a
 * spreadsheet would run as a formula (= + - @, tab, CR) is prefixed with an apostrophe.
 * Numbers passed as numbers are written bare. Starts with a BOM so Excel reads UTF-8.
 */
export function toCsv(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return `\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

// ── Access snapshot ───────────────────────────────────────────────────────
export type SnapshotRow = {
  row: number;
  grantId: string;
  personId: string;
  displayName: string;
  resource: string;
  privilege: Privilege;
  grantedOn: string;
  expiresOn?: string;
  lastUsedOn?: string;
  monthlySeatCostInr?: number;
};
export type RowError = { row: number; column: string | null; message: string };
export type SnapshotResult =
  | { ok: true; rows: SnapshotRow[]; ignoredColumns: string[] }
  | { ok: false; errors: RowError[]; totalErrors: number };

const isDay = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};
const DATE_HELP = "use YYYY-MM-DD, for example 2026-03-31";

/** Validates a whole snapshot against `today` (YYYY-MM-DD). All-or-nothing. */
export function readSnapshot(text: string, today: string): SnapshotResult {
  const errors: RowError[] = [];
  const fail = (row: number, column: string | null, message: string) =>
    errors.push({ row, column, message });
  const done = (): SnapshotResult => ({
    ok: false,
    errors: errors.slice(0, CSV_LIMITS.maxErrorsShown),
    totalErrors: errors.length,
  });

  const table = parseCsv(text);
  if (!table.ok) {
    fail(0, null, table.error);
    return done();
  }
  const [head, ...body] = table.records;
  if (!head) {
    fail(0, null, "The file is empty.");
    return done();
  }
  const names = head.cells.map((h) => h.toLowerCase().replace(/[\s-]+/g, "_"));
  const known = new Set(SNAPSHOT_COLUMNS.map((c) => c.name));
  const index = new Map<string, number>();
  names.forEach((n, i) => {
    if (!known.has(n)) return;
    if (index.has(n)) fail(head.row, n, `Heading "${n}" appears twice.`);
    else index.set(n, i);
  });
  for (const c of SNAPSHOT_COLUMNS)
    if (c.required && !index.has(c.name))
      fail(head.row, c.name, `Required heading "${c.name}" is missing.`);
  if (errors.length) return done();
  if (body.length === 0) {
    fail(0, null, "The file has headings but no data rows.");
    return done();
  }

  const rows: SnapshotRow[] = [];
  const seenGrant = new Map<string, number>();
  const seenPerson = new Map<string, { name: string; row: number }>();
  for (const rec of body) {
    const before = errors.length;
    if (rec.cells.length > names.length)
      fail(
        rec.row,
        null,
        `Has ${rec.cells.length} cells but there are ${names.length} headings. A value with a comma must be in "quotes".`,
      );
    const get = (name: string) => rec.cells[index.get(name) ?? -1] ?? "";
    const need = (name: string, max: number) => {
      const v = get(name);
      if (!v) fail(rec.row, name, "Required, but empty.");
      else if (v.length > max) fail(rec.row, name, `Longer than ${max} characters.`);
      return v;
    };

    const grantId = need("grant_id", 40);
    if (grantId && !/^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$/.test(grantId))
      fail(rec.row, "grant_id", `"${grantId}" must be 2–40 letters, digits, - or _.`);
    const dup = seenGrant.get(grantId.toLowerCase());
    if (grantId && dup !== undefined)
      fail(
        rec.row,
        "grant_id",
        `Duplicate of "${grantId}" on row ${dup}. Each grant needs its own id.`,
      );
    else if (grantId) seenGrant.set(grantId.toLowerCase(), rec.row);

    const personId = need("person_id", 40);
    const displayName = need("display_name", 80);
    const prior = seenPerson.get(personId);
    if (personId && displayName) {
      if (prior && prior.name !== displayName)
        fail(
          rec.row,
          "display_name",
          `person_id "${personId}" is "${prior.name}" on row ${prior.row} but "${displayName}" here.`,
        );
      else if (!prior) seenPerson.set(personId, { name: displayName, row: rec.row });
    }
    const resource = need("resource", 80);
    const privRaw = need("privilege", 20).toLowerCase();
    const privilege = (PRIVILEGES as readonly string[]).includes(privRaw)
      ? (privRaw as Privilege)
      : null;
    if (privRaw && !privilege)
      fail(rec.row, "privilege", `"${get("privilege")}" is not one of: ${PRIVILEGES.join(", ")}.`);

    const date = (name: string, required: boolean) => {
      const v = required ? need(name, 10) : get(name);
      if (!v) return undefined;
      if (!isDay(v)) {
        fail(rec.row, name, `"${v}" is not a valid date; ${DATE_HELP}.`);
        return undefined;
      }
      return v;
    };
    const grantedOn = date("granted_on", true);
    const expiresOn = date("expires_on", false);
    const lastUsedOn = date("last_used_on", false);
    if (grantedOn && grantedOn > today)
      fail(rec.row, "granted_on", `${grantedOn} is after the review date ${today}.`);
    if (grantedOn && expiresOn && expiresOn < grantedOn)
      fail(rec.row, "expires_on", `${expiresOn} is before granted_on ${grantedOn}.`);
    if (lastUsedOn && lastUsedOn > today)
      fail(rec.row, "last_used_on", `${lastUsedOn} is after the review date ${today}.`);
    if (grantedOn && lastUsedOn && lastUsedOn < grantedOn)
      fail(rec.row, "last_used_on", `${lastUsedOn} is before granted_on ${grantedOn}.`);

    const costRaw = get("monthly_seat_cost_inr");
    let cost: number | undefined;
    if (costRaw) {
      if (/^\d{1,8}(\.\d{1,2})?$/.test(costRaw)) cost = Number(costRaw);
      else
        fail(
          rec.row,
          "monthly_seat_cost_inr",
          `"${costRaw}" is not an amount. Digits only, no ₹ or commas, for example 1250 or 1250.50.`,
        );
    }

    if (errors.length === before && privilege && grantedOn) {
      const r: SnapshotRow = {
        row: rec.row,
        grantId,
        personId,
        displayName,
        resource,
        privilege,
        grantedOn,
      };
      if (expiresOn) r.expiresOn = expiresOn;
      if (lastUsedOn) r.lastUsedOn = lastUsedOn;
      if (cost !== undefined) r.monthlySeatCostInr = cost;
      rows.push(r);
    }
  }
  if (errors.length) return done();
  return {
    ok: true,
    rows,
    ignoredColumns: head.cells.filter((_, i) => !known.has(names[i] ?? "")),
  };
}

export const SNAPSHOT_ACTOR = "csv-snapshot";
export const NOT_IN_SNAPSHOT = "Not in snapshot";

/** One grant event per row, plus one use event when last_used_on is given. Ids are stable. */
export function snapshotToEvents(rows: readonly SnapshotRow[]): LedgerEvent[] {
  const events: LedgerEvent[] = [];
  for (const r of rows) {
    const payload: Extract<LedgerEvent, { type: "grant.created" }>["payload"] = {
      grantId: r.grantId,
      personId: r.personId,
      personName: r.displayName,
      team: NOT_IN_SNAPSHOT,
      resource: r.resource,
      privilege: r.privilege,
      reason: NOT_IN_SNAPSHOT,
    };
    if (r.expiresOn) payload.expiresAt = r.expiresOn;
    if (r.monthlySeatCostInr !== undefined) payload.monthlySeatCostInr = r.monthlySeatCostInr;
    events.push({
      id: `csv-g-${r.grantId}`,
      at: `${r.grantedOn}T00:00:00.000Z`,
      actor: SNAPSHOT_ACTOR,
      type: "grant.created",
      payload,
    });
    if (r.lastUsedOn)
      events.push({
        id: `csv-u-${r.grantId}`,
        at: `${r.lastUsedOn}T00:00:00.000Z`,
        actor: SNAPSHOT_ACTOR,
        type: "access.used",
        payload: { grantId: r.grantId },
      });
  }
  return events;
}

const shift = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The downloadable template: exact headings plus three invented example rows to replace. */
export function buildTemplateCsv(today: string): string {
  return toCsv([
    SNAPSHOT_COLUMNS.map((c) => c.name),
    [
      "EXAMPLE-001",
      "E-1042",
      "Rao, Meera",
      "figma-design-org",
      "admin",
      shift(today, -400),
      shift(today, -30),
      shift(today, -200),
      "1250.00",
    ],
    [
      "EXAMPLE-002",
      "E-1077",
      "Arjun Nair",
      "aws-prod-console",
      "owner",
      shift(today, -500),
      "",
      shift(today, -150),
      "",
    ],
    [
      "EXAMPLE-003",
      "E-1101",
      "Sana Iqbal",
      "notion-workspace",
      "read",
      shift(today, -60),
      shift(today, 300),
      shift(today, -2),
      "800",
    ],
  ]);
}
