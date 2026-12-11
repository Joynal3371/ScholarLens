import React, { useEffect, useRef, useState } from 'react';

interface ScholarProfileLoadingVisualizerProps {
  targetLabel?: string;
  scholarUserId?: string;
  isDepartment?: boolean;
  onCancel?: () => void;
}

const RESEARCHER_PHASES = [
  'Retrieving publication records',
  'Indexing journal quartiles & impact factors',
  'Mapping institutional collaborations',
  'Compiling bibliometric summary',
];

const DEPARTMENT_PHASES = [
  'Aggregating faculty publications',
  'Cross-referencing journal impact & quartiles',
  'Mapping institutional collaboration network',
  'Compiling department analytics dossier',
];

interface FieldParticle {
  // Normalized anchor coordinates in [0, 1] x [0, 1]
  u: number;
  v: number;
  // Individual slow-motion drift phases
  phaseA: number;
  phaseB: number;
  driftRadius: number;
  baseSize: number;
  colorJitter: number;
}

// Antigravity chromatic palette stops (angle around wave crest -> crisp RGB)
const SPECTRUM_STOPS: [number, number, number][] = [
  [37, 99, 235],   // Royal Cobalt Blue (top / top-right)
  [59, 130, 246],  // Luminous Azure
  [250, 204, 21],  // Solar Gold (right / lower-right)
  [249, 115, 22],  // Vivid Coral Orange
  [239, 68, 68],   // Vermilion Red
  [219, 39, 119],  // Rose Magenta (bottom / lower-left)
  [124, 58, 237],  // Deep Violet
  [79, 70, 229],   // Indigo (left / upper-left)
];

function sampleSpectrum(tNorm: number): [number, number, number] {
  const wrapped = ((tNorm % 1) + 1) % 1;
  const scaled = wrapped * SPECTRUM_STOPS.length;
  const i0 = Math.floor(scaled) % SPECTRUM_STOPS.length;
  const i1 = (i0 + 1) % SPECTRUM_STOPS.length;
  const frac = scaled - Math.floor(scaled);
  // Smoothstep blend for silky color transitions
  const s = frac * frac * (3 - 2 * frac);
  const c0 = SPECTRUM_STOPS[i0];
  const c1 = SPECTRUM_STOPS[i1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * s),
    Math.round(c0[1] + (c1[1] - c0[1]) * s),
    Math.round(c0[2] + (c1[2] - c0[2]) * s),
  ];
}

// Deterministic pseudo-random generator so initial distribution is organic yet balanced
function createSeededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildAntigravityParticles(count: number): FieldParticle[] {
  const rng = createSeededRng(42071);
  const particles: FieldParticle[] = [];

  // Stratified jittered grid covers the entire screen seamlessly without clumping or rigid grid look
  const cols = Math.round(Math.sqrt(count * 1.68));
  const rows = Math.max(12, Math.round(count / cols));

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = (c + 0.14 + rng() * 0.72) / cols;
      const v = (r + 0.14 + rng() * 0.72) / rows;
      particles.push({
        u,
        v,
        phaseA: rng() * Math.PI * 2,
        phaseB: rng() * Math.PI * 2,
        driftRadius: 4 + rng() * 9,
        baseSize: 0.75 + rng() * 0.55,
        colorJitter: (rng() - 0.5) * 0.045,
      });
    }
  }
  return particles;
}

export const ScholarProfileLoadingVisualizer: React.FC<
  ScholarProfileLoadingVisualizerProps
