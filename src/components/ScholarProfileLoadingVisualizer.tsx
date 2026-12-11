import React, { useEffect, useRef, useState } from 'react';

interface ScholarProfileLoadingVisualizerProps {
  targetLabel?: string;
  scholarUserId?: string;
  isDepartment?: boolean;
  onCancel?: () => void;
}

const LOADING_PHASES = [
  'Retrieving publication records',
  'Indexing journal quartiles & impact factors',
  'Mapping institutional collaborations',
  'Compiling bibliometric summary',
];

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

// Build a unit geodesic icosahedron (12 vertices, 30 edges) for crisp 3D architectural geometry
function createIcosahedron(): { vertices: Vec3[]; edges: [number, number][] } {
  const phi = (1 + Math.sqrt(5)) / 2;
  const raw: [number, number, number][] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];

  const vertices: Vec3[] = raw.map(([x, y, z]) => {
    const len = Math.hypot(x, y, z);
    return { x: x / len, y: y / len, z: z / len };
  });

  const edges: [number, number][] = [];
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      const dist = Math.hypot(
        vertices[i].x - vertices[j].x,
        vertices[i].y - vertices[j].y,
        vertices[i].z - vertices[j].z
      );
      if (dist < 1.15) {
        edges.push([i, j]);
      }
    }
  }
  return { vertices, edges };
}

const ICOSAHEDRON = createIcosahedron();

function rotateXYZ(p: Vec3, ax: number, ay: number, az: number): Vec3 {
  // Rotate X
  const cx = Math.cos(ax);
  const sx = Math.sin(ax);
  const y1 = p.y * cx - p.z * sx;
  const z1 = p.y * sx + p.z * cx;

  // Rotate Y
  const cy = Math.cos(ay);
  const sy = Math.sin(ay);
  const x2 = p.x * cy + z1 * sy;
  const z2 = -p.x * sy + z1 * cy;

  // Rotate Z
  const cz = Math.cos(az);
  const sz = Math.sin(az);
  return {
    x: x2 * cz - y1 * sz,
    y: x2 * sz + y1 * cz,
    z: z2,
  };
}

export const ScholarProfileLoadingVisualizer: React.FC<
  ScholarProfileLoadingVisualizerProps
