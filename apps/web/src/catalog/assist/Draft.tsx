import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ArrowRight, Check, Download } from "lucide-react";
import { useI18n } from "../../i18n";
import type { LocalDocument, LocalField } from "./document";
import { fieldTip, problem, saveFile, translatedLabel } from "./draftFields";
import { msg } from "./words";

type Props = {
  fields: LocalField[];
  documentData?: LocalDocument;
  onDirty: (dirty: boolean) => void;
};

export function Draft({ fields, documentData, onDirty }: Props) {
  const { locale } = useI18n();
  const m = msg(locale);
  const [index, setIndex] = useState(() => {
    const started = fields.some((f) => (f.type === "checkbox" ? f.value === "true" : !!f.value.trim()));
    return started
      ? Math.max(
          0,
          fields.findIndex((f) => problem(f, f.value)),
        )
      : 0;
  });
  const [review, setReview] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.id, f.value])));
  const pdf = documentData?.exportPdf;
  const [attempted, setAttempted] = useState(false);
  const errors = fields.filter((f) => problem(f, values[f.id] ?? ""));
  const update = (f: LocalField, v: string) => {
    setValues((prev) => ({ ...prev, [f.id]: v }));
    setChecked(false);
    setFailed(false);
    onDirty(true);
  };
  const move = (n: number) => {
    setIndex(n);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("input,select,textarea")?.focus());
  };
  const check = () => {
    setReview(true);
    setAttempted(true);
    setChecked(true);
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  };
  useEffect(() => {
    if (checked && !errors.length) box.current?.querySelector<HTMLElement>("[data-export]")?.focus();
  }, [checked, errors.length]);
  const saveText = () => {
    saveFile(
      "A2A-draft.txt",
      fields.map((f) => f.label + "  " + values[f.id]).join("\n"),
      "text/plain;charset=utf-8",
    );
    onDirty(false);
  };
  const download = async () => {
    if (!pdf) {
      saveText();
      return;
    }
    setFailed(false);
    setBusy(true);
    try {
      saveFile("A2A-filled.pdf", new Uint8Array(await pdf(values)), "application/pdf");
      onDirty(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="help-draft" ref={box}>
      <div className="help-line">
        <h2>{m(pdf ? "blank" : "prepare")}</h2>
        {!review && (
          <span>
            {index + 1} / {fields.length}
          </span>
        )}
      </div>
      <p className="help-muted">{m(pdf ? "preserve" : "draftNote")}</p>
      {!review && <progress value={index + 1} max={fields.length} />}
      {fields.map((f, i) => {
        if (index !== i && !review) return null;
        const id = "entry-" + i;
        const value = values[f.id] ?? "";
        const error = attempted && problem(f, value);
        const tip = fieldTip(f.label, locale);
        const common = {
          id,
          disabled: busy,
          "aria-invalid": Boolean(error),
          "aria-describedby": error ? id + "-err" : tip ? id + "-tip" : undefined,
          required: f.required,
        };
        return (
          <div key={f.id} className="help-field">
            <label htmlFor={id}>
              {translatedLabel(f.label, locale)} {f.required && <small>{m("required")}</small>}
            </label>
            {tip && (
              <p id={id + "-tip"} className="help-muted">
                {tip}
              </p>
            )}
            {f.type === "checkbox" ? (
              <input
                {...common}
                type="checkbox"
                checked={value === "true"}
                onChange={(ev) => update(f, String(ev.target.checked))}
              />
            ) : f.type === "select" ? (
              <select {...common} value={value} onChange={(ev) => update(f, ev.target.value)}>
                <option value="">{m("choose")}</option>
                {f.options?.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            ) : f.multiline ? (
              <textarea
                {...common}
                value={value}
                maxLength={f.maxLength}
                onChange={(ev) => update(f, ev.target.value)}
              />
            ) : (
              <input
                {...common}
                autoComplete="off"
                value={value}
                maxLength={f.maxLength}
                onChange={(ev) => update(f, ev.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  if (index < fields.length - 1 && !review) move(index + 1);
                  else check();
                }}
              />
            )}
            {error && (
              <p id={id + "-err"} className="help-error">
                {m(error)}
              </p>
            )}
          </div>
        );
      })}
      {checked && !errors.length && (
        <p className="help-success" role="status">
          {m("confirm")}
        </p>
      )}
      {failed && (
        <p className="help-error" role="alert">
          {m("exportFail")}
        </p>
      )}
      <div className="help-actions">
        {!review && index > 0 && (
          <button onClick={() => move(index - 1)}>
            <ChevronLeft size={16} />
            {m("back")}
          </button>
        )}
        {!review && index < fields.length - 1 ? (
          <>
            <button className="help-primary" onClick={() => move(index + 1)}>
              {m("next")}
              <ArrowRight size={16} />
            </button>
            <button className="help-text" onClick={() => setReview(true)}>
              {m("complete")}
            </button>
          </>
        ) : !checked || errors.length ? (
          <button className="help-primary" onClick={check}>
            <Check size={16} />
            {m("check")}
          </button>
        ) : (
          <button data-export className="help-primary" disabled={busy} onClick={download}>
            <Download size={16} />
            {m(pdf ? "export" : "exportTxt")}
          </button>
        )}
        {(pdf || !checked || errors.length > 0) && review && (
          <button disabled={busy} className="help-text" onClick={saveText}>
            {m("exportTxt")}
          </button>
        )}
      </div>
    </div>
  );
}