> = ({ targetLabel, isDepartment = false, onCancel }) => {
  const [phaseIndex, setPhaseIndex] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const phases = isDepartment ? DEPARTMENT_PHASES : RESEARCHER_PHASES;

  useEffect(() => {
    setPhaseIndex(0);
    const interval = window.setInterval(() => {
      setPhaseIndex((prev) => (prev + 1) % phases.length);
    }, 2600);
    return () => window.clearInterval(interval);
  }, [phases.length]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();

    // Scale particle count cleanly to viewport area for crisp Antigravity density
    const targetCount = width < 640 ? 420 : 760;
    const particles = buildAntigravityParticles(targetCount);

    // Optional gentle cursor attraction so the field feels alive if user moves cursor
    const pointer = {
      x: width * 0.54,
      y: height * 0.48,
      active: false,
      smoothX: width * 0.54,
      smoothY: height * 0.48,
    };

    const handlePointerMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };
    const handlePointerLeave = () => {
      pointer.active = false;
    };

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerleave', handlePointerLeave);

    let rafId = 0;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      // Very smooth, meditative slow-motion clock
      const t = prefersReducedMotion ? 1.8 : (now - startTime) * 0.001;

      const minDim = Math.min(width, height);

      // Slow-motion choreographed Antigravity focal center gliding gently across the viewport
      const autoCenterX =
        width * (0.5 + 0.18 * Math.sin(t * 0.24) + 0.06 * Math.cos(t * 0.41));
      const autoCenterY =
        height * (0.5 + 0.14 * Math.cos(t * 0.19) + 0.05 * Math.sin(t * 0.33));

      const targetX = pointer.active
        ? autoCenterX * 0.55 + pointer.x * 0.45
        : autoCenterX;
      const targetY = pointer.active
        ? autoCenterY * 0.55 + pointer.y * 0.45
        : autoCenterY;

      // Silky damped follow
      pointer.smoothX += (targetX - pointer.smoothX) * 0.035;
      pointer.smoothY += (targetY - pointer.smoothY) * 0.035;

      const waveCx = pointer.smoothX;
      const waveCy = pointer.smoothY;

      // Primary breathing ring radius + gentle secondary trailing echo ring
      const primaryRadius =
        minDim * (0.34 + 0.095 * Math.sin(t * 0.42));
      const primaryBandWidth = minDim * 0.22;

      const echoRadius =
        minDim * (0.54 + 0.11 * Math.cos(t * 0.31 + 1.1));
      const echoBandWidth = minDim * 0.16;

      // Global subtle hue rotation over time so the whole chromatic field evolves in slow motion
      const hueShift = t * 0.032;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Pure crisp white Antigravity canvas with barely perceptible atmospheric tint
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        // Slow zero-gravity collective drift
        const baseX = p.u * width;
        const baseY = p.v * height;
        const driftX =
          Math.sin(t * 0.45 + p.phaseA + p.v * 3.1) * p.driftRadius;
        const driftY =
          Math.cos(t * 0.38 + p.phaseB + p.u * 2.8) * p.driftRadius;

        const px = baseX + driftX;
        const py = baseY + driftY;

        const dx = px - waveCx;
        const dy = py - waveCy;
        const dist = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx);

        // Organic harmonic undulation along the ring perimeter so it feels fluid, never a stiff compass circle
        const radialWobble =
          minDim *
          (0.036 * Math.sin(angle * 2 + t * 0.52) +
            0.022 * Math.cos(angle * 3 - t * 0.38));

        const dPrimary = (dist - (primaryRadius + radialWobble)) / primaryBandWidth;
        const primaryEnergy = Math.exp(-(dPrimary * dPrimary) * 1.65);

        const dEcho = (dist - (echoRadius - radialWobble * 0.7)) / echoBandWidth;
        const echoEnergy = Math.exp(-(dEcho * dEcho) * 2.1) * 0.42;

        // Soft interior ambient shimmer inside the ring
        const innerFade =
          dist < primaryRadius
            ? Math.max(0, 1 - dist / Math.max(1, primaryRadius)) * 0.14
            : 0;

        const energy = Math.min(1, primaryEnergy + echoEnergy + innerFade);

        // Slight radial magnetic push away from wave crest for collective antigravity liftoff feel
        const push = energy * 14 * Math.sin((dist - primaryRadius) * 0.012);
        const ux = dist > 0.001 ? dx / dist : 1;
        const uy = dist > 0.001 ? dy / dist : 0;
        const x = px + ux * push;
        const y = py + uy * push;

        if (energy < 0.075) {
          // Quiet background micro-dot floating gently across the white canvas
          const r = p.baseSize * 0.95;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(148, 163, 184, 0.36)';
          ctx.fill();
          continue;
        }

        // Compute vivid Antigravity spectral color from angular position + slow temporal rotation
        const angleNorm = (angle + Math.PI) / (Math.PI * 2);
        const [rC, gC, bC] = sampleSpectrum(
          angleNorm + hueShift + p.colorJitter + dist * 0.00028
        );

        // Smooth blend from cool slate dot -> vibrant chromatic micro-dash aligned along the wave field
        const dashLength = 1.6 + energy * energy * 7.2;
        const dashThickness = 1.2 + energy * 1.45;
        const alpha = 0.24 + energy * 0.76;

        // Subtle swirl tilt so dashes orient tangentially/radially like the Antigravity screenshots
        const swirlOffset = 0.22 * Math.sin(t * 0.45 + dist * 0.006);
        const drawAngle = angle + swirlOffset;

        const halfLen = dashLength * 0.5;
        const cosA = Math.cos(drawAngle);
        const sinA = Math.sin(drawAngle);

        ctx.beginPath();
        ctx.moveTo(x - cosA * halfLen, y - sinA * halfLen);
        ctx.lineTo(x + cosA * halfLen, y + sinA * halfLen);
        ctx.strokeStyle = `rgba(${rC}, ${gC}, ${bC}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = dashThickness;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, []);

  return (
    <div
      data-testid="scholar-loading-visualizer"
      role="status"
      aria-live="polite"
      aria-label="Loading"
      className="fixed inset-0 z-40 flex flex-col items-center justify-center px-6 text-center overflow-hidden bg-white"
    >
      {/* Full-viewport Antigravity slow-motion chromatic particle field */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 w-full h-full select-none pointer-events-none"
      />

      {/* Seamless soft radial legibility veil directly behind center typography (zero box border) */}
      <div
        aria-hidden="true"
        className="antigravity-center-veil pointer-events-none absolute w-[min(92vw,540px)] h-[260px] rounded-full"
      />

      {/* Floating Typographic Centerpiece */}
      <div className="relative z-10 flex flex-col items-center max-w-lg">
        <h2 className="font-display text-2xl sm:text-[2rem] font-semibold text-[#0B1120] tracking-[-0.03em] leading-tight text-balance">
          {targetLabel
            ? `Analyzing ${targetLabel}`
            : isDepartment
            ? 'Analyzing Department'
            : 'Analyzing Research Profile'}
        </h2>

        {/* Chromatic Hairline Sweep Rail */}
        <div
          aria-hidden="true"
          className="mt-5 w-52 sm:w-64 h-[2.5px] rounded-full bg-slate-200/80 overflow-hidden relative"
        >
          <div className="scholar-rail-sweep scholar-rail-chromatic absolute inset-y-0 left-0 w-1/2 rounded-full" />
        </div>

        {/* Quiet Phased Status Line */}
        <p
          key={phaseIndex}
          className="scholar-phase-fade mt-4 text-xs sm:text-sm text-slate-600 font-medium h-5"
        >
          {phases[phaseIndex]}
        </p>

        {/* Quiet Cancel Action */}
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="mt-7 px-4 py-1.5 text-xs font-medium text-slate-500 hover:text-[#0B1120] bg-white/80 hover:bg-white border border-slate-200/90 rounded-full transition-colors cursor-pointer"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
};