> = ({ targetLabel, isDepartment = false, onCancel }) => {
  const [phaseIndex, setPhaseIndex] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setPhaseIndex((prev) => (prev + 1) % LOADING_PHASES.length);
    }, 2400);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const SIZE = 128;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    const cx = SIZE / 2;
    const cy = SIZE / 2 - 4;
    const cameraDist = 4.2;
    const scale = 33;

    const project = (v: Vec3) => {
      const perspective = cameraDist / (cameraDist - v.z);
      return {
        x: cx + v.x * scale * perspective,
        y: cy + v.y * scale * perspective,
        z: v.z,
        p: perspective,
      };
    };

    const buildRingPoints = (
      radius: number,
      segments: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number
    ) => {
      const pts: ReturnType<typeof project>[] = [];
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        const base: Vec3 = {
          x: Math.cos(theta) * radius,
          y: 0,
          z: Math.sin(theta) * radius,
        };
        const r = rotateXYZ(base, tiltX, tiltY, tiltZ);
        pts.push(project(r));
      }
      return pts;
    };

    const drawRingHalf = (
      pts: ReturnType<typeof project>[],
      frontHalf: boolean,
      colorRgb: string,
      baseWidth: number,
      minAlpha: number,
      maxAlpha: number
    ) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const avgZ = (a.z + b.z) * 0.5;
        if (frontHalf ? avgZ < 0 : avgZ >= 0) continue;

        const depthT = Math.max(0, Math.min(1, (avgZ + 1.45) / 2.9));
        const alpha = minAlpha + depthT * (maxAlpha - minAlpha);
        const width = baseWidth * (0.72 + depthT * 0.55);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = `rgba(${colorRgb}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    };

    let rafId = 0;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      const t = prefersReducedMotion ? 0.85 : (now - startTime) * 0.001;
      const hoverOffset = prefersReducedMotion ? 0 : Math.sin(t * 1.9) * 1.6;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, SIZE, SIZE);

      // Soft physical ambient contact shadow floating below the 3D sphere
      const shadowScale = 1 - hoverOffset * 0.025;
      const shadowGrad = ctx.createRadialGradient(
        cx,
        SIZE - 12,
        1,
        cx,
        SIZE - 12,
        28 * shadowScale
      );
      shadowGrad.addColorStop(0, 'rgba(11, 17, 32, 0.14)');
      shadowGrad.addColorStop(0.55, 'rgba(11, 17, 32, 0.05)');
      shadowGrad.addColorStop(1, 'rgba(11, 17, 32, 0)');
      ctx.save();
      ctx.translate(cx, SIZE - 12);
      ctx.scale(1, 0.28);
      ctx.translate(-cx, -(SIZE - 12));
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.arc(cx, SIZE - 12, 28 * shadowScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.translate(0, hoverOffset);

      // Precessing 3D gyroscopic rings
      const outerRingPts = buildRingPoints(
        1.32,
        72,
        0.52 + Math.sin(t * 0.65) * 0.16,
        t * 0.55,
        0.38
      );
      const innerRingPts = buildRingPoints(
        1.14,
        64,
        -0.78 + Math.cos(t * 0.55) * 0.14,
        -t * 0.72,
        -0.46
      );

      // Satellite node traveling smoothly along the outer 3D ring
      const satAngle = t * 1.85;
      const sat3D = rotateXYZ(
        {
          x: Math.cos(satAngle) * 1.32,
          y: 0,
          z: Math.sin(satAngle) * 1.32,
        },
        0.52 + Math.sin(t * 0.65) * 0.16,
        t * 0.55,
        0.38
      );
      const satProj = project(sat3D);

      // 1. Back halves of 3D rings
      drawRingHalf(outerRingPts, false, '15, 23, 42', 1.35, 0.08, 0.22);
      drawRingHalf(innerRingPts, false, '30, 58, 138', 1.15, 0.08, 0.22);

      // Back satellite if behind sphere
      if (satProj.z < 0) {
        const depthT = Math.max(0, Math.min(1, (satProj.z + 1.4) / 2.8));
        ctx.beginPath();
        ctx.arc(satProj.x, satProj.y, 2.2 * satProj.p, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(30, 58, 138, ${(0.28 + depthT * 0.45).toFixed(3)})`;
        ctx.fill();
      }

      // 2. Subtle translucent 3D shaded core sphere for sculptural volume
      const coreRadius = scale * 0.76;
      const coreGrad = ctx.createRadialGradient(
        cx - coreRadius * 0.32,
        cy - coreRadius * 0.34,
        coreRadius * 0.08,
        cx,
        cy,
        coreRadius
      );
      coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      coreGrad.addColorStop(0.55, 'rgba(226, 234, 246, 0.52)');
      coreGrad.addColorStop(1, 'rgba(30, 58, 138, 0.14)');
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
      ctx.fillStyle = coreGrad;
      ctx.fill();

      // 3. Rotating 3D Geodesic Polyhedron (edges sorted back-to-front)
      const transformed = ICOSAHEDRON.vertices.map((v) => {
        const r = rotateXYZ(v, 0.35 + t * 0.42, t * 0.78, Math.sin(t * 0.3) * 0.2);
        return project({ x: r.x * 0.78, y: r.y * 0.78, z: r.z * 0.78 });
      });

      const sortedEdges = ICOSAHEDRON.edges
        .map(([i, j]) => ({
          a: transformed[i],
          b: transformed[j],
          z: (transformed[i].z + transformed[j].z) * 0.5,
        }))
        .sort((e1, e2) => e1.z - e2.z);

      for (const edge of sortedEdges) {
        const depthT = Math.max(0, Math.min(1, (edge.z + 0.85) / 1.7));
        const alpha = 0.08 + depthT * 0.44;
        ctx.beginPath();
        ctx.moveTo(edge.a.x, edge.a.y);
        ctx.lineTo(edge.b.x, edge.b.y);
        ctx.strokeStyle = `rgba(11, 17, 32, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 0.75 + depthT * 0.65;
        ctx.stroke();
      }

      // Depth-sorted 3D geodesic vertices
      const sortedNodes = [...transformed].sort((a, b) => a.z - b.z);
      for (const node of sortedNodes) {
        const depthT = Math.max(0, Math.min(1, (node.z + 0.85) / 1.7));
        const r = (1.15 + depthT * 1.25) * node.p;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
        ctx.fillStyle =
          depthT > 0.62
            ? `rgba(11, 17, 32, ${(0.45 + depthT * 0.55).toFixed(3)})`
            : `rgba(30, 58, 138, ${(0.18 + depthT * 0.45).toFixed(3)})`;
        ctx.fill();
      }

      // 4. Front halves of 3D rings (pass cleanly in front of the geodesic core)
      drawRingHalf(innerRingPts, true, '30, 58, 138', 1.35, 0.24, 0.72);
      drawRingHalf(outerRingPts, true, '11, 17, 32', 1.6, 0.34, 0.92);

      // Front satellite node with subtle halo
      if (satProj.z >= 0) {
        ctx.beginPath();
        ctx.arc(satProj.x, satProj.y, 4.8 * satProj.p, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(30, 58, 138, 0.16)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(satProj.x, satProj.y, 2.5 * satProj.p, 0, Math.PI * 2);
        ctx.fillStyle = '#1E3A8A';
        ctx.fill();
      }

      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      data-testid="scholar-loading-visualizer"
      role="status"
      aria-live="polite"
      aria-label="Loading"
      className="w-full pt-[17vh] sm:pt-[20vh] pb-12 px-4 flex flex-col items-center text-center"
    >
      {/* Box-free studio-grade 3D geodesic armillary sphere */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="w-32 h-32 mb-4 select-none pointer-events-none"
      />

      {/* Crisp Title */}
      <h2 className="font-display text-base sm:text-lg font-semibold text-[#0B1120] tracking-[-0.02em]">
        {targetLabel
          ? `Analyzing ${targetLabel}`
          : isDepartment
          ? 'Analyzing Department'
          : 'Analyzing Research Profile'}
      </h2>

      {/* Sleek Hairline Sweep Rail */}
      <div
        aria-hidden="true"
        className="mt-4 w-48 sm:w-56 h-[2px] rounded-full bg-[#E2E7F0] overflow-hidden relative"
      >
        <div className="scholar-rail-sweep absolute inset-y-0 left-0 w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#0B1120] to-transparent" />
      </div>

      {/* Subtle Phased Status Line */}
      <p
        key={phaseIndex}
        className="scholar-phase-fade mt-3.5 text-xs text-slate-500 h-4"
      >
        {LOADING_PHASES[phaseIndex]}
      </p>

      {/* Unboxed Quiet Cancel Action */}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="mt-6 text-xs font-medium text-slate-400 hover:text-[#0B1120] transition-colors cursor-pointer"
        >
          Cancel
        </button>
      )}
    </div>
  );
};
