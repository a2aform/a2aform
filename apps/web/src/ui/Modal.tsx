import React, { useEffect, useEffectEvent, useId, useRef } from "react";
import { useI18n } from "../i18n";
import { Button } from "./Button";
import { IconClose } from "./Icons";
import type { ModalProps } from "./types";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  // Inline parent handlers can change while typing. Keep focus for the entire open interval.
  const closeOnEscape = useEffectEvent(onClose);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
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
        closeOnEscape();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const nodes = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (nodes.length === 0) {
          e.preventDefault();
          headingRef.current?.focus();
          return;
        }
        const first = nodes[0]!;
        const last = nodes[nodes.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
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
  }, [open, initialFocusRef, returnFocusTo]);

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
        ref={dialogRef}
        className="a2a-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="a2a-modal-header a2a-row-between">
          <h2 id={titleId} ref={headingRef} tabIndex={-1}>
            {title}
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("common.close")}>
            <IconClose size={15} />
            <span>{t("common.close")}</span>
          </Button>
        </div>
        <div className="a2a-modal-body a2a-stack">{children}</div>
        {footer ? <div className="a2a-modal-footer a2a-row">{footer}</div> : null}
      </div>
    </div>
  );
}
