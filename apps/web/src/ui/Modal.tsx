import React, { useEffect, useId, useRef } from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import type { ModalProps } from "./types";

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  initialFocusRef,
  returnFocusTo,
}: ModalProps): React.ReactElement | null {
  const { t } = useI18n();
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const previousScrollYRef = useRef<number>(0);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      returnFocusTo ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    previousScrollYRef.current = typeof window !== "undefined" ? window.scrollY : 0;

    const target = initialFocusRef?.current ?? headingRef.current;
    target?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: previousScrollYRef.current });
      }
      previousFocusRef.current?.focus();
    };
  }, [open, onClose, initialFocusRef, returnFocusTo]);

  if (!open) return null;

  return (
    <div
      className="a2a-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="a2a-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="a2a-row-between">
          <h2 id={titleId} ref={headingRef} tabIndex={-1}>
            {title}
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("common.close")}>
            {t("common.close")}
          </Button>
        </div>
        <div className="a2a-stack">{children}</div>
        {footer ? <div className="a2a-row">{footer}</div> : null}
      </div>
    </div>
  );
}
