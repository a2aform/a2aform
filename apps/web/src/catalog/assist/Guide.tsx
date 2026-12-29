import { useState, useRef } from "react";
import { ArrowUpRight, Check, ChevronRight, Copy, Download, Sparkles } from "lucide-react";
import { useI18n } from "../../i18n";
import { saveFile } from "./draftFields";
import { msg } from "./words";
import type { HelpResult } from "./interpret";

export function Guide({
  result,
  go,
  showTitle = true,
}: {
  result: HelpResult;
  go: (path: string) => void;
  showTitle?: boolean;
}) {
  const { locale } = useI18n();
  const m = msg(locale);
  const [done, setDone] = useState<Set<number>>(() => new Set());
  const isReturn = result.kind === "return";
  const lines = result.items.map(
    (row, i) => (done.has(i) ? "[x] " : "[ ] ") + row.label + " — " + row.detail,
  );
  return (
    <div className="help-guide">
      {showTitle && <h1>{result.title}</h1>}
      <p className="help-hint">{result.hint}</p>
      {result.items.length > 0 && (
        <>
          <div className="help-line">
            <h2>{m("checks")}</h2>
            <span aria-live="polite">
              {done.size} / {result.items.length}
            </span>
          </div>
          <div className="help-checks">
            {result.items.map((row, i) => (
              <label key={i} className={done.has(i) ? "is-done" : ""}>
                <input
                  type="checkbox"
                  checked={done.has(i)}
                  onChange={() =>
                    setDone((old) => {
                      const next = new Set(old);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      return next;
                    })
                  }
                />
                <span>
                  <strong>{row.label}</strong>
                  {row.evidence && <q>{row.evidence}</q>}
                  <span>{row.detail}</span>
                </span>
              </label>
            ))}
          </div>
          {done.size === result.items.length && (
            <p role="status" className="help-success">
              <Check size={16} />
              {m(isReturn ? "finish" : "review")}
            </p>
          )}
        </>
      )}
      <div className="help-actions">
        {result.scenarioId && (
          <button className="help-primary" onClick={() => go("/simulate/" + result.scenarioId)}>
            {m("further")}
            <ChevronRight size={16} />
          </button>
        )}
        {result.sourceUrl && (
          <a
            className={result.scenarioId ? "" : "help-primary"}
            href={result.sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            {m("official")}
            <ArrowUpRight size={15} />
          </a>
        )}
        {result.items.length > 0 && (
          <button
            onClick={() =>
              saveFile(
                "A2A-checklist.txt",
                [result.title, result.hint, "", ...lines].join("\n"),
                "text/plain;charset=utf-8",
              )
            }
          >
            <Download size={16} />
            {m("saveList")}
          </button>
        )}
        {result.query && !result.scenarioId && !result.sourceUrl && (
          <button onClick={() => go("/catalog?q=" + encodeURIComponent(result.query))}>{m("related")}</button>
        )}
      </div>
    </div>
  );
}

export function PrivateHandoff({ result, hasFile }: { result: HelpResult; hasFile: boolean }) {
  const { locale } = useI18n();
  const m = msg(locale);
  const [status, setStatus] = useState<"ready" | "copyFail">();
  const area = useRef<HTMLTextAreaElement>(null);
  // Do not seed this with the input, filename, original evidence or answers.
  const seed = [
    m("ask"),
    result.kind === "unknown" ? "" : result.title,
    result.sourceUrl,
    ...(result.kind === "return" ? result.items.map((r) => r.label) : []),
    hasFile ? m("fileName") : "",
  ]
    .filter(Boolean)
    .join("\n");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(area.current?.value ?? seed);
      setStatus("ready");
    } catch {
      area.current?.select();
      setStatus("copyFail");
    }
  };
  return (
    <details className="help-disclose">
      <summary>
        <Sparkles size={17} />
        {m("ai")}
      </summary>
      <p className="help-muted">{m("share")}</p>
      <textarea
        ref={area}
        key={seed}
        rows={5}
        aria-label={m("share")}
        defaultValue={seed}
        onChange={() => setStatus(undefined)}
      />
      <div className="help-actions">
        <button onClick={copy}>
          <Copy size={15} />
          {m("copy")}
        </button>
        <span role="status">{status && m(status)}</span>
      </div>
    </details>
  );
}
