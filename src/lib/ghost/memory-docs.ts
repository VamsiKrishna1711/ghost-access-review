import type { AccessCase } from "./ledger";
import { DECISION_LABELS, type LedgerEvent } from "./types";

/** One Hindsight document per ledger event. The id is stable, so re-sending never duplicates. */
export type MemoryDoc = {
  documentId: string;
  kind: "event" | "decision";
  eventId: string;
  content: string;
  context: string;
  timestamp: string;
  tags: string[];
  metadata: Record<string, string>;
};

export const MEMORY_TAG = "ghost-access";

export function documentIdFor(e: Pick<LedgerEvent, "id" | "type">): string {
  return `ga-${e.type === "decision.recorded" ? "dec" : "evt"}-${e.id}`;
}

/** Maps a remote document id back to the local ledger event id, if it is one of ours. */
export function eventIdFromDocumentId(documentId: string | null | undefined): string | null {
  const m = /^ga-(?:dec|evt)-(.+)$/.exec(documentId ?? "");
  return m?.[1] ?? null;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export function buildMemoryDocs(
  events: readonly LedgerEvent[],
  cases: readonly AccessCase[],
): MemoryDoc[] {
  const byGrant = new Map(cases.map((c) => [c.grantId, c]));
  const describe = (grantId: string) => {
    const c = byGrant.get(grantId);
    return c
      ? `grant ${c.grantId} (${c.personName}, ${c.privilege} on ${c.resource})`
      : `grant ${grantId}`;
  };
  return events.map((e) => {
    const date = e.at.slice(0, 10);
    const tags = [MEMORY_TAG, `type:${e.type}`];
    const metadata: Record<string, string> = { event_id: e.id, event_type: e.type, actor: e.actor };
    let content: string;
    const tagGrant = (grantId: string) => {
      tags.push(`grant:${grantId}`);
      metadata["grant_id"] = grantId;
      const c = byGrant.get(grantId);
      if (c) {
        tags.push(`resource:${slug(c.resource)}`);
        metadata["resource"] = c.resource;
        metadata["privilege"] = c.privilege;
      }
    };
    switch (e.type) {
      case "grant.created": {
        const p = e.payload;
        tagGrant(p.grantId);
        content = `On ${date}, ${e.actor} granted ${p.personName} (${p.personId}, team ${p.team}) ${p.privilege} access to ${p.resource} as grant ${p.grantId}. Stated reason: ${p.reason} ${p.expiresAt ? `The grant expires on ${p.expiresAt}.` : "The grant has no expiry date."}${p.project ? ` It is tied to the project "${p.project}".` : ""}`;
        break;
      }
      case "role.transferred":
        metadata["person_id"] = e.payload.personId;
        content = `On ${date}, person ${e.payload.personId} transferred from team ${e.payload.fromTeam} to team ${e.payload.toTeam} (source: ${e.actor}).`;
        break;
      case "project.ended":
        metadata["project"] = e.payload.project;
        content = `On ${date}, the project "${e.payload.project}" ended (source: ${e.actor}). Grants tied to it are no longer justified by the project.`;
        break;
      case "access.used":
        tagGrant(e.payload.grantId);
        content = `On ${date}, ${describe(e.payload.grantId)} was used.`;
        break;
      case "exception.granted":
        tagGrant(e.payload.grantId);
        content = `On ${date}, ${e.actor} approved a temporary exception for ${describe(e.payload.grantId)} until ${e.payload.until}. Rationale: ${e.payload.rationale}`;
        break;
      case "decision.recorded": {
        const p = e.payload;
        tagGrant(p.grantId);
        tags.push(`decision:${p.decision}`);
        metadata["decision"] = p.decision;
        content = `Access review decision on ${date} by reviewer ${e.actor} for ${describe(p.grantId)}: ${DECISION_LABELS[p.decision].toUpperCase()}${p.exceptionUntil ? ` until ${p.exceptionUntil}` : ""}. Risk at the time: ${p.basis.riskLevel}; signals: ${p.basis.signals.join(", ") || "none"}; hard expiry passed: ${p.basis.hardExpiry ? "yes" : "no"}. The rule-only recommendation was ${DECISION_LABELS[p.basis.baseline]}. Reviewer rationale: ${p.rationale}`;
        break;
      }
      case "case.reopened":
        tagGrant(e.payload.grantId);
        content = `On ${date}, ${e.actor} reopened the review of ${describe(e.payload.grantId)}. Reason: ${e.payload.reason}`;
        break;
    }
    return {
      documentId: documentIdFor(e),
      kind: e.type === "decision.recorded" ? "decision" : "event",
      eventId: e.id,
      content,
      context:
        e.type === "decision.recorded"
          ? "Human access-review decision in Ghost Access"
          : "Access ledger evidence in Ghost Access",
      timestamp: e.at,
      tags,
      metadata,
    };
  });
}
