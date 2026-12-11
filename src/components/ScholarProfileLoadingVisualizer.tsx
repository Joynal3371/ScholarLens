import React from 'react';

interface ScholarProfileLoadingVisualizerProps {
  targetLabel?: string;
  scholarUserId?: string;
  onCancel?: () => void;
}

const SPOKE_ANGLES = Array.from({ length: 12 }, (_, idx) => idx * 30);

export const ScholarProfileLoadingVisualizer: React.FC<
  ScholarProfileLoadingVisualizerProps
> = ({ targetLabel, onCancel }) => {
  return (
    <div
      data-testid="scholar-loading-visualizer"
      role="status"
      aria-live="polite"
      aria-label="Loading"
      className="min-h-[60vh] w-full flex flex-col items-center justify-center gap-5"
    >
      <style>{`
        @keyframes scholarRadialSpokeFade {
          0% { opacity: 0.92; }
          100% { opacity: 0.12; }
        }
      `}</style>
      <div className="w-20 h-20 rounded-2xl bg-white border border-[#E2E7F0] shadow-sm flex items-center justify-center">
        <svg
          viewBox="0 0 100 100"
          className="w-11 h-11"
          aria-hidden="true"
        >
          {SPOKE_ANGLES.map((angle, idx) => (
            <rect
              key={angle}
              x="46.5"
              y="10"
              width="7"
              height="21"
              rx="3.5"
              fill={idx % 3 === 0 ? '#1E3A8A' : '#0B1120'}
              transform={`rotate(${angle} 50 50)`}
              style={{
                opacity: 0.12,
                animation: 'scholarRadialSpokeFade 0.96s linear infinite',
                animationDelay: `${-(11 - idx) * 0.08}s`,
              }}
            />
          ))}
        </svg>
      </div>
      <div className="text-center space-y-1">
        <div className="text-sm font-semibold text-[#0B1120]">
          {targetLabel ? `Analyzing ${targetLabel}` : 'Analyzing Research Profile'}
        </div>
        <div className="text-xs text-slate-500">
          Compiling publications, journal quartiles, and collaboration metrics
        </div>
      </div>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg transition-colors cursor-pointer"
        >
          Cancel
        </button>
      )}
    </div>
  );
};
