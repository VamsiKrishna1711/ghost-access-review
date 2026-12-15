import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";

import { GhostMark } from "./Logo";
import type { SceneNode } from "./GhostScene";

const GhostScene = lazy(() => import("./GhostScene"));

class SceneBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function hasWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

function StaticGhost({
  nodes,
  onSelect,
  note,
}: {
  nodes: SceneNode[];
  onSelect: (id: string) => void;
  note: string;
}) {
  return (
    <div
      className="scene-floor absolute inset-0 flex flex-col items-center justify-center gap-5 p-6 text-background"
      data-testid="ghost-fallback"
    >
      <GhostMark
        className="h-40 w-40 text-background sm:h-56 sm:w-56"
        eyes="var(--color-foreground)"
      />
      <p className="label-mono bg-foreground px-2 py-1 text-center">{note}</p>
      <ul className="flex max-w-xl flex-wrap justify-center gap-2">
        {nodes.map((n) => (
          <li key={n.grantId}>
            <button
              type="button"
              className="gbtn gbtn-sm gbtn-invert"
              onClick={() => onSelect(n.grantId)}
            >
              {n.grantId} · {n.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GhostStage({
  nodes,
  onSelect,
}: {
  nodes: SceneNode[];
  onSelect: (id: string) => void;
}) {
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reset, setReset] = useState(0);
  const [ready, setReady] = useState(false);
  const labels = useRef(new Map<string, HTMLElement>());
  const lines = useRef(new Map<string, SVGLineElement>());
  const overlay = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setWebgl(hasWebGL());
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const still = reduced || paused;
  const fallback = (
    <StaticGhost
      nodes={nodes}
      onSelect={onSelect}
      note="3D view unavailable here — static view, same cases"
    />
  );

  return (
    <div
      className="relative isolate h-[400px] overflow-hidden border-[3px] border-foreground bg-foreground shadow-brut sm:h-[480px] lg:h-full lg:min-h-[560px]"
      data-scene-ready={ready ? "true" : undefined}
    >
      {webgl === null ? (
        <div className="scene-floor absolute inset-0" aria-hidden="true" />
      ) : webgl ? (
        <SceneBoundary fallback={fallback}>
          <Suspense fallback={<div className="scene-floor absolute inset-0" aria-hidden="true" />}>
            <GhostScene
              nodes={nodes}
              onSelect={onSelect}
              still={still}
              resetSignal={reset}
              onReady={() => setReady(true)}
              labels={labels}
              lines={lines}
              overlay={overlay}
            />
          </Suspense>
        </SceneBoundary>
      ) : (
        fallback
      )}

      {webgl ? (
        <div ref={overlay} className="pointer-events-none absolute inset-0 z-10">
          <svg className="absolute inset-0 size-full text-background" aria-hidden="true">
            {nodes.map((n) => (
              <line
                key={n.grantId}
                ref={(el) => {
                  if (el) lines.current.set(n.grantId, el);
                  else lines.current.delete(n.grantId);
                }}
                stroke="currentColor"
                strokeWidth={1.5}
                strokeDasharray={n.level === "critical" || n.level === "high" ? undefined : "5 4"}
                style={{ visibility: "hidden" }}
              />
            ))}
          </svg>
          {/* Fixed rails inside safe bounds: clear of the caption above and the controls below. */}
          {(["left", "right"] as const).map((side) => (
            <ul
              key={side}
              className={`absolute bottom-16 top-14 flex flex-col justify-evenly gap-1 ${side === "left" ? "left-2 items-start sm:left-3" : "right-2 items-end sm:right-3"}`}
            >
              {nodes
                .filter((_, i) => (i % 2 === 0) === (side === "left"))
                .map((n) => {
                  const filled = n.level === "critical" || n.level === "high";
                  return (
                    <li key={n.grantId}>
                      <button
                        type="button"
                        data-side={side}
                        ref={(el) => {
                          if (el) labels.current.set(n.grantId, el);
                          else labels.current.delete(n.grantId);
                        }}
                        onClick={() => onSelect(n.grantId)}
                        aria-label={`Open case ${n.grantId}: ${n.label}, ${n.level} risk`}
                        className={`group label-mono pointer-events-auto relative block cursor-pointer whitespace-nowrap border-2 border-background px-1.5 py-1.5 font-semibold hover:z-10 focus-visible:z-10 focus-visible:outline-background ${
                          filled ? "bg-background text-foreground" : "bg-foreground text-background"
                        }`}
                      >
                        {n.grantId}
                        <span
                          className={`absolute top-1/2 hidden max-w-[11rem] -translate-y-1/2 truncate border-2 border-background bg-foreground px-1.5 py-1.5 text-background group-hover:block group-focus-visible:block sm:max-w-xs ${
                            side === "left" ? "left-full ml-1.5" : "right-full mr-1.5"
                          }`}
                        >
                          {n.label} · {n.level}
                        </span>
                      </button>
                    </li>
                  );
                })}
            </ul>
          ))}
        </div>
      ) : null}

      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-3">
        <p className="label-mono bg-foreground px-1.5 py-1 text-background">
          {nodes.length} access node{nodes.length === 1 ? "" : "s"} · click one to open its case
        </p>
        {webgl ? (
          <p className="label-mono hidden bg-foreground px-1.5 py-1 text-background sm:block">
            Drag to rotate
          </p>
        ) : null}
      </div>
      {webgl ? (
        <div className="absolute bottom-3 right-3 z-20 flex gap-2">
          {!reduced ? (
            <button
              type="button"
              className="gbtn gbtn-sm gbtn-invert"
              onClick={() => setPaused((p) => !p)}
              aria-pressed={paused}
            >
              {paused ? "Play motion" : "Pause motion"}
            </button>
          ) : null}
          <button
            type="button"
            className="gbtn gbtn-sm gbtn-invert"
            onClick={() => setReset((n) => n + 1)}
          >
            Reset view
          </button>
        </div>
      ) : null}
      {reduced && webgl ? (
        <p className="label-mono absolute bottom-3 left-3 z-20 bg-foreground px-1.5 py-1 text-background">
          Reduced motion: still
        </p>
      ) : null}
    </div>
  );
}
