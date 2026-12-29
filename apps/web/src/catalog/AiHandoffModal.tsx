import React, { useMemo, useRef, useState } from "react";
import type { FormDefinitionSpec } from "@a2aform/contracts";
import { resolveLocalizedText, useI18n } from "../i18n";
import { Button, Modal } from "../ui";
import { IconCheck, IconCopy } from "../ui/Icons";
import { msg } from "./assist/words";
import type { Manifest } from "../applicant/types";

export interface AiHandoffModalProps {
  open: boolean;
  onClose: () => void;
  pageUrl: string;
  title: string;
  purpose?: string;
  definition?: FormDefinitionSpec;
  manifest?: Manifest;
}

export function AiHandoffModal({
  open,
  onClose,
  pageUrl,
  title,
  purpose,
  definition,
  manifest,
}: AiHandoffModalProps): React.ReactElement | null {
  const { locale, t } = useI18n();
  const m = msg(locale);
  const [mode, setMode] = useState<"prompt" | "structured" | "mcp" | "a2a">("prompt");
  const [status, setStatus] = useState<"ready" | "copyFail">();
  const area = useRef<HTMLTextAreaElement>(null);
  const origin = typeof window === "undefined" ? "https://a2aform.com" : window.location.origin;
  const fields = useMemo(() => {
    const names: string[] = [];
    const structured: string[] = [];
    const add = (label: string, key: string, required: boolean, choices?: string[]) => {
      names.push(label + (required ? " (" + m("required") + ")" : ""));
      structured.push([key, label, choices?.join(" | ")].filter(Boolean).join(" — "));
    };
    if (definition) {
      for (const f of definition.fields) {
        if (f.webOnly || f.aiAssistAllowed === false) continue;
        add(
          resolveLocalizedText(f.label, locale, definition.defaultLocale).text,
          f.key,
          !!f.required,
          f.options?.map((o) => o.value),
        );
      }
    } else if (manifest) {
      for (const f of manifest.fields) {
        if (f.webOnly || f.pasteAllowed === false) continue;
        add(
          f.label,
          f.key,
          !!f.required,
          f.options?.map((o) => o.value),
        );
      }
    }
    return { names, structured };
  }, [definition, manifest, locale]);
  const connected = !!manifest && !manifest.paused && (manifest.capabilities.mcp || manifest.capabilities.a2a);
  const intro = connected ? [m("liveAsk"), pageUrl].join("\n") : [m("ask"), title, pageUrl, purpose].filter(Boolean).join("\n");
  const prompts = {
    prompt: connected ? intro : [intro, ...fields.names].join("\n"),
    structured: [intro, m("structured"), ...fields.structured].join("\n"),
    mcp: JSON.stringify(
      { mcpServers: { a2aform: { type: "streamable-http", url: origin + "/mcp" } } },
      null,
      2,
    ),
    a2a: JSON.stringify(
      {
        pageUrl,
        universalDiscoveryEndpoint: origin + "/api/v1/agent/discover?url=" + encodeURIComponent(pageUrl),
        mcpEndpoint: origin + "/mcp",
        a2aAgentCard: origin + "/.well-known/agent-card.json",
        oauthProtectedResource: origin + "/.well-known/oauth-protected-resource",
      },
      null,
      2,
    ),
  };
  const select = (next: typeof mode) => {
    setMode(next);
    setStatus(undefined);
  };
  const close = () => {
    select("prompt");
    onClose();
  };
  const copy = async (onlyLink = false) => {
    try {
      await navigator.clipboard.writeText(onlyLink ? pageUrl : area.current?.value ?? prompts[mode]);
      setStatus("ready");
    } catch {
      area.current?.select();
      setStatus("copyFail");
    }
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={m("ai")}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t("common.close")}
          </Button>
          {connected && <Button variant="secondary" onClick={() => copy(true)}>{m("linkOnly")}</Button>}
          <Button variant="primary" onClick={() => copy()}>
            {status === "ready" ? <IconCheck size={15} /> : <IconCopy size={15} />}
            <span>{m("copy")}</span>
          </Button>
        </>
      }
    >
      <p className="a2a-small">{m(connected ? "linkedHelp" : "share")}</p>
      <textarea
        className="help-prompt"
        key={mode + pageUrl + locale}
        ref={area}
        aria-label={m("prompt")}
        defaultValue={prompts[mode]}
        onChange={() => setStatus(undefined)}
        spellCheck={false}
      />
      {status && <p role="status">{m(status)}</p>}
      <details
        className="help-advanced"
        onToggle={(e) => {
          if (!e.currentTarget.open) select("prompt");
        }}
      >
        <summary>{m("integration")}</summary>
        <div className="a2a-row">
          {(["prompt", "structured", "mcp", "a2a"] as const).map((option) =>
            (option === "structured" && !fields.names.length) ||
            (manifest && (option === "mcp" || option === "a2a") && (!connected || !manifest.capabilities[option])) ? null : (
              <Button
                key={option}
                variant={option === mode ? "primary" : "ghost"}
                size="sm"
                aria-pressed={option === mode}
                onClick={() => select(option)}
              >
                {option === "prompt" ? m("prompt") : option === "structured" ? "JSON" : option.toUpperCase()}
              </Button>
            ),
          )}
        </div>
      </details>
    </Modal>
  );
}
