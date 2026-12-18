import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";

import { GhostMark } from "./Logo";
import type { SceneNode } from "./GhostScene";

const GhostScene = lazy(() => import("./GhostScene"));

class SceneBoundary extends Component<
  { onFail: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Asked only after the reviewer chooses 3D; the default view never touches WebGL. */
function hasWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

type StageProps = {
  nodes: SceneNode[];
  onSelect: (id: string) => void;
  /** True while a drawer or dialog covers the page: the 3D view stops drawing. */
  suspended?: boolean;
};

const FRAME =
  "relative isolate overflow-hidden border-[3px] border-foreground bg-foreground text-background shadow-brut";
const filledLevel = (n: SceneNode) => n.level === "critical" || n.level === "high";
const caption = (n: number) => `${n} access node${n === 1 ? "" : "s"} · click one to open its case`;

// Floor lines in a 100 x 100 box: rows bunch up towards the horizon, columns fan out from it.
const HORIZON = 50;
const FLOOR_ROWS = [0, 0.035, 0.085, 0.15, 0.24, 0.36, 0.52, 0.73, 1].map(
  (t) => HORIZON + (100 - HORIZON) * t,
);
const FLOOR_COLS = Array.from({ length: 23 }, (_, i) => i - 11);

/** Drawn once as plain SVG: nothing here moves, repaints or needs a graphics card. */
function PerspectiveFloor() {
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="absolute inset-0 -z-10 size-full"
      aria-hidden="true"
    >
      <g stroke="currentColor" strokeWidth={1} strokeOpacity={0.45}>
        {FLOOR_ROWS.map((y) => (
          <line key={`r${y}`} x1={0} x2={100} y1={y} y2={y} vectorEffect="non-scaling-stroke" />
        ))}
        {FLOOR_COLS.map((i) => (
          <line
            key={`c${i}`}
            x1={50 + i * 4.5}
            y1={HORIZON}
            x2={50 + i * 26}
            y2={100}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
    </svg>
  );
}

/** The default view: a still picture and ordinary buttons. */
function StaticStage({
  nodes,
  onSelect,
  note,
  onEnable3d,
}: StageProps & { note: string | null; onEnable3d: () => void }) {
  return (
    <div
      className={`${FRAME} flex min-h-[400px] flex-col sm:min-h-[480px] lg:h-full lg:min-h-[560px]`}
      data-testid="ghost-static"
    >
      <PerspectiveFloor />
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 p-3">
        <p className="label-mono justify-self-start bg-foreground px-1.5 py-1">
          {caption(nodes.length)}
        </p>
        <button type="button" className="gbtn gbtn-sm gbtn-invert" onClick={onEnable3d}>
          Enable 3D
        </button>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-4">
        <div className="relative">
          <GhostMark
            className="absolute left-2.5 top-2.5 h-36 w-36 text-muted-foreground sm:h-52 sm:w-52"
            eyes="transparent"
          />
          <GhostMark
            className="relative h-36 w-36 text-background sm:h-52 sm:w-52"
            eyes="var(--color-foreground)"
          />
        </div>
        <div className="h-2 w-32 bg-background/35 sm:w-44" aria-hidden="true" />
        {note ? (
          <p className="label-mono bg-foreground px-2 py-1 text-center" role="status">
            {note}
          </p>
        ) : null}
      </div>
      {nodes.length > 0 ? (
        <ul className="grid grid-cols-1 gap-2 bg-foreground p-3 min-[420px]:grid-cols-2 xl:grid-cols-3">
          {nodes.map((n) => (
            <li key={n.grantId} className="min-w-0">
              <button
                type="button"
                onClick={() => onSelect(n.grantId)}
                aria-label={`Open case ${n.grantId}: ${n.label}, ${n.level} risk`}
                className={`label-mono flex w-full min-w-0 cursor-pointer items-center gap-2 border-2 border-background px-2 py-2.5 text-left font-semibold focus-visible:outline-background ${
                  filledLevel(n)
                    ? "bg-background text-foreground hover:underline"
                    : "bg-foreground text-background hover:bg-background hover:text-foreground"
                }`}
              >
                <span className="shrink-0">{n.grantId}</span>
                <span className="min-w-0 truncate font-normal">{n.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Mounted only after "Enable 3D"; leaving it unmounts the canvas and frees the graphics context. */
function InteractiveStage({
  nodes,
  onSelect,
  suspended,
  onUse2d,
  onFail,
}: StageProps & { onUse2d: () => void; onFail: () => void }) {
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reset, setReset] = useState(0);
  const [ready, setReady] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const [tabShown, setTabShown] = useState(true);
  const frame = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const lines = useRef(new Map<string, SVGLineElement>());
  const overlay = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onMotion = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onMotion);
    const onTab = () => setTabShown(document.visibilityState === "visible");
    onTab();
    document.addEventListener("visibilitychange", onTab);
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? true));
    if (frame.current) io.observe(frame.current);
    return () => {
      mq.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", onTab);
      io.disconnect();
    };
  }, []);

  const still = reduced || paused;
  // Nothing is drawn at all while the scene cannot be seen.
  const idle = Boolean(suspended) || !onScreen || !tabShown;

  return (
    <div
      ref={frame}
      className={`${FRAME} h-[400px] sm:h-[480px] lg:h-full lg:min-h-[560px]`}
      data-scene-ready={ready ? "true" : undefined}
      data-scene-idle={idle ? "true" : undefined}
    >
      <SceneBoundary onFail={onFail}>
        <Suspense fallback={<div className="scene-floor absolute inset-0" aria-hidden="true" />}>
          <GhostScene
            nodes={nodes}
            onSelect={onSelect}
            still={still}
            idle={idle}
            resetSignal={reset}
            onReady={() => setReady(true)}
            labels={labels}
            lines={lines}
            overlay={overlay}
          />
        </Suspense>
      </SceneBoundary>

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
              strokeDasharray={filledLevel(n) ? undefined : "5 4"}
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
                const filled = filledLevel(n);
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

      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-3">
        <p className="label-mono bg-foreground px-1.5 py-1 text-background">
          {caption(nodes.length)}
        </p>
        <p className="label-mono hidden bg-foreground px-1.5 py-1 text-background sm:block">
          Drag to rotate
        </p>
      </div>
      <div className="absolute bottom-3 right-3 z-20 flex flex-wrap justify-end gap-2">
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
        <button type="button" className="gbtn gbtn-sm gbtn-invert" onClick={onUse2d}>
          Use 2D
        </button>
      </div>
      {reduced ? (
        <p className="label-mono absolute bottom-3 left-3 z-20 bg-foreground px-1.5 py-1 text-background">
          Reduced motion: still
        </p>
      ) : null}
    </div>
  );
}

/**
 * Still 2D picture by default: no canvas, no WebGL probe, no 3D code downloaded, nothing animating.
 * The 3D scene is loaded only when the reviewer asks for it, and "Use 2D" removes it again.
 */
export function GhostStage(props: StageProps) {
  const [mode, setMode] = useState<"2d" | "3d">("2d");
  const [note, setNote] = useState<string | null>(null);
  const unavailable = () => {
    setMode("2d");
    setNote("3D view unavailable here — static view, same cases");
  };

  if (mode === "3d") {
    return <InteractiveStage {...props} onUse2d={() => setMode("2d")} onFail={unavailable} />;
  }
  return (
    <StaticStage
      {...props}
      note={note}
      onEnable3d={() => {
        if (!hasWebGL()) return unavailable();
        setNote(null);
        setMode("3d");
      }}
    />
  );
}
