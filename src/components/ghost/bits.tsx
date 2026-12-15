import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { DocSync } from "@/lib/ghost/store";
import {
  DECISION_LABELS,
  type LedgerEvent,
  type Recommendation,
  type RiskLevel,
} from "@/lib/ghost/types";

const RISK_STYLE: Record<RiskLevel, string> = {
  critical: "bg-foreground text-background border-foreground",
  high: "hatch text-foreground border-foreground [&>span]:bg-background [&>span]:px-1",
  medium: "bg-background text-foreground border-foreground border-[3px]",
  low: "bg-background text-foreground border-foreground border-dashed",
  safe: "bg-background text-muted-foreground border-muted-foreground border-dotted",
};

/** Monochrome risk badge: fill, hatch and border weight carry the level, not colour. */
export function RiskBadge({ level, className }: { level: RiskLevel; className?: string }) {
  return (
    <span
      className={cn(
        "label-mono inline-flex h-6 min-w-[4.75rem] items-center justify-center border-2 px-1.5 font-semibold",
        RISK_STYLE[level],
        className,
      )}
    >
      <span>{level}</span>
    </span>
  );
}

export function Tag({
  children,
  solid,
  className,
}: {
  children: ReactNode;
  solid?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "label-mono inline-flex items-center border-2 border-foreground px-1.5 py-0.5",
        solid ? "bg-foreground text-background" : "bg-background text-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Where a piece of evidence lives: only in this browser, on its way, or confirmed in Hindsight. */
export function SyncBadge({ sync }: { sync: DocSync | null | undefined }) {
  if (!sync) return <Tag className="border-dashed">Local only</Tag>;
  if (sync.status === "confirmed") return <Tag solid>Remote ✓ confirmed</Tag>;
  if (sync.status === "pending")
    return (
      <Tag className="hatch [&]:text-foreground">
        <span className="bg-background px-1">Indexing…</span>
      </Tag>
    );
  return <Tag className="border-[3px]">Sync error</Tag>;
}

export function RecLabel({ rec }: { rec: Recommendation }) {
  return <span className="font-extrabold uppercase tracking-tight">{DECISION_LABELS[rec]}</span>;
}

export function SectionTitle({
  index,
  children,
  aside,
}: {
  index: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3 border-b-[3px] border-foreground pb-1.5">
      <h3 className="flex items-baseline gap-2 text-lg font-black uppercase tracking-tight">
        <span className="label-mono">{index}</span>
        {children}
      </h3>
      {aside}
    </div>
  );
}

export function describeEvent(e: LedgerEvent): string {
  switch (e.type) {
    case "grant.created":
      return `${e.payload.personName} granted ${e.payload.privilege} on ${e.payload.resource}${e.payload.expiresAt ? `, expires ${e.payload.expiresAt}` : ", no expiry"}. “${e.payload.reason}”`;
    case "role.transferred":
      return `${e.payload.personId} moved from ${e.payload.fromTeam} to ${e.payload.toTeam}.`;
    case "project.ended":
      return `Project “${e.payload.project}” ended.`;
    case "access.used":
      return `Grant ${e.payload.grantId} was used.`;
    case "exception.granted":
      return `Exception for ${e.payload.grantId} until ${e.payload.until}. “${e.payload.rationale}”`;
    case "decision.recorded":
      return `${DECISION_LABELS[e.payload.decision]}${e.payload.exceptionUntil ? ` until ${e.payload.exceptionUntil}` : ""} for ${e.payload.grantId}. “${e.payload.rationale}”`;
    case "case.reopened":
      return `Review of ${e.payload.grantId} reopened. “${e.payload.reason}”`;
  }
}

export const fmtDay = (iso: string) => iso.slice(0, 10);
export const fmtStamp = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="label-mono mb-1 block font-semibold">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-muted-foreground">{hint}</span> : null}
    </label>
  );
}
