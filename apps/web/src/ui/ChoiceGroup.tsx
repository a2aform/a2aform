import { useId, useRef, type HTMLAttributes } from "react";

type Choice = {
  value: string;
  label: string;
  fullLabel?: string;
  disabled?: boolean;
  lang?: string;
};

interface ChoiceGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  label: string;
  value: string;
  options: readonly Choice[];
  onChange: (value: string) => void;
  disabled?: boolean;
  clearLabel?: string;
  variant?: "field" | "filter" | "language";
}

/** Native radio navigation, with a separate name for every rendered row. */
export function ChoiceGroup({
  label, value, options, onChange, disabled, clearLabel,
  variant = "field", className = "", ...props
}: ChoiceGroupProps) {
  const name = useId();
  const group = useRef<HTMLDivElement>(null);
  return (
    <div
      {...props}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      tabIndex={-1}
      ref={group}
      className={`a2a-choices a2a-choices-${variant} ${className}`}
    >
      {options.map((option) => (
        <label className="a2a-choice" key={option.value} title={option.fullLabel} lang={option.lang}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            aria-label={option.fullLabel}
            disabled={disabled || option.disabled}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.click();
              }
            }}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {clearLabel && value && !disabled && (
        <button
          type="button"
          className="a2a-choice-clear"
          onClick={() => {
            const first = group.current?.querySelector<HTMLInputElement>("input:enabled");
            onChange("");
            first?.focus();
          }}
        >
          {clearLabel}
        </button>
      )}
    </div>
  );
}
