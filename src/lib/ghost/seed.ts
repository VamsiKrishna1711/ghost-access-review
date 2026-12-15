import { addDays, toDay, type LedgerEvent, type Privilege } from "./types";

/**
 * Synthetic demo ledger. Every person, system and ticket here is invented.
 * Dates are offsets from the day the demo is first opened (or reset), so the
 * same scenarios — expired grant, lapsed exception, live exception — always exist.
 */
export function buildSeed(now: Date): LedgerEvent[] {
  const today = toDay(now);
  const events: LedgerEvent[] = [];
  let n = 0;
  const id = () => `evt-${String(++n).padStart(4, "0")}`;
  const at = (offset: number, hour = 9) =>
    `${addDays(today, offset)}T${String(hour).padStart(2, "0")}:00:00.000Z`;

  const grant = (
    offset: number,
    actor: string,
    p: {
      grantId: string;
      personId: string;
      personName: string;
      team: string;
      resource: string;
      privilege: Privilege;
      reason: string;
      expires?: number;
      project?: string;
    },
  ) => {
    const payload: Extract<LedgerEvent, { type: "grant.created" }>["payload"] = {
      grantId: p.grantId,
      personId: p.personId,
      personName: p.personName,
      team: p.team,
      resource: p.resource,
      privilege: p.privilege,
      reason: p.reason,
    };
    if (p.expires !== undefined) payload.expiresAt = addDays(today, p.expires);
    if (p.project) payload.project = p.project;
    events.push({ id: id(), at: at(offset), actor, type: "grant.created", payload });
  };
  const used = (offset: number, grantId: string) =>
    events.push({
      id: id(),
      at: at(offset, 14),
      actor: "access-log",
      type: "access.used",
      payload: { grantId },
    });
  const transfer = (offset: number, personId: string, fromTeam: string, toTeam: string) =>
    events.push({
      id: id(),
      at: at(offset, 10),
      actor: "hr-feed",
      type: "role.transferred",
      payload: { personId, fromTeam, toTeam },
    });
  const ended = (offset: number, project: string) =>
    events.push({
      id: id(),
      at: at(offset, 17),
      actor: "pmo-feed",
      type: "project.ended",
      payload: { project },
    });
  const exception = (
    offset: number,
    actor: string,
    grantId: string,
    until: number,
    rationale: string,
  ) =>
    events.push({
      id: id(),
      at: at(offset, 11),
      actor,
      type: "exception.granted",
      payload: { grantId, until: addDays(today, until), rationale },
    });

  // 1 · Expired grant — hard expiry.
  grant(-51, "j.okafor", {
    grantId: "GA-1001",
    personId: "P-204",
    personName: "Priya Raman",
    team: "Payments",
    resource: "prod-payments-db",
    privilege: "admin",
    reason: "Incident INC-2291 hotfix: needs direct write to reconcile ledger rows.",
    expires: -21,
  });
  used(-48, "GA-1001");

  // 2 · Role transfer on a billing console.
  grant(-210, "c.varga", {
    grantId: "GA-1002",
    personId: "P-117",
    personName: "Marcus Oyelaran",
    team: "Finance",
    resource: "aws-billing-console",
    privilege: "write",
    reason: "Monthly cost allocation and budget alerts for Finance.",
  });
  used(-44, "GA-1002");
  transfer(-40, "P-117", "Finance", "Product");

  // 3 · Project ended, owner rights left behind.
  grant(-160, "r.nwosu", {
    grantId: "GA-1003",
    personId: "P-311",
    personName: "Lena Fischer",
    team: "Platform",
    resource: "gcp-atlas-staging",
    privilege: "owner",
    reason: "Tech lead for the Atlas migration staging environment.",
    project: "Atlas migration",
  });
  used(-35, "GA-1003");
  grant(-150, "r.nwosu", {
    grantId: "GA-1014",
    personId: "P-560",
    personName: "Hannah Becker",
    team: "Contractors",
    resource: "vpn-contractor-gateway",
    privilege: "read",
    reason: "Contractor network access for the Atlas migration.",
    project: "Atlas migration",
  });
  used(-33, "GA-1014");
  ended(-30, "Atlas migration");

  // 4 · Exception that lapsed and was never renewed — hard expiry.
  grant(-300, "s.abara", {
    grantId: "GA-1004",
    personId: "P-088",
    personName: "Tomás Herrera",
    team: "Engineering",
    resource: "github-org-admin",
    privilege: "owner",
    reason: "Org owner during the monorepo consolidation.",
    expires: -65,
  });
  exception(-66, "s.abara", "GA-1004", -5, "Extended 60 days to finish CODEOWNERS clean-up.");
  used(-20, "GA-1004");

  // 5 · Live exception covering an expired grant — not actionable yet.
  grant(-100, "c.varga", {
    grantId: "GA-1005",
    personId: "P-402",
    personName: "Aiko Tanaka",
    team: "Finance",
    resource: "snowflake-finance-warehouse",
    privilege: "read",
    reason: "Year-end close reporting.",
    expires: -10,
  });
  exception(
    -11,
    "c.varga",
    "GA-1005",
    45,
    "External audit still open; read-only access needed until auditors sign off.",
  );
  used(-2, "GA-1005");

  // 6 · Transfer + dormant + super admin.
  grant(-400, "m.lindholm", {
    grantId: "GA-1006",
    personId: "P-029",
    personName: "Dev Patel",
    team: "IT",
    resource: "okta-super-admin",
    privilege: "admin",
    reason: "Identity platform on-call rotation.",
  });
  used(-130, "GA-1006");
  transfer(-70, "P-029", "IT", "Sales Engineering");

  // 7 · Project ended, write access to the ledger.
  grant(-95, "c.varga", {
    grantId: "GA-1007",
    personId: "P-233",
    personName: "Sara Lindqvist",
    team: "Internal Audit",
    resource: "netsuite-ledger",
    privilege: "write",
    reason: "Posting adjustments during the Q3 audit.",
    project: "Q3 audit",
  });
  used(-16, "GA-1007");
  ended(-12, "Q3 audit");

  // 8 · In date but about to expire.
  grant(-21, "j.okafor", {
    grantId: "GA-1008",
    personId: "P-345",
    personName: "Omar Haddad",
    team: "SRE",
    resource: "prod-k8s-cluster",
    privilege: "admin",
    reason: "Cluster upgrade window, change CHG-5512.",
    expires: 9,
  });
  used(-1, "GA-1008");

  // 9, 10 · Safe: in date, in use, same team.
  grant(-80, "j.okafor", {
    grantId: "GA-1009",
    personId: "P-411",
    personName: "Grace Mbeki",
    team: "SRE",
    resource: "datadog-dashboards",
    privilege: "read",
    reason: "On-call dashboards.",
    expires: 200,
  });
  used(-3, "GA-1009");
  grant(-240, "t.ruiz", {
    grantId: "GA-1010",
    personId: "P-472",
    personName: "Noah Williams",
    team: "Design",
    resource: "figma-workspace",
    privilege: "write",
    reason: "Product design files.",
  });
  used(-1, "GA-1010");

  // 11 · Same pattern as GA-1002 — shows a past decision shaping a new case.
  grant(-180, "c.varga", {
    grantId: "GA-1011",
    personId: "P-518",
    personName: "Yuki Sato",
    team: "Finance",
    resource: "aws-billing-console",
    privilege: "write",
    reason: "Cost allocation tags for Finance reporting.",
  });
  used(-18, "GA-1011");
  transfer(-15, "P-518", "Finance", "Data");

  // 12 · Dormant admin.
  grant(-320, "t.ruiz", {
    grantId: "GA-1012",
    personId: "P-590",
    personName: "Elena Popescu",
    team: "Revenue Ops",
    resource: "salesforce-prod",
    privilege: "admin",
    reason: "Territory model rebuild.",
  });
  used(-140, "GA-1012");

  // 13 · Same pattern as GA-1001 — proves memory cannot soften a hard expiry.
  grant(-33, "j.okafor", {
    grantId: "GA-1013",
    personId: "P-633",
    personName: "Ibrahim Khalil",
    team: "Payments",
    resource: "prod-payments-db",
    privilege: "admin",
    reason: "Incident INC-2340: replay failed settlement batch.",
    expires: -3,
  });
  used(-30, "GA-1013");

  return events;
}
