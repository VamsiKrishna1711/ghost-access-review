import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { RiskLevel } from "@/lib/ghost/types";

import { GHOST_HEIGHT, buildGhostVoxels } from "./voxels";

export type SceneNode = { grantId: string; label: string; level: RiskLevel };

type Props = {
  nodes: SceneNode[];
  onSelect: (grantId: string) => void;
  /** No orbiting or bobbing; the scene only redraws while it is dragged. */
  still: boolean;
  /** Hidden, off screen or behind a dialog: draw nothing at all. */
  idle: boolean;
  /** Bump to snap the camera back to its starting view. */
  resetSignal: number;
  onReady: () => void;
  /** DOM owned by the stage: fixed rail chips, and one SVG leader line per node that the scene re-aims each frame. */
  labels: React.RefObject<Map<string, HTMLElement>>;
  lines: React.RefObject<Map<string, SVGLineElement>>;
  overlay: React.RefObject<HTMLElement | null>;
};

const VOXEL = 0.26;
const INK = "#000000";
const PAPER = "#ffffff";
const CENTER_Y = 2.35;
const TARGET: [number, number, number] = [0, CENTER_Y, 0];
const ORBIT_SPEED = 0.14;
const BOB = { amplitude: 0.12, speed: 1.1 };

/** White face with an ink edge, so every voxel reads as a drawn pixel. */
function usePixelTexture() {
  return useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d");
    if (g) {
      g.fillStyle = INK;
      g.fillRect(0, 0, 32, 32);
      g.fillStyle = PAPER;
      g.fillRect(2, 2, 28, 28);
    }
    const t = new THREE.CanvasTexture(c);
    t.magFilter = THREE.NearestFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
}

function Ghost({ still }: { still: boolean }) {
  const group = useRef<THREE.Group>(null);
  const mesh = useRef<THREE.InstancedMesh>(null);
  const voxels = useMemo(buildGhostVoxels, []);
  const map = usePixelTexture();
  // Shading is baked per face (no lights): front and top stay paper white, sides fall to grey.
  const geometry = useMemo(() => {
    const g = new THREE.BoxGeometry(VOXEL, VOXEL, VOXEL);
    const tone = [0.62, 0.5, 1, 0.35, 1, 0.42]; // +x, -x, +y, -y, +z, -z
    const colors = new Float32Array(24 * 3);
    tone.forEach((t, face) => {
      for (let v = 0; v < 4; v++) colors.fill(t, (face * 4 + v) * 3, (face * 4 + v) * 3 + 3);
    });
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    return g;
  }, []);

  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const dummy = new THREE.Object3D();
    const white = new THREE.Color(PAPER);
    const black = new THREE.Color(INK);
    voxels.forEach((v, i) => {
      dummy.position.set(v.x * VOXEL, (v.y - GHOST_HEIGHT / 2) * VOXEL, v.z * VOXEL);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      m.setColorAt(i, v.eye ? black : white);
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [voxels]);

  useFrame(({ clock }) => {
    const g = group.current;
    if (!g) return;
    if (still) {
      g.position.y = CENTER_Y;
      g.rotation.z = 0;
      return;
    }
    const t = clock.elapsedTime;
    g.position.y = CENTER_Y + Math.sin(t * BOB.speed) * BOB.amplitude;
    g.rotation.z = Math.sin(t * BOB.speed * 0.5) * 0.035;
  });

  return (
    <group ref={group} position={[0, CENTER_Y, 0]}>
      <instancedMesh ref={mesh} args={[geometry, undefined, voxels.length]} frustumCulled={false}>
        <meshBasicMaterial map={map} vertexColors />
      </instancedMesh>
    </group>
  );
}

function Nodes({
  nodes,
  onSelect,
  still,
  labels,
  lines,
  overlay,
}: Pick<Props, "nodes" | "onSelect" | "still" | "labels" | "lines" | "overlay">) {
  const ring = useRef<THREE.Group>(null);
  const world = useMemo(() => new THREE.Vector3(), []);
  const placed = useMemo(
    () =>
      nodes.map((n, i) => {
        const angle = (i / Math.max(nodes.length, 1)) * Math.PI * 2 + 0.5;
        const radius = 3.3 + (i % 2) * 0.4;
        const y = CENTER_Y - 1.2 + ((i * 3) % 5) * 0.6;
        return {
          ...n,
          pos: [Math.cos(angle) * radius, y, Math.sin(angle) * radius] as [number, number, number],
        };
      }),
    [nodes],
  );
  // Chips never move, so where each leader starts is measured once and again only after a resize.
  const anchors = useRef<Map<string, { x: number; y: number; left: boolean }> | null>(null);
  useEffect(() => {
    anchors.current = null;
    const ro = new ResizeObserver(() => {
      anchors.current = null;
    });
    if (overlay.current) ro.observe(overlay.current);
    for (const chip of labels.current.values()) ro.observe(chip);
    return () => ro.disconnect();
  }, [placed, labels, overlay]);

  useFrame(({ camera, size }, delta) => {
    const g = ring.current;
    if (!g) return;
    if (!still) g.rotation.y += Math.min(delta, 0.05) * ORBIT_SPEED;
    g.updateMatrixWorld();
    // All layout reads happen here, before any write, and only when the cache was cleared.
    let at = anchors.current;
    if (!at) {
      const box = overlay.current?.getBoundingClientRect();
      if (!box) return;
      at = new Map();
      for (const [id, chip] of labels.current) {
        const left = chip.dataset["side"] === "left";
        const r = chip.getBoundingClientRect();
        at.set(id, {
          x: (left ? r.right : r.left) - box.left,
          y: r.top + r.height / 2 - box.top,
          left,
        });
      }
      anchors.current = at;
    }
    for (const n of placed) {
      const from = at.get(n.grantId);
      const line = lines.current.get(n.grantId);
      if (!from || !line) continue;
      world.set(n.pos[0], n.pos[1], n.pos[2]).applyMatrix4(g.matrixWorld).project(camera);
      // Draw the leader only while the cube is on its chip's side, so no line crosses the ghost.
      if (world.z > 1 || (from.left ? world.x > -0.12 : world.x < 0.12)) {
        if (line.style.visibility !== "hidden") line.style.visibility = "hidden";
        continue;
      }
      line.setAttribute("x1", from.x.toFixed(1));
      line.setAttribute("y1", from.y.toFixed(1));
      line.setAttribute("x2", ((world.x * 0.5 + 0.5) * size.width).toFixed(1));
      line.setAttribute("y2", ((-world.y * 0.5 + 0.5) * size.height).toFixed(1));
      if (line.style.visibility !== "visible") line.style.visibility = "visible";
    }
  });
  return (
    <group ref={ring}>
      {placed.map((n) => {
        const filled = n.level === "critical" || n.level === "high";
        return (
          <group key={n.grantId}>
            <mesh
              position={n.pos}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(n.grantId);
              }}
              onPointerOver={() => (document.body.style.cursor = "pointer")}
              onPointerOut={() => (document.body.style.cursor = "")}
            >
              <boxGeometry args={[0.26, 0.26, 0.26]} />
              <meshBasicMaterial color={filled ? PAPER : INK} />
            </mesh>
            <lineSegments position={n.pos}>
              <edgesGeometry args={[new THREE.BoxGeometry(0.3, 0.3, 0.3)]} />
              <lineBasicMaterial color={PAPER} />
            </lineSegments>
          </group>
        );
      })}
    </group>
  );
}

