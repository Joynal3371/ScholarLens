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

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
  p: number;
  v3: Vec3;
}

type RGB = [number, number, number];

// Curated studio optical spectrum for precision metallic/glass gimbal rings
// (Deep Academic Cobalt -> Royal Sapphire -> Optical Cyan -> Indigo -> Slate Sapphire)
const OPTICAL_RING_PALETTE: RGB[] = [
  [15, 23, 42],   // Architectural Obsidian
  [30, 58, 138],  // Academic Cobalt
  [37, 99, 235],  // Precision Sapphire
  [14, 165, 233], // Optical Cyan
  [79, 70, 229],  // Deep Indigo
  [30, 58, 138],  // Academic Cobalt
];

function samplePalette(palette: RGB[], t: number): RGB {
  const wrapped = ((t % 1) + 1) % 1;
  const scaled = wrapped * palette.length;
  const i0 = Math.floor(scaled) % palette.length;
  const i1 = (i0 + 1) % palette.length;
  const f = scaled - Math.floor(scaled);
  const s = f * f * (3 - 2 * f);
  const a = palette[i0];
  const b = palette[i1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * s),
    Math.round(a[1] + (b[1] - a[1]) * s),
    Math.round(a[2] + (b[2] - a[2]) * s),
  ];
}

function rgba(rgb: RGB, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamped.toFixed(3)})`;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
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

// Ensure every triangular face has a mathematically guaranteed outward-pointing normal
function orientFacesOutward(
  vertices: Vec3[],
  rawFaces: [number, number, number][]
): [number, number, number][] {
  return rawFaces.map(([i0, i1, i2]) => {
    const v0 = vertices[i0];
    const v1 = vertices[i1];
    const v2 = vertices[i2];
    const centroid: Vec3 = {
      x: (v0.x + v1.x + v2.x) / 3,
      y: (v0.y + v1.y + v2.y) / 3,
      z: (v0.z + v1.z + v2.z) / 3,
    };
    const normal = cross(sub(v1, v0), sub(v2, v0));
    return dot(normal, centroid) >= 0 ? [i0, i1, i2] : [i0, i2, i1];
  });
}

// Build a precision unit Icosahedron (outer frosted-glass geodesic shell)
function createGeodesicIcosahedron(): {
  vertices: Vec3[];
  faces: [number, number, number][];
  edges: [number, number][];
} {
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawVerts: [number, number, number][] = [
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

  const vertices = rawVerts.map(([x, y, z]) => normalize({ x, y, z }));

  const rawFaces: [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  const faces = orientFacesOutward(vertices, rawFaces);

  const edgeSet = new Set<string>();
  const edges: [number, number][] = [];
  for (const [a, b, c] of faces) {
    const pairs: [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}-${v}` : `${v}-${u}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push(u < v ? [u, v] : [v, u]);
      }
    }
  }

  return { vertices, faces, edges };
}

// Build a precision solid Octahedron prism (inner studio-lit obsidian-sapphire core)
function createInnerPrismCore(): {
  vertices: Vec3[];
  faces: [number, number, number][];
} {
  const vertices: Vec3[] = [
    { x: 0, y: 1, z: 0 },
    { x: 0, y: -1, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 },
  ];

  const rawFaces: [number, number, number][] = [
    [0, 4, 2],
    [0, 2, 5],
    [0, 5, 3],
    [0, 3, 4],
    [1, 2, 4],
    [1, 5, 2],
    [1, 3, 5],
    [1, 4, 3],
  ];

  return {
    vertices,
    faces: orientFacesOutward(vertices, rawFaces),
  };
}

const OUTER_SHELL = createGeodesicIcosahedron();
const INNER_CORE = createInnerPrismCore();

// Studio three-point lighting rig (screen-space: -Y is up, +Z is toward viewer)
const KEY_LIGHT = normalize({ x: -0.56, y: -0.68, z: 0.72 });
const RIM_LIGHT = normalize({ x: 0.78, y: 0.44, z: -0.44 });
const TOP_FILL = normalize({ x: 0.12, y: -0.92, z: 0.36 });

export const ScholarProfileLoadingVisualizer: React.FC<
  ScholarProfileLoadingVisualizerProps
> = ({ targetLabel, isDepartment = false, onCancel }) => {
  const [phaseIndex, setPhaseIndex] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setPhaseIndex((prev) => (prev + 1) % LOADING_PHASES.length);
    }, 2600);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const SIZE = 180;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(SIZE * dpr);
    canvas.height = Math.round(SIZE * dpr);

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    const cx = SIZE / 2;
    const cy = SIZE / 2 - 6;
    const cameraDist = 4.65;
    const scale = 42;

    const project = (v: Vec3): ProjectedPoint => {
      const p = cameraDist / (cameraDist - v.z);
      return {
        x: cx + v.x * scale * p,
        y: cy + v.y * scale * p,
        z: v.z,
        p,
        v3: v,
      };
    };

    interface RingSample {
      x: number;
      y: number;
      z: number;
      p: number;
      u: number;
      v3: Vec3;
    }

    const buildRing = (
      radius: number,
      segments: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number
    ): RingSample[] => {
      const pts: RingSample[] = [];
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const theta = u * Math.PI * 2;
        const rotated = rotateXYZ(
          { x: Math.cos(theta) * radius, y: 0, z: Math.sin(theta) * radius },
          tiltX,
          tiltY,
          tiltZ
        );
        const proj = project(rotated);
        pts.push({ ...proj, u });
      }
      return pts;
    };

    // Draw razor-sharp precision armillary ring with studio optical sheen & calibrated ticks
    const drawPrecisionRingHalf = (
      pts: RingSample[],
      frontHalf: boolean,
      huePhase: number,
      lineWidth: number,
      minAlpha: number,
      maxAlpha: number,
      withCalibrationTicks: boolean,
      radius: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number
    ) => {
      ctx.lineCap = 'butt';
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const avgZ = (a.z + b.z) * 0.5;
        if (frontHalf ? avgZ < 0 : avgZ >= 0) continue;

        const depthT = Math.max(0, Math.min(1, (avgZ + radius) / (radius * 2)));
        const alpha = minAlpha + depthT * (maxAlpha - minAlpha);
        const width = lineWidth * (0.78 + depthT * 0.36);

        // Specular glint modulated by optical angle along the ring
        const rgb = samplePalette(OPTICAL_RING_PALETTE, a.u * 1.15 + huePhase);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = rgba(rgb, alpha);
        ctx.lineWidth = width;
        ctx.stroke();
      }

      // Micro-calibrated architectural degree ticks (like a Swiss astrolabe bezel)
      if (withCalibrationTicks) {
        const tickCount = 36;
        for (let k = 0; k < tickCount; k++) {
          const theta = (k / tickCount) * Math.PI * 2;
          const isMajor = k % 9 === 0;
          const innerR = radius - (isMajor ? 0.085 : 0.045);
          const outerR = radius + (isMajor ? 0.025 : 0.01);

          const pIn = rotateXYZ(
            { x: Math.cos(theta) * innerR, y: 0, z: Math.sin(theta) * innerR },
            tiltX,
            tiltY,
            tiltZ
          );
          const pOut = rotateXYZ(
            { x: Math.cos(theta) * outerR, y: 0, z: Math.sin(theta) * outerR },
            tiltX,
            tiltY,
            tiltZ
          );

          const avgZ = (pIn.z + pOut.z) * 0.5;
          if (frontHalf ? avgZ < 0 : avgZ >= 0) continue;

          const depthT = Math.max(0, Math.min(1, (avgZ + radius) / (radius * 2)));
          const projIn = project(pIn);
          const projOut = project(pOut);

          ctx.beginPath();
          ctx.moveTo(projIn.x, projIn.y);
          ctx.lineTo(projOut.x, projOut.y);
          ctx.strokeStyle = rgba(
            [15, 23, 42],
            (isMajor ? 0.32 : 0.16) * (0.35 + depthT * 0.65)
          );
          ctx.lineWidth = isMajor ? 0.85 : 0.55;
          ctx.stroke();
        }
      }
    };

    // Crisp precision vernier node (no blurry comet blob — razor-sharp machined optical marker)
    const drawVernierNode = (
      radius: number,
      angle: number,
      tiltX: number,
      tiltY: number,
      tiltZ: number,
      accent: RGB,
      frontOnly: boolean
    ) => {
      const p3 = rotateXYZ(
        { x: Math.cos(angle) * radius, y: 0, z: Math.sin(angle) * radius },
        tiltX,
        tiltY,
        tiltZ
      );
      if (frontOnly ? p3.z < 0 : p3.z >= 0) return;

      const proj = project(p3);
      const depthT = Math.max(0, Math.min(1, (proj.z + radius) / (radius * 2)));
      const r = (frontOnly ? 2.15 : 1.55) * proj.p;

      // Crisp outer white architectural ring to separate cleanly from the rail
      ctx.beginPath();
      ctx.arc(proj.x, proj.y, r + 1.05, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(245, 247, 250, ${(frontOnly ? 0.92 : 0.55).toFixed(2)})`;
      ctx.fill();

      // Solid machined sapphire/obsidian jewel dot
      ctx.beginPath();
      ctx.arc(proj.x, proj.y, r, 0, Math.PI * 2);
      ctx.fillStyle = rgba(accent, 0.52 + depthT * 0.48);
      ctx.fill();

      // Razor-sharp specular pinpoint
      if (frontOnly) {
        ctx.beginPath();
        ctx.arc(proj.x - r * 0.28, proj.y - r * 0.28, r * 0.32, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.fill();
      }
    };

    let rafId = 0;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      const t = prefersReducedMotion ? 1.4 : (now - startTime) * 0.001;
      const levitationY = prefersReducedMotion ? 0 : Math.sin(t * 1.45) * 2.2;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, SIZE, SIZE);

      // 1. Subtle architectural contact shadow grounded below the levitating sculpture
      const shadowScale = 1 - levitationY * 0.022;
      const shadowY = SIZE - 14;
      const shadowGrad = ctx.createRadialGradient(
        cx,
        shadowY,
        1,
        cx,
        shadowY,
        36 * shadowScale
      );
      shadowGrad.addColorStop(0, 'rgba(11, 17, 32, 0.14)');
      shadowGrad.addColorStop(0.55, 'rgba(30, 58, 138, 0.045)');
      shadowGrad.addColorStop(1, 'rgba(11, 17, 32, 0)');
      ctx.save();
      ctx.translate(cx, shadowY);
      ctx.scale(1, 0.22);
      ctx.translate(-cx, -shadowY);
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.arc(cx, shadowY, 36 * shadowScale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.translate(0, levitationY);

      // Precessing gyroscopic gimbal rings (deliberate, dignified angular velocities)
      const outerTiltX = 0.58 + Math.sin(t * 0.42) * 0.14;
      const outerTiltY = t * 0.34;
      const outerTiltZ = 0.34;

      const innerTiltX = -0.78 + Math.cos(t * 0.38) * 0.12;
      const innerTiltY = -t * 0.46;
      const innerTiltZ = -0.44;

      const outerR = 1.44;
      const innerR = 1.22;

      const outerRingPts = buildRing(outerR, 96, outerTiltX, outerTiltY, outerTiltZ);
      const innerRingPts = buildRing(innerR, 88, innerTiltX, innerTiltY, innerTiltZ);

      const outerHuePhase = t * 0.08;
      const innerHuePhase = -t * 0.1 + 0.35;
      const outerMarkerA = t * 0.95;
      const outerMarkerB = outerMarkerA + Math.PI;
      const innerMarkerA = -t * 1.22 + 1.3;

      // 2. Back halves of gimbal rings + back vernier markers
      drawPrecisionRingHalf(
        outerRingPts,
        false,
        outerHuePhase,
        1.15,
        0.1,
        0.24,
        true,
        outerR,
        outerTiltX,
        outerTiltY,
        outerTiltZ
      );
      drawPrecisionRingHalf(
        innerRingPts,
        false,
        innerHuePhase,
        0.9,
        0.09,
        0.22,
        false,
        innerR,
        innerTiltX,
        innerTiltY,
        innerTiltZ
      );
      drawVernierNode(
        outerR,
        outerMarkerA,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        [37, 99, 235],
        false
      );
      drawVernierNode(
        outerR,
        outerMarkerB,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        [14, 165, 233],
        false
      );
      drawVernierNode(
        innerR,
        innerMarkerA,
        innerTiltX,
        innerTiltY,
        innerTiltZ,
        [15, 23, 42],
        false
      );

      // 3. Compute transformed Outer Frosted-Glass Geodesic Shell (coherent harmonic breathing)
      const shellRotX = 0.42 + t * 0.28 + Math.sin(t * 0.35) * 0.08;
      const shellRotY = t * 0.44;
      const shellRotZ = Math.sin(t * 0.24) * 0.12;
      const shellBaseScale = 0.88;

      const shellVerts: ProjectedPoint[] = OUTER_SHELL.vertices.map((v, idx) => {
        // Subtle, mathematically coherent spherical harmonic pulse (keeps facets crisp & sculptural)
        const harmonic =
          1 +
          0.032 * Math.sin(t * 1.65 + v.y * 2.2) +
          0.018 * Math.cos(t * 1.2 + idx * 0.62);
        const scaled: Vec3 = {
          x: v.x * shellBaseScale * harmonic,
          y: v.y * shellBaseScale * harmonic,
          z: v.z * shellBaseScale * harmonic,
        };
        const rotated = rotateXYZ(scaled, shellRotX, shellRotY, shellRotZ);
        return project(rotated);
      });

      interface ShadedFace {
        pts: [ProjectedPoint, ProjectedPoint, ProjectedPoint];
        avgZ: number;
        facing: number;
        keyDiff: number;
        rimDiff: number;
        spec: number;
      }

      const classifyShellFaces = () => {
        const backFaces: ShadedFace[] = [];
        const frontFaces: ShadedFace[] = [];

        for (const [i0, i1, i2] of OUTER_SHELL.faces) {
          const p0 = shellVerts[i0];
          const p1 = shellVerts[i1];
          const p2 = shellVerts[i2];

          const centroid: Vec3 = {
            x: (p0.v3.x + p1.v3.x + p2.v3.x) / 3,
            y: (p0.v3.y + p1.v3.y + p2.v3.y) / 3,
            z: (p0.v3.z + p1.v3.z + p2.v3.z) / 3,
          };
          const normal = normalize(
            cross(sub(p1.v3, p0.v3), sub(p2.v3, p0.v3))
          );
          const toCam = normalize({
            x: -centroid.x,
            y: -centroid.y,
            z: cameraDist - centroid.z,
          });
          const facing = dot(normal, toCam);

          const keyDiff = Math.max(0, dot(normal, KEY_LIGHT));
          const rimDiff = Math.max(0, dot(normal, RIM_LIGHT));
          const halfVec = normalize({
            x: KEY_LIGHT.x + toCam.x,
            y: KEY_LIGHT.y + toCam.y,
            z: KEY_LIGHT.z + toCam.z,
          });
          const spec = Math.pow(Math.max(0, dot(normal, halfVec)), 18);

          const face: ShadedFace = {
            pts: [p0, p1, p2],
            avgZ: centroid.z,
            facing,
            keyDiff,
            rimDiff,
            spec,
          };
          if (facing > 0) {
            frontFaces.push(face);
          } else {
            backFaces.push(face);
          }
        }

        backFaces.sort((a, b) => a.avgZ - b.avgZ);
        frontFaces.sort((a, b) => a.avgZ - b.avgZ);
        return { backFaces, frontFaces };
      };

      const { backFaces, frontFaces } = classifyShellFaces();

      // 3a. Back-facing translucent shell facets (subtle architectural interior depth)
      for (const f of backFaces) {
        const [a, b, c] = f.pts;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(226, 234, 246, 0.22)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.16)';
        ctx.lineWidth = 0.65;
        ctx.stroke();
      }

      // 4. Solid Studio-Lit Inner Faceted Prism (counter-rotating machined obsidian-sapphire gemstone)
      const coreScale = 0.51;
      const coreRotX = -0.35 - t * 0.42;
      const coreRotY = -t * 0.72 + 0.6;
      const coreRotZ = 0.25 + Math.cos(t * 0.45) * 0.16;

      const coreVerts: ProjectedPoint[] = INNER_CORE.vertices.map((v) => {
        const rotated = rotateXYZ(
          { x: v.x * coreScale, y: v.y * coreScale, z: v.z * coreScale },
          coreRotX,
          coreRotY,
          coreRotZ
        );
        return project(rotated);
      });

      const visibleCoreFaces: ShadedFace[] = [];
      for (const [i0, i1, i2] of INNER_CORE.faces) {
        const p0 = coreVerts[i0];
        const p1 = coreVerts[i1];
        const p2 = coreVerts[i2];

        const centroid: Vec3 = {
          x: (p0.v3.x + p1.v3.x + p2.v3.x) / 3,
          y: (p0.v3.y + p1.v3.y + p2.v3.y) / 3,
          z: (p0.v3.z + p1.v3.z + p2.v3.z) / 3,
        };
        const normal = normalize(cross(sub(p1.v3, p0.v3), sub(p2.v3, p0.v3)));
        const toCam = normalize({
          x: -centroid.x,
          y: -centroid.y,
          z: cameraDist - centroid.z,
        });
        const facing = dot(normal, toCam);
        if (facing <= 0) continue;

        const keyDiff = Math.max(0, dot(normal, KEY_LIGHT));
        const rimDiff = Math.max(0, dot(normal, RIM_LIGHT));
        const topDiff = Math.max(0, dot(normal, TOP_FILL));
        const halfVec = normalize({
          x: KEY_LIGHT.x + toCam.x,
          y: KEY_LIGHT.y + toCam.y,
          z: KEY_LIGHT.z + toCam.z,
        });
        const spec = Math.pow(Math.max(0, dot(normal, halfVec)), 14);

        visibleCoreFaces.push({
          pts: [p0, p1, p2],
          avgZ: centroid.z,
          facing,
          keyDiff: Math.min(1, keyDiff * 0.85 + topDiff * 0.25),
          rimDiff,
          spec,
        });
      }

      visibleCoreFaces.sort((a, b) => a.avgZ - b.avgZ);

      for (const f of visibleCoreFaces) {
        const [a, b, c] = f.pts;

        // Physically inspired anodized obsidian-to-sapphire studio shading
        const baseR = 11 + f.keyDiff * 36 + f.rimDiff * 14 + f.spec * 170;
        const baseG = 18 + f.keyDiff * 66 + f.rimDiff * 86 + f.spec * 185;
        const baseB = 38 + f.keyDiff * 142 + f.rimDiff * 135 + f.spec * 175;

        const r = Math.min(255, Math.round(baseR));
        const g = Math.min(255, Math.round(baseG));
        const bl = Math.min(255, Math.round(baseB));

        // Subtle face gradient for studio depth across each triangular facet
        const grad = ctx.createLinearGradient(a.x, a.y, (b.x + c.x) * 0.5, (b.y + c.y) * 0.5);
        grad.addColorStop(0, `rgb(${Math.min(255, r + 14)}, ${Math.min(255, g + 16)}, ${Math.min(255, bl + 18)})`);
        grad.addColorStop(1, `rgb(${Math.max(8, r - 8)}, ${Math.max(12, g - 10)}, ${Math.max(24, bl - 10)})`);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        // Crisp machined facet bevel highlight along edges
        const edgeAlpha = 0.28 + f.spec * 0.55 + f.keyDiff * 0.22;
        ctx.strokeStyle = `rgba(186, 214, 255, ${Math.min(0.85, edgeAlpha).toFixed(3)})`;
        ctx.lineWidth = 0.7;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }

      // 5. Front-facing Frosted-Glass Geodesic Shell (Fresnel glass sheen + razor-sharp architectural edges)
      for (const f of frontFaces) {
        const [a, b, c] = f.pts;
        const fresnel = Math.pow(Math.max(0, 1 - f.facing), 1.65);

        // Crystal-clear center so the inner core shines cleanly; luminous optical frost at glancing angles
        const glassAlpha = 0.045 + fresnel * 0.24 + f.spec * 0.32;
        const r = Math.min(255, Math.round(226 + f.keyDiff * 24 + f.spec * 29));
        const g = Math.min(255, Math.round(236 + f.keyDiff * 16 + f.spec * 19));
        const bl = Math.min(255, Math.round(252 + f.spec * 3));

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = `rgba(${r}, ${g}, ${bl}, ${Math.min(0.68, glassAlpha).toFixed(3)})`;
        ctx.fill();

        // Crisp obsidian-slate structural hairline edge with specular sheen on bright facets
        const edgeIsBright = f.spec > 0.22;
        ctx.strokeStyle = edgeIsBright
          ? `rgba(255, 255, 255, ${(0.55 + f.spec * 0.35).toFixed(3)})`
          : `rgba(15, 23, 42, ${(0.18 + f.facing * 0.34).toFixed(3)})`;
        ctx.lineWidth = edgeIsBright ? 0.95 : 0.78;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }

      // 5b. Precision micro-machined geodesic vertices (crisp architectural pin-nodes, zero fuzzy blobs)
      const sortedShellVerts = [...shellVerts].sort((a, b) => a.z - b.z);
      for (const v of sortedShellVerts) {
        const depthT = Math.max(0, Math.min(1, (v.z + 0.92) / 1.84));
        const r = (0.95 + depthT * 0.95) * v.p;

        if (depthT > 0.45) {
          // Subtle porcelain ring knockout so vertices sit cleanly on glass intersections
          ctx.beginPath();
          ctx.arc(v.x, v.y, r + 0.7, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(248, 250, 252, ${(depthT * 0.75).toFixed(3)})`;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(v.x, v.y, r, 0, Math.PI * 2);
        const nodeColor: RGB = depthT > 0.56 ? [11, 17, 32] : [51, 65, 85];
        ctx.fillStyle = rgba(nodeColor, 0.32 + depthT * 0.68);
        ctx.fill();
      }

      // 6. Front halves of gimbal rings + front vernier markers (passing cleanly in front of sculpture)
      drawPrecisionRingHalf(
        innerRingPts,
        true,
        innerHuePhase,
        1.15,
        0.34,
        0.74,
        false,
        innerR,
        innerTiltX,
        innerTiltY,
        innerTiltZ
      );
      drawPrecisionRingHalf(
        outerRingPts,
        true,
        outerHuePhase,
        1.45,
        0.44,
        0.92,
        true,
        outerR,
        outerTiltX,
        outerTiltY,
        outerTiltZ
      );

      drawVernierNode(
        innerR,
        innerMarkerA,
        innerTiltX,
        innerTiltY,
        innerTiltZ,
        [15, 23, 42],
        true
      );
      drawVernierNode(
        outerR,
        outerMarkerA,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        [37, 99, 235],
        true
      );
      drawVernierNode(
        outerR,
        outerMarkerB,
        outerTiltX,
        outerTiltY,
        outerTiltZ,
        [14, 165, 233],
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
      className="w-full pt-[14vh] sm:pt-[17vh] pb-14 px-4 flex flex-col items-center text-center"
    >
      {/* Box-free studio-lit 3D faceted crystal & precision armillary sculpture */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="w-[180px] h-[180px] mb-2 select-none pointer-events-none"
      />

      {/* Crisp Editorial Title */}
      <h2 className="font-display text-[17px] sm:text-[18px] font-semibold text-[#0B1120] tracking-[-0.025em]">
        {targetLabel
          ? `Analyzing ${targetLabel}`
          : isDepartment
          ? 'Analyzing Department'
          : 'Analyzing Research Profile'}
      </h2>

      {/* Precision Optical Hairline Progress Rail */}
      <div
        aria-hidden="true"
        className="mt-4 w-48 sm:w-56 h-[2px] rounded-full bg-slate-200/90 overflow-hidden relative"
      >
        <div className="scholar-rail-sweep scholar-rail-chromatic absolute inset-y-0 left-0 w-3/5 rounded-full" />
      </div>

      {/* Understated Phased Status Line */}
      <p
        key={phaseIndex}
        className="scholar-phase-fade mt-3.5 text-[12.5px] font-medium text-slate-500 h-4 tracking-[-0.005em]"
      >
        {LOADING_PHASES[phaseIndex]}
      </p>

      {/* Quiet Unboxed Cancel Action */}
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
