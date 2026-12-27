import React from "react";

const symbols: Record<string, string> = {
  onboarding: "M3 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 6v6m-3-3h6",
  supplier: "M3 21h18M5 21V4h10v17M15 10h5v11M8 8h1m2 0h1M8 12h1m2 0h1M9 21v-5h2v5",
  relocation: "M2 11 12 3l10 8M5 9v12h5v-7h4v7h5V9",
  event: "M4 6h16v15H4zM8 3v5m8-5v5M4 11h16m-12 5 3 2 5-4",
  "travel-expense": "M3 8h18v12H3zM8 8V4h8v4M3 13h18M10 13v2h4v-2",
  leave: "M12 3a9 9 0 1 0 .01 0ZM12 7v5l4 2",
};

export function TemplateSymbol({ id }: { id: string }) {
  return (
    <span className="a2a-template-symbol" data-symbol={id}>
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
        <path d={symbols[id] ?? "M5 3h10l4 4v14H5zM9 11h6m-6 5h4M14 3v5h5"} />
      </svg>
    </span>
  );
}