function Rig({
  resetSignal,
  onReady,
  still,
  idle,
}: Pick<Props, "resetSignal" | "onReady" | "still" | "idle">) {
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const { gl, invalidate, camera, size } = useThree();
  const narrow = size.width / Math.max(size.height, 1) < 1.05;

  useEffect(() => {
    // Pull back on tall, narrow panels so the orbit stays in frame.
    camera.position.set(0, 3.3, narrow ? 12.5 : 9.2);
    const c = controls.current;
    if (c) {
      c.update();
      c.saveState();
    }
    invalidate();
  }, [camera, narrow, invalidate]);
  const ready = useRef(false);

  useEffect(() => {
    // Let a vertical swipe scroll the page; a sideways drag still rotates the ghost.
    gl.domElement.style.touchAction = "pan-y";
  }, [gl]);

  useEffect(() => {
    if (resetSignal > 0) {
      controls.current?.reset();
      invalidate();
    }
  }, [resetSignal, invalidate]);

  useEffect(() => invalidate(), [still, idle, invalidate]);

  useFrame(() => {
    if (!ready.current) {
      ready.current = true;
      onReady();
    }
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      target={TARGET}
      enablePan={false}
      enableZoom={false}
      enableDamping={!still}
      minPolarAngle={0.75}
      maxPolarAngle={1.62}
      rotateSpeed={0.8}
    />
  );
}

export default function GhostScene({
  nodes,
  onSelect,
  still,
  idle,
  resetSignal,
  onReady,
  labels,
  lines,
  overlay,
}: Props) {
  return (
    <Canvas
      flat
      dpr={1}
      frameloop={idle ? "never" : still ? "demand" : "always"}
      camera={{ position: [0, 3.3, 9.2], fov: 38, near: 0.1, far: 60 }}
      gl={{ antialias: false, powerPreference: "low-power" }}
      aria-label="3D voxel ghost surrounded by access nodes. Drag to rotate."
      role="img"
    >
      <color attach="background" args={[INK]} />
      <fog attach="fog" args={[INK, 10, 30]} />
      <gridHelper args={[60, 60, PAPER, PAPER]} position={[0, 0, 0]} />
      <Ghost still={still} />
      <Nodes
        nodes={nodes}
        onSelect={onSelect}
        still={still}
        labels={labels}
        lines={lines}
        overlay={overlay}
      />
      <Rig resetSignal={resetSignal} onReady={onReady} still={still} idle={idle} />
    </Canvas>
  );
}
