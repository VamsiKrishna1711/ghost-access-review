import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { appendEvent, getLedger, eventTime, type Workspace } from "@/lib/ghost/store";
import {
  EVENT_LABELS,
  PRIVILEGES,
  addDays,
  toDay,
  type EventType,
  type LedgerEvent,
  type Privilege,
} from "@/lib/ghost/types";

import { Field } from "./bits";

type ManualType = Exclude<EventType, "decision.recorded" | "case.reopened">;
const TYPES: ManualType[] = [
  "grant.created",
  "role.transferred",
  "project.ended",
  "access.used",
  "exception.granted",
];
const HELP: Record<ManualType, string> = {
  "grant.created": "Someone was given access.",
  "role.transferred": "A person moved to another team.",
  "project.ended": "A project that justified grants is over.",
  "access.used": "A grant was actually used.",
  "exception.granted": "A dated exception was approved.",
};

export function AddEventDialog({
  open,
  onOpenChange,
  ws,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  ws: Workspace;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-xl gap-0 overflow-y-auto border-[3px] border-foreground p-0 shadow-brut sm:rounded-none">
        {open ? <AddEventForm ws={ws} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AddEventForm({ ws, onDone }: { ws: Workspace; onDone: () => void }) {
  const today = toDay(ws.now);
  const [type, setType] = useState<ManualType>("grant.created");
  const [errors, setErrors] = useState<string[]>([]);
  const people = useMemo(() => {
    const m = new Map<string, { name: string; team: string }>();
    for (const c of ws.cases) m.set(c.personId, { name: c.personName, team: c.currentTeam });
    return [...m.entries()];
  }, [ws.cases]);
  const projects = useMemo(
    () => [
      ...new Set(
        ws.cases.filter((c) => c.project && !c.projectEndedAt).map((c) => c.project ?? ""),
      ),
    ],
    [ws.cases],
  );
  const nextGrant = useMemo(() => {
    const nums = ws.cases.map((c) => Number(/(\d+)$/.exec(c.grantId)?.[1] ?? 0));
    return `GA-${Math.max(1000, ...nums) + 1}`;
  }, [ws.cases]);

  const [f, setF] = useState({
    actor: ws.state.reviewer,
    grantId: nextGrant,
    personId: "",
    personName: "",
    team: "",
    resource: "",
    privilege: "read" as Privilege,
    reason: "",
    expiresAt: "",
    project: "",
    targetGrant: ws.cases[0]?.grantId ?? "",
    targetPerson: people[0]?.[0] ?? "",
    toTeam: "",
    endedProject: projects[0] ?? "",
    until: addDays(today, 30),
    rationale: "",
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const text = (k: keyof typeof f, placeholder = "") => (
    <input
      className="gfield"
      value={String(f[k])}
      placeholder={placeholder}
      onChange={(e) => set(k, e.target.value as never)}
    />
  );

  const submit = () => {
    const at = eventTime(getLedger(), ws.now);
    const actor = f.actor.trim() || ws.state.reviewer;
    let draft: Omit<LedgerEvent, "id">;
    switch (type) {
      case "grant.created": {
        const payload: Extract<LedgerEvent, { type: "grant.created" }>["payload"] = {
          grantId: f.grantId.trim(),
          personId: f.personId.trim(),
          personName: f.personName.trim(),
          team: f.team.trim(),
          resource: f.resource.trim(),
          privilege: f.privilege,
          reason: f.reason.trim(),
        };
        if (f.expiresAt) payload.expiresAt = f.expiresAt;
        if (f.project.trim()) payload.project = f.project.trim();
        draft = { type, at, actor, payload };
        break;
      }
      case "role.transferred": {
        const from = people.find(([id]) => id === f.targetPerson)?.[1].team ?? "";
        draft = {
          type,
          at,
          actor,
          payload: { personId: f.targetPerson, fromTeam: from, toTeam: f.toTeam.trim() },
        };
        break;
      }
      case "project.ended":
        draft = { type, at, actor, payload: { project: f.endedProject } };
        break;
      case "access.used":
        draft = { type, at, actor, payload: { grantId: f.targetGrant } };
        break;
      case "exception.granted":
        draft = {
          type,
          at,
          actor,
          payload: { grantId: f.targetGrant, until: f.until, rationale: f.rationale.trim() },
        };
        break;
    }
    const res = appendEvent(draft);
    if (!res.ok) return setErrors(res.errors);
    toast.success(`${EVENT_LABELS[type]} added`, {
      description: `Stored as ${res.event.id}. Risk was recalculated.`,
    });
    onDone();
  };

  const grantSelect = (
    <Field label="Grant">
      <select
        className="gfield"
        value={f.targetGrant}
        onChange={(e) => set("targetGrant", e.target.value)}
      >
        {ws.cases.map((c) => (
          <option key={c.grantId} value={c.grantId}>
            {c.grantId} — {c.personName} · {c.resource}
          </option>
        ))}
      </select>
    </Field>
  );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <header className="border-b-[3px] border-foreground bg-foreground p-5 pr-12 text-background">
        <p className="label-mono">Ledger · dated {today}</p>
        <DialogTitle className="mt-1 text-3xl font-black uppercase tracking-tighter">
          Add event
        </DialogTitle>
        <DialogDescription className="mt-1 text-sm text-background">
          Events are appended, never edited. The queue is rebuilt from the full log.
        </DialogDescription>
      </header>
      <div className="space-y-4 p-5">
        <Field label="Event type" hint={HELP[type]}>
          <select
            className="gfield"
            value={type}
            onChange={(e) => {
              setType(e.target.value as ManualType);
              setErrors([]);
            }}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {EVENT_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>

        {type === "grant.created" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Grant id">{text("grantId")}</Field>
            <Field label="Person id">{text("personId", "P-700")}</Field>
            <Field label="Person name">{text("personName", "Full name")}</Field>
            <Field label="Team">{text("team", "Team at grant time")}</Field>
            <Field label="Resource">{text("resource", "system-or-resource")}</Field>
            <Field label="Privilege">
              <select
                className="gfield"
                value={f.privilege}
                onChange={(e) => set("privilege", e.target.value as Privilege)}
              >
                {PRIVILEGES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reason">{text("reason", "Why access was needed")}</Field>
            </div>
            <Field label="Expires on (optional)">
              <input
                type="date"
                className="gfield"
                value={f.expiresAt}
                onChange={(e) => set("expiresAt", e.target.value)}
              />
            </Field>
            <Field label="Project (optional)">{text("project", "Project name")}</Field>
          </div>
        ) : null}

        {type === "role.transferred" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Person">
              <select
                className="gfield"
                value={f.targetPerson}
                onChange={(e) => set("targetPerson", e.target.value)}
              >
                {people.map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.name} ({id}) · {p.team}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="New team">{text("toTeam", "Team they moved to")}</Field>
          </div>
        ) : null}

        {type === "project.ended" ? (
          projects.length ? (
            <Field label="Project">
              <select
                className="gfield"
                value={f.endedProject}
                onChange={(e) => set("endedProject", e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p className="border-2 border-foreground p-3 text-sm">
              No running project has grants tied to it. Add a grant with a project first.
            </p>
          )
        ) : null}

        {type === "access.used" ? grantSelect : null}

        {type === "exception.granted" ? (
          <div className="space-y-4">
            {grantSelect}
            <Field label="Exception ends on" hint={`Must be after ${today}.`}>
              <input
                type="date"
                className="gfield"
                value={f.until}
                min={addDays(today, 1)}
                onChange={(e) => set("until", e.target.value)}
              />
            </Field>
            <Field label="Rationale">{text("rationale", "Why the exception was approved")}</Field>
          </div>
        ) : null}

        <Field label="Recorded by">{text("actor")}</Field>

        {errors.length ? (
          <ul role="alert" className="border-[3px] border-foreground p-2.5 text-sm font-semibold">
            {errors.map((e) => (
              <li key={e}>✕ {e}</li>
            ))}
          </ul>
        ) : null}

        <div className="flex flex-wrap gap-3 pt-1">
          <button
            type="submit"
            className="gbtn gbtn-primary"
            disabled={type === "project.ended" && projects.length === 0}
          >
            Add to ledger
          </button>
          <button type="button" className="gbtn" onClick={onDone}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
