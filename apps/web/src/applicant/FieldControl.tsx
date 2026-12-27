import type { ReactNode } from "react";

/** Only individual controls can be targeted by a label's htmlFor. */
export function FieldLabel({ htmlFor, children }: { htmlFor?: string; children: ReactNode }) {
  return htmlFor ? (
    <label className="a2a-label" htmlFor={htmlFor}>{children}</label>
  ) : (
    <span className="a2a-label">{children}</span>
  );
}

/** Move directly to a usable choice so arrow keys work after jumping from a validation error. */
export function focusField(id: string) {
  const field = document.getElementById(id);
  if (!field) return;
  const target = field.getAttribute("role") === "radiogroup"
    ? field.querySelector<HTMLInputElement>('input[type="radio"]:checked:enabled')
      ?? field.querySelector<HTMLInputElement>('input[type="radio"]:enabled')
      ?? field
    : field;
  field.scrollIntoView({ behavior: "smooth", block: "center" });
  target.focus({ preventScroll: true });
}
