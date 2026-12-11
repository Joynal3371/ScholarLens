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

interface KineticVertex {
  base: Vec3;
  tangentU: Vec3;
  tangentV: Vec3;
  phase: number;
  hueOffset: number;
  lat: number;
}

// Harmonious prismatic palette matching the colorful search bar
const PRISM_PALETTE: [number, number, number][] = [
  [37, 99, 235],   // Cobalt Blue
  [6, 182, 212],   // Cyan
  [16, 185, 129],  // Emerald
  [245, 158, 11],  // Amber Gold
  [249, 115, 22],  // Coral Orange
  [236, 72, 153],  // Rose Magenta
  [124, 58, 237],  // Violet
];

function samplePrism(t: number): [number, number, number] {
  const wrapped = ((t % 1) + 1) % 1;
  const scaled = wrapped * PRISM_PALETTE.length;
  const i0 = Math.floor(scaled) % PRISM_PALETTE.length;
  const i1 = (i0 + 1) % PRISM_PALETTE.length;
  const frac = scaled - Math.floor(scaled);
  const s = frac * frac * (3 - 2 * frac);
  const a = PRISM_PALETTE[i0];
  const b = PRISM_PALETTE[i1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * s),
    Math.round(a[1] + (b[1] - a[1]) * s),
    Math.round(a[2] + (b[2] - a[2]) * s),
  ];
}

function rgbaStr(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

// Build a unit geodesic icosahedron with per-vertex tangent bases for fluid 3D morphing
function createKineticIcosahedron(): {
  vertices: KineticVertex[];
  edges: [number, number][];
} {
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

  const vertices: KineticVertex[] = raw.map(([x, y, z], idx) => {
    const base = normalize({ x, y, z });
    const ref: Vec3 =
      Math.abs(base.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const tangentU = normalize(cross(base, ref));
    const tangentV = normalize(cross(base, tangentU));
    const azimuth = Math.atan2(base.z, base.x);
    return {
      base,
      tangentU,
      tangentV,
      phase: idx * 1.17 + azimuth * 0.85,
      hueOffset: (idx / raw.length) * 0.92,
      lat: Math.asin(Math.max(-1, Math.min(1, base.y))),
    };
  });

  const edges: [number, number][] = [];
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      const dist = Math.hypot(
        vertices[i].base.x - vertices[j].base.x,
        vertices[i].base.y - vertices[j].base.y,
        vertices[i].base.z - vertices[j].base.z
      );
      if (dist < 1.15) {
        edges.push([i, j]);
      }
    }
  }
  return { vertices, edges };
}

const KINETIC_POLY = createKineticIcosahedron();

// Select a balanced subset of edges for luminous travelling energy pulses
const PULSE_EDGES = KINETIC_POLY.edges
  .filter((_, idx) => idx % 4 === 0)
  .map((edge, idx) => ({
    edge,
    speed: 0.55 + (idx % 3) * 0.16,
    phase: idx * 0.37,
  }));

