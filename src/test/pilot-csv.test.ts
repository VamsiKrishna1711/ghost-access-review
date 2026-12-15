import { describe, expect, it } from "vitest";

import {
  CSV_LIMITS,
  SNAPSHOT_COLUMNS,
  buildTemplateCsv,
  parseCsv,
  readSnapshot,
  snapshotToEvents,
  toCsv,
} from "@/lib/ghost/csv";
import { validateEvents } from "@/lib/ghost/ledger";

const TODAY = "2026-12-15";
const HEAD = SNAPSHOT_COLUMNS.map((c) => c.name).join(",");
const ROW = "G-01,E-1,Meera Rao,figma-org,admin,2025-01-10,2026-11-01,2026-05-01,1250.50";
const snap = (...rows: string[]) => readSnapshot([HEAD, ...rows].join("\n"), TODAY);
const cells = (text: string) => {
  const t = parseCsv(text);
  if (!t.ok) throw new Error(t.error);
  return t.records.map((r) => r.cells);
};
const problems = (...rows: string[]) => {
  const r = snap(...rows);
  if (r.ok) throw new Error("expected the snapshot to be rejected");
  return r.errors.map((e) => `${e.row}|${e.column ?? ""}|${e.message}`);
};

describe("CSV text reader", () => {
  it("reads quoted commas, doubled quotes, line breaks in quotes, CRLF and a BOM", () => {
    const text = '\uFEFFa,b,c\r\n"Rao, Meera","say ""hi""","line1\nline2"\r\n x , y ,z\r\n';
    expect(cells(text)).toEqual([
      ["a", "b", "c"],
      ["Rao, Meera", 'say "hi"', "line1\nline2"],
      ["x", "y", "z"],
    ]);
  });

  it("keeps spreadsheet row numbers across blank lines and multi-line cells", () => {
    const t = parseCsv('h\n\n"a\nb"\n\nc');
    expect(t.ok && t.records.map((r) => [r.row, r.cells[0]])).toEqual([
      [1, "h"],
      [3, "a\nb"],
      [5, "c"],
    ]);
  });

  it("accepts ; or tab when the heading row uses them, and a last row with no line break", () => {
    expect(cells("a;b\n1;2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(cells("a\tb\n1\t2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it.each([
    ["an unclosed quote", 'a,b\n"open,2\n', /never closed/],
    ["text after a closing quote", 'a,b\n"x"y,2\n', /Row 2: text after a closing quote/],
    ["binary content", "a,b\n1,\u0000\n", /not a text CSV/],
    ["too many characters", "a".repeat(CSV_LIMITS.maxChars + 1), /larger than/],
    [
      "too many rows",
      ["h", ...Array.from({ length: CSV_LIMITS.maxRows + 1 }, (_, i) => `r${i}`)].join("\n"),
      /More than 1000 data rows/,
    ],
  ])("rejects %s", (_n, text, pattern) => {
    const t = parseCsv(text);
    expect(t.ok).toBe(false);
    if (!t.ok) expect(t.error).toMatch(pattern);
  });

  it("accepts exactly the maximum number of rows", () => {
    const text = ["h", ...Array.from({ length: CSV_LIMITS.maxRows }, (_, i) => `r${i}`)].join("\n");
    const t = parseCsv(text);
    expect(t.ok && t.records.length).toBe(CSV_LIMITS.maxRows + 1);
  });
});

describe("spreadsheet-safe CSV writer", () => {
  it("quotes text, neutralises formulas, writes numbers bare, starts with a BOM", () => {
    const out = toCsv([
      ["name", "n"],
      ["=SUM(A1:A9)", 1250.5],
      ["+91 98", null],
      ["-5", undefined],
      ["@cmd", 0],
      ['say "hi", ok', Number.NaN],
      ["\tTab", 3],
    ]);
    expect(out.startsWith("\uFEFF")).toBe(true);
    expect(out.endsWith("\r\n")).toBe(true);
    expect(cells(out)).toEqual([
      ["name", "n"],
      ["'=SUM(A1:A9)", "1250.5"],
      ["'+91 98", ""],
      ["'-5", ""],
      ["'@cmd", "0"],
      ['say "hi", ok', ""],
      ["'\tTab", "3"],
    ]);
  });
});

describe("access snapshot", () => {
  it("the downloadable template has the exact headings and is itself a valid snapshot", () => {
    const template = buildTemplateCsv(TODAY);
    expect(template.startsWith("\uFEFF")).toBe(true);
    expect(cells(template)[0]).toEqual([
      "grant_id",
      "person_id",
      "display_name",
      "resource",
      "privilege",
      "granted_on",
      "expires_on",
      "last_used_on",
      "monthly_seat_cost_inr",
    ]);
    const r = readSnapshot(template, TODAY);
    expect(r.ok && r.rows.map((x) => x.grantId)).toEqual([
      "EXAMPLE-001",
      "EXAMPLE-002",
      "EXAMPLE-003",
    ]);
    expect(r.ok && r.rows[0]?.displayName).toBe("Rao, Meera");
    expect(r.ok && r.rows[1]?.monthlySeatCostInr).toBeUndefined();
  });

  it("reads a full row, optional blanks, mixed-case headings and privilege, and extra columns", () => {
    const r = readSnapshot(
      [
        "Grant ID,person_id,Display Name,resource,PRIVILEGE,granted_on,expires_on,last_used_on,monthly_seat_cost_inr,notes",
        'G-01,E-1,"Rao, Meera",figma-org,Admin,2025-01-10,2026-11-01,2026-05-01,1250.50,hello',
        "G-02,E-2,Arjun Nair,aws,read,2025-01-10,,,,",
      ].join("\r\n"),
      TODAY,
    );
    expect(r).toEqual({
      ok: true,
      ignoredColumns: ["notes"],
      rows: [
        {
          row: 2,
          grantId: "G-01",
          personId: "E-1",
          displayName: "Rao, Meera",
          resource: "figma-org",
          privilege: "admin",
          grantedOn: "2025-01-10",
          expiresOn: "2026-11-01",
          lastUsedOn: "2026-05-01",
          monthlySeatCostInr: 1250.5,
        },
        {
          row: 3,
          grantId: "G-02",
          personId: "E-2",
          displayName: "Arjun Nair",
          resource: "aws",
          privilege: "read",
          grantedOn: "2025-01-10",
        },
      ],
    });
  });

  it("turns rows into a valid ledger with stable event ids", () => {
    const r = snap(ROW, "G-02,E-2,Arjun Nair,aws,read,2025-01-10,,,");
    if (!r.ok) throw new Error("invalid");
    const events = snapshotToEvents(r.rows);
    expect(events.map((e) => e.id)).toEqual(["csv-g-G-01", "csv-u-G-01", "csv-g-G-02"]);
    expect(snapshotToEvents(r.rows)).toEqual(events);
    expect(validateEvents(events).ok).toBe(true);
    const g = events[0];
    expect(g?.type === "grant.created" && g.payload.monthlySeatCostInr).toBe(1250.5);
  });

  it.each([
    [
      "duplicate grant id",
      ["G-01,E-9,Other,x,read,2025-01-10,,,"],
      '3|grant_id|Duplicate of "G-01" on row 2',
    ],
    [
      "duplicate differing only in case",
      ["g-01,E-9,Other,x,read,2025-01-10,,,"],
      "3|grant_id|Duplicate",
    ],
    [
      "impossible date",
      ["G-02,E-2,A,x,read,2026-02-30,,,"],
      '3|granted_on|"2026-02-30" is not a valid date; use YYYY-MM-DD',
    ],
    [
      "day-first date",
      ["G-02,E-2,A,x,read,31/12/2025,,,"],
      '3|granted_on|"31/12/2025" is not a valid date',
    ],
    ["bad optional date", ["G-02,E-2,A,x,read,2025-01-10,2025-13-01,,"], "3|expires_on|"],
    [
      "grant date in the future",
      ["G-02,E-2,A,x,read,2026-12-16,,,"],
      "3|granted_on|2026-12-16 is after the review date 2026-12-15",
    ],
    [
      "expiry before grant",
      ["G-02,E-2,A,x,read,2025-01-10,2025-01-09,,"],
      "3|expires_on|2025-01-09 is before granted_on",
    ],
    [
      "last use in the future",
      ["G-02,E-2,A,x,read,2025-01-10,,2026-12-16,"],
      "3|last_used_on|2026-12-16 is after",
    ],
    [
      "last use before grant",
      ["G-02,E-2,A,x,read,2025-01-10,,2025-01-01,"],
      "3|last_used_on|2025-01-01 is before",
    ],
    [
      "missing required value",
      ["G-02,,A,x,read,2025-01-10,,,"],
      "3|person_id|Required, but empty.",
    ],
    ["missing grant date", ["G-02,E-2,A,x,read,,,,"], "3|granted_on|Required, but empty."],
    [
      "unknown privilege",
      ["G-02,E-2,A,x,superuser,2025-01-10,,,"],
      '3|privilege|"superuser" is not one of: read, write, admin, owner.',
    ],
    ["bad grant id", ["G 02!,E-2,A,x,read,2025-01-10,,,"], "3|grant_id|"],
    ["one-character grant id", ["G,E-2,A,x,read,2025-01-10,,,"], "3|grant_id|"],
    ["cost with symbol", ["G-02,E-2,A,x,read,2025-01-10,,,₹1250"], "3|monthly_seat_cost_inr|"],
    [
      "cost with thousands comma",
      ['G-02,E-2,A,x,read,2025-01-10,,,"1,250"'],
      "3|monthly_seat_cost_inr|",
    ],
    ["negative cost", ["G-02,E-2,A,x,read,2025-01-10,,,-5"], "3|monthly_seat_cost_inr|"],
    ["cost with 3 decimals", ["G-02,E-2,A,x,read,2025-01-10,,,1.234"], "3|monthly_seat_cost_inr|"],
    [
      "one person, two names",
      ["G-02,E-1,M. Rao,x,read,2025-01-10,,,"],
      '3|display_name|person_id "E-1" is "Meera Rao" on row 2 but "M. Rao" here.',
    ],
    [
      "unquoted comma shifting cells",
      ["G-02,E-2,Rao, Meera,x,read,2025-01-10,,,"],
      "3||Has 10 cells but there are 9 headings",
    ],
    [
      "over-long name",
      [`G-02,E-2,${"n".repeat(81)},x,read,2025-01-10,,,`],
      "3|display_name|Longer than 80 characters.",
    ],
  ])("rejects the whole file for: %s", (_n, rows, expected) => {
    const found = problems(ROW, ...rows);
    expect(found.some((p) => p.startsWith(expected))).toBe(true);
    expect(snap(ROW).ok).toBe(true); // the first row alone is fine
  });

  it("reports every bad row, with a total, and caps what it lists", () => {
    const bad = Array.from({ length: 60 }, (_, i) => `B-${i + 10},E-${i},N${i},x,read,nope,,,`);
    const r = snap(...bad);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.totalErrors).toBe(60);
    expect(r.errors).toHaveLength(CSV_LIMITS.maxErrorsShown);
    expect(r.errors[0]?.row).toBe(2);
  });

  it.each([
    ["empty file", "", "The file is empty."],
    ["headings only", HEAD, "The file has headings but no data rows."],
    [
      "missing heading",
      `${HEAD.replace(",granted_on", "")}\n${ROW}`,
      'Required heading "granted_on" is missing.',
    ],
    ["repeated heading", `${HEAD},grant_id\n${ROW},x`, 'Heading "grant_id" appears twice.'],
    ["not a snapshot", "foo,bar\n1,2", 'Required heading "grant_id" is missing.'],
  ])("rejects: %s", (_n, text, message) => {
    const r = readSnapshot(text, TODAY);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.message)).toContain(message);
  });

  it("allows a zero cost and a grant made on the review date", () => {
    const r = snap("G-02,E-2,A,x,read,2026-12-15,,2026-12-15,0");
    expect(r.ok && r.rows[0]?.monthlySeatCostInr).toBe(0);
  });
});
