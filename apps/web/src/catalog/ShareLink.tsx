import React, { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { Button, Modal } from "../ui";
import { IconCheck, IconCopy } from "../ui/Icons";

export function ShareLink({ id, compact = false }: { id: string; compact?: boolean }) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const url = (typeof window === "undefined" ? "" : window.location.origin) + "/catalog/" + encodeURIComponent(id);
  const label = t(state === "copied" ? "catalog.action.linkCopied" : "catalog.action.copyShareLink");

  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className={compact ? "a2a-icon-button" : undefined}
        aria-label={label}
        title={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setState("copied");
          } catch {
            setState("manual");
          }
        }}
      >
        {state === "copied" ? <IconCheck size={18} /> : <IconCopy size={17} />}
        <span role="status" className={compact ? "a2a-sr-only" : undefined}>{label}</span>
      </Button>
      <Modal open={state === "manual"} title={t("catalog.action.copyManually")} onClose={() => setState("idle")}>
        <input className="a2a-input" aria-label={label} readOnly value={url} onFocus={(event) => event.target.select()} />
      </Modal>
    </>
  );
}