function rotateXYZ(p: Vec3, ax: number, ay: number, az: number): Vec3 {
  const cx = Math.cos(ax);
  const sx = Math.sin(ax);
  const y1 = p.y * cx - p.z * sx;
  const z1 = p.y * sx + p.z * cx;

  const cy = Math.cos(ay);
  const sy = Math.sin(ay);
  const x2 = p.x * cy + z1 * sy;
  const z2 = -p.x * sy + z1 * cy;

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

    const SIZE = 152;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    const cx = SIZE / 2;
    const cy = SIZE / 2 - 4;
    const cameraDist = 4.35;
    const scale = 38;

    const project = (v: Vec3) => {
      const perspective = cameraDist / (cameraDist - v.z);
      return {
        x: cx + v.x * scale * perspective,
        y: cy + v.y * scale * perspective,
        z: v.z,
        p: perspective,
      };
    };

    interface RingPoint {
      x: number;
      y: number;
      z: number;
      p: number;
      u: number;
    }

    const buildRingPoints = (
      radius: number,
      segments: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number
    ): RingPoint[] => {
      const pts: RingPoint[] = [];
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const theta = u * Math.PI * 2;
        const base: Vec3 = {
          x: Math.cos(theta) * radius,
          y: 0,
          z: Math.sin(theta) * radius,
        };
        const r = rotateXYZ(base, tiltX, tiltY, tiltZ);
        const proj = project(r);
        pts.push({ ...proj, u });
      }
      return pts;
    };

    const drawChromaticRingHalf = (
      pts: RingPoint[],
      frontHalf: boolean,
      hueShift: number,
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
        const width = baseWidth * (0.72 + depthT * 0.6);
        const rgb = samplePrism(a.u + hueShift);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = rgbaStr(rgb, alpha);
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    };

    const drawSatellite = (
      radius: number,
      angle: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number,
      hue: number,
      frontOnly: boolean
    ) => {
      const sat3D = rotateXYZ(
        {
          x: Math.cos(angle) * radius,
          y: 0,
          z: Math.sin(angle) * radius,
        },
        tiltX,
        tiltY,
        tiltZ
      );
      const satProj = project(sat3D);
      if (frontOnly ? satProj.z < 0 : satProj.z >= 0) return;

      const rgb = samplePrism(hue);
      const depthT = Math.max(0, Math.min(1, (satProj.z + 1.45) / 2.9));

      // Luminous fading comet trail behind the satellite along the 3D ring
      const trailSteps = 8;
      for (let s = 1; s <= trailSteps; s++) {
        const trailAngle = angle - s * 0.068;
        const t3D = rotateXYZ(
          {
            x: Math.cos(trailAngle) * radius,
            y: 0,
            z: Math.sin(trailAngle) * radius,
          },
          tiltX,
          tiltY,
          tiltZ
        );
        const tp = project(t3D);
        const fade = (1 - s / (trailSteps + 1)) * (frontOnly ? 0.55 : 0.25);
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, (2.2 - s * 0.16) * tp.p, 0, Math.PI * 2);
        ctx.fillStyle = rgbaStr(rgb, fade);
        ctx.fill();
      }

      // Soft colored glow halo
      const haloR = (frontOnly ? 6.2 : 4.2) * satProj.p;
      const halo = ctx.createRadialGradient(
        satProj.x,
        satProj.y,
        0.4,
        satProj.x,
        satProj.y,
        haloR
      );
      halo.addColorStop(0, rgbaStr(rgb, frontOnly ? 0.45 : 0.22));
      halo.addColorStop(1, rgbaStr(rgb, 0));
      ctx.beginPath();
      ctx.arc(satProj.x, satProj.y, haloR, 0, Math.PI * 2);
      ctx.fillStyle = halo;
      ctx.fill();

      // Jewel-like core dot
      const dotR = (frontOnly ? 2.7 : 2.0) * satProj.p;
      ctx.beginPath();
      ctx.arc(satProj.x, satProj.y, dotR, 0, Math.PI * 2);
      ctx.fillStyle = rgbaStr(rgb, 0.45 + depthT * 0.55);
      ctx.fill();

      if (frontOnly) {
        ctx.beginPath();
        ctx.arc(
          satProj.x - dotR * 0.3,
          satProj.y - dotR * 0.3,
          dotR * 0.35,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fill();
      }
    };

    let rafId = 0;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      const t = prefersReducedMotion ? 1.1 : (now - startTime) * 0.001;
      const hoverOffset = prefersReducedMotion ? 0 : Math.sin(t * 1.8) * 1.9;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, SIZE, SIZE);

      // Soft cool slate contact shadow floating below the 3D sculpture (original aesthetic)
      const shadowScale = 1 - hoverOffset * 0.025;
      const shadowGrad = ctx.createRadialGradient(
        cx,
        SIZE - 12,
        1,
        cx,
        SIZE - 12,
        34 * shadowScale
      );
      shadowGrad.addColorStop(0, 'rgba(15, 23, 42, 0.16)');
      shadowGrad.addColorStop(0.55, 'rgba(30, 58, 138, 0.06)');
      shadowGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
      ctx.save();
      ctx.translate(cx, SIZE - 12);
      ctx.scale(1, 0.26);
      ctx.translate(-cx, -(SIZE - 12));
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.arc(cx, SIZE - 12, 34 * shadowScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.translate(0, hoverOffset);

      // Precessing 3D gyroscopic ring parameters
      const outerTiltX = 0.54 + Math.sin(t * 0.62) * 0.18;
      const outerTiltY = t * 0.52;
      const outerTiltZ = 0.36;

      const innerTiltX = -0.8 + Math.cos(t * 0.54) * 0.16;
      const innerTiltY = -t * 0.68;
      const innerTiltZ = -0.48;

      const outerRingPts = buildRingPoints(
        1.36,
        84,
        outerTiltX,
        outerTiltY,
        outerTiltZ
      );
      const innerRingPts = buildRingPoints(
        1.16,
        76,
        innerTiltX,
        innerTiltY,
        innerTiltZ
      );

      const outerHueShift = t * 0.16;
      const innerHueShift = -t * 0.19 + 0.42;

      const outerSatAngle = t * 1.75;
      const innerSatAngle = -t * 2.15 + 2.1;

      // 1. Back halves of colorful 3D rings + back satellites
      drawChromaticRingHalf(outerRingPts, false, outerHueShift, 1.55, 0.14, 0.32);
      drawChromaticRingHalf(innerRingPts, false, innerHueShift, 1.35, 0.14, 0.32);
      drawSatellite(
        1.36,
        outerSatAngle,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        outerSatAngle / (Math.PI * 2) + outerHueShift,
        false
      );
      drawSatellite(
        1.16,
        innerSatAngle,
        innerTiltX,
        innerTiltY,
        innerTiltZ,
        innerSatAngle / (Math.PI * 2) + innerHueShift,
        false
      );

      // 2. Soft luminous translucent cool-slate glass core sphere (previous internal color)
      const coreRadius = scale * 0.78;
      const coreGrad = ctx.createRadialGradient(
        cx - coreRadius * 0.32,
        cy - coreRadius * 0.34,
        coreRadius * 0.06,
        cx,
        cy,
        coreRadius
      );
      coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0.94)');
      coreGrad.addColorStop(0.58, 'rgba(235, 241, 250, 0.55)');
      coreGrad.addColorStop(1, 'rgba(148, 163, 184, 0.18)');
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
      ctx.fillStyle = coreGrad;
      ctx.fill();

      // 3. Living Kinetic 3D Structure (movement unchanged, previous obsidian-navy & cool slate/cobalt colors restored):
      const globalBreath = 1 + 0.06 * Math.sin(t * 1.45);
      const transformed = KINETIC_POLY.vertices.map((kv) => {
        // Travelling 3D wave across latitude + individual vertex phase
        const radialWave =
          0.77 * globalBreath +
          0.135 * Math.sin(t * 2.05 + kv.phase) +
          0.055 * Math.cos(t * 3.1 - kv.lat * 2.4);

        // Elastic tangential orbital weave (dots glide in smooth micro-loops on the sphere shell)
        const slideU = 0.145 * Math.sin(t * 1.42 + kv.phase * 1.25);
        const slideV = 0.145 * Math.cos(t * 1.28 + kv.phase * 0.95);

        const morphed: Vec3 = {
          x:
            kv.base.x * radialWave +
            kv.tangentU.x * slideU +
            kv.tangentV.x * slideV,
          y:
            kv.base.y * radialWave +
            kv.tangentU.y * slideU +
            kv.tangentV.y * slideV,
          z:
            kv.base.z * radialWave +
            kv.tangentU.z * slideU +
            kv.tangentV.z * slideV,
        };

        const rotated = rotateXYZ(
          morphed,
          0.38 + t * 0.44 + Math.sin(t * 0.5) * 0.14,
          t * 0.72,
          Math.sin(t * 0.36) * 0.24
        );
        const proj = project(rotated);
        return { ...proj, v3: rotated, radialWave };
      });

      // Depth-sorted edges in original cool slate / obsidian ink
      const sortedEdges = KINETIC_POLY.edges
        .map(([i, j]) => {
          const a = transformed[i];
          const b = transformed[j];
          const edgeLen3D = Math.hypot(
            a.v3.x - b.v3.x,
            a.v3.y - b.v3.y,
            a.v3.z - b.v3.z
          );
          return {
            a,
            b,
            z: (a.z + b.z) * 0.5,
            tension: Math.max(0, Math.min(1, 1.35 - edgeLen3D * 0.7)),
          };
        })
        .sort((e1, e2) => e1.z - e2.z);

      for (const edge of sortedEdges) {
        const depthT = Math.max(0, Math.min(1, (edge.z + 0.95) / 1.9));
        const alpha = 0.16 + depthT * 0.52 + edge.tension * 0.12;
        const grad = ctx.createLinearGradient(
          edge.a.x,
          edge.a.y,
          edge.b.x,
          edge.b.y
        );
        const depthA = Math.max(0, Math.min(1, (edge.a.z + 0.95) / 1.9));
        const depthB = Math.max(0, Math.min(1, (edge.b.z + 0.95) / 1.9));
        const colorA: [number, number, number] =
          depthA > 0.52 ? [15, 23, 42] : [59, 89, 152];
        const colorB: [number, number, number] =
          depthB > 0.52 ? [15, 23, 42] : [59, 89, 152];
        grad.addColorStop(0, rgbaStr(colorA, alpha));
        grad.addColorStop(1, rgbaStr(colorB, alpha));

        ctx.beginPath();
        ctx.moveTo(edge.a.x, edge.a.y);
        ctx.lineTo(edge.b.x, edge.b.y);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 0.85 + depthT * 0.78;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Subtle slate-cobalt micro-pulses gliding along connecting edges
      for (const pe of PULSE_EDGES) {
        const [i, j] = pe.edge;
        const a = transformed[i];
        const b = transformed[j];
        const frac = (t * pe.speed + pe.phase) % 1;
        const px = a.x + (b.x - a.x) * frac;
        const py = a.y + (b.y - a.y) * frac;
        const pz = a.z + (b.z - a.z) * frac;
        const depthT = Math.max(0, Math.min(1, (pz + 0.95) / 1.9));
        const pulseAlpha = Math.sin(frac * Math.PI) * (0.2 + depthT * 0.45);
        if (pulseAlpha > 0.06) {
          ctx.beginPath();
          ctx.arc(px, py, 1.2 + depthT * 0.75, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(30, 58, 138, ${pulseAlpha.toFixed(3)})`;
          ctx.fill();
        }
      }

      // Depth-sorted connecting dots in original obsidian-navy & cool slate-cobalt palette
      const sortedNodes = [...transformed].sort((a, b) => a.z - b.z);
      for (const node of sortedNodes) {
        const depthT = Math.max(0, Math.min(1, (node.z + 0.95) / 1.9));
        const waveBoost = (node.radialWave - 0.77) * 3.2;
        const r = Math.max(1.4, (1.75 + depthT * 1.55 + waveBoost) * node.p);
        const nodeRgb: [number, number, number] = [
          Math.round(59 + (11 - 59) * depthT),
          Math.round(92 + (17 - 92) * depthT),
          Math.round(166 + (32 - 166) * depthT),
        ];

        // Subtle cool-slate halo around front/expanding dots
        if (depthT > 0.35) {
          const glowR = r * 2.2;
          const glow = ctx.createRadialGradient(
            node.x,
            node.y,
            r * 0.2,
            node.x,
            node.y,
            glowR
          );
          glow.addColorStop(0, rgbaStr(nodeRgb, 0.2 * depthT));
          glow.addColorStop(1, rgbaStr(nodeRgb, 0));
          ctx.beginPath();
          ctx.arc(node.x, node.y, glowR, 0, Math.PI * 2);
          ctx.fillStyle = glow;
          ctx.fill();
        }

        // Solid obsidian-navy / slate-cobalt dot
        ctx.beginPath();
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
        ctx.fillStyle = rgbaStr(nodeRgb, 0.48 + depthT * 0.52);
        ctx.fill();

        // Subtle specular highlight on front-facing dots
        if (depthT > 0.52) {
          ctx.beginPath();
          ctx.arc(
            node.x - r * 0.28,
            node.y - r * 0.28,
            r * 0.3,
            0,
            Math.PI * 2
          );
          ctx.fillStyle = `rgba(226, 232, 240, ${(0.35 + depthT * 0.4).toFixed(
            3
          )})`;
          ctx.fill();
        }
      }

      // 4. Front halves of colorful 3D rings + front satellites (passing cleanly in front of core)
      drawChromaticRingHalf(innerRingPts, true, innerHueShift, 1.65, 0.42, 0.88);
      drawChromaticRingHalf(outerRingPts, true, outerHueShift, 1.9, 0.5, 0.96);

      drawSatellite(
        1.16,
        innerSatAngle,
        innerTiltX,
        innerTiltY,
        innerTiltZ,
        innerSatAngle / (Math.PI * 2) + innerHueShift,
        true
      );
      drawSatellite(
        1.36,
        outerSatAngle,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        outerSatAngle / (Math.PI * 2) + outerHueShift,
        true
      );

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
      className="w-full pt-[15vh] sm:pt-[18vh] pb-12 px-4 flex flex-col items-center text-center"
    >
      {/* Box-free kinetic chromatic 3D geodesic armillary sculpture */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="w-[152px] h-[152px] mb-3 select-none pointer-events-none"
      />

      {/* Crisp Title */}
      <h2 className="font-display text-base sm:text-lg font-semibold text-[#0B1120] tracking-[-0.02em]">
        {targetLabel
          ? `Analyzing ${targetLabel}`
          : isDepartment
          ? 'Analyzing Department'
          : 'Analyzing Research Profile'}
      </h2>

      {/* Sleek Chromatic Hairline Sweep Rail */}
      <div
        aria-hidden="true"
        className="mt-4 w-48 sm:w-56 h-[3px] rounded-full bg-gradient-to-r from-[#DBEAFE]/70 via-[#FCE7F3]/70 to-[#EDE9FE]/70 overflow-hidden relative"
      >
        <div className="scholar-rail-sweep scholar-rail-chromatic absolute inset-y-0 left-0 w-3/5 rounded-full" />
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
