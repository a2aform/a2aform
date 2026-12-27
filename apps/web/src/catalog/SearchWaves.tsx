import React from "react";

// Each ribbon is one SVG group so motion only changes two transforms.
export function SearchWaves() {
  return (
    <svg
      className="a2a-search-waves" aria-hidden="true" focusable="false"
      viewBox="0 0 860 420" preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="a2a-wave" x1="0" x2="1" y1="0" y2="0">
          <stop stopColor="#aabfff" stopOpacity="0" />
          <stop offset=".45" stopColor="#7399ff" />
          <stop offset=".73" stopColor="#6761f8" />
          <stop offset="1" stopColor="#43b4ff" />
        </linearGradient>
      </defs>
      {[0, 1].map((layer) => (
        <g key={layer} stroke="url(#a2a-wave)" fill="none">
          {Array.from({ length: 24 }, (_, i) => {
            const n = i / 23;
            const path = layer
              ? `M20 ${75 + n * 40} C390 ${-90 + n * 320} 500 ${460 - n * 430} 930 ${192 + n * 236}`
              : `M25 ${-120 + n * 170} C330 ${-80 + n * 210} 540 ${502 - n * 265} 960 ${142 + n * 290}`;
            return <path key={i} d={path} strokeWidth={i % 5 ? 0.85 : 1.5} opacity={layer ? 0.35 : 0.6} />;
          })}
        </g>
      ))}
    </svg>
  );
}
