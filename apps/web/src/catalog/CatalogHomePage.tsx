import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  FileText,
  LoaderCircle,
  Paperclip,
  ShieldCheck,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { CatalogI18nBridge } from "./CatalogI18nBridge";
import { CatalogNavHeader, navigatePath } from "./CatalogNavHeader";
import { ContributionModal } from "./ContributionModal";
import { getSharedCatalogClient, type CatalogClient } from "./client";
import { interpret } from "./assist/interpret";
import { msg } from "./assist/words";
import { Guide, PrivateHandoff } from "./assist/Guide";
import { Paper } from "./assist/Paper";
import { Draft } from "./assist/Draft";
import { suggestFields } from "./assist/draftFields";
import type { LocalDocument } from "./assist/document";

export interface CatalogHomePageProps {
  onNavigate?: (to: string) => void;
  client?: CatalogClient;
}
type Session = { input: string; doc?: LocalDocument; scan?: boolean; sample?: boolean };
type ErrorKey = "addInfo" | "large" | "bad" | "limit" | "locked" | "ocrBad";

function CatalogHomePageInner({ onNavigate, client: provided }: CatalogHomePageProps): ReactElement {
  const { locale, t } = useI18n();
  const m = msg(locale);
  const client = useMemo(() => provided ?? getSharedCatalogClient(), [provided]);
  const snapshot = client.getSnapshot();
  const [contribute, setContribute] = useState(false);
  const [input, setInput] = useState("");
  const [file, setFile] = useState<File>();
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState<"busy" | "ocr">();
  const [error, setError] = useState<ErrorKey>();
  const [session, setSession] = useState<Session>();
  const [dirty, setDirty] = useState(false);
  const [turn, setTurn] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const operation = useRef<AbortController | undefined>(undefined);
  const inputText = session?.input ?? "";
  const documentText = session?.doc?.text ?? "";
  const result = useMemo(
    () => interpret((inputText + "\n" + documentText).trim(), locale),
    [inputText, documentText, locale],
  );
  const fields = useMemo(
    () =>
      session?.doc?.fields.length
        ? session.doc.fields
        : result.kind === "return" || (result.kind === "url" && !documentText)
          ? []
          : suggestFields(documentText || inputText),
    [session, inputText, documentText, result.kind],
  );
  const hasFields = fields.length > 0;
  const go = (path: string) => navigatePath(path, onNavigate);

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);
  const discard = () => !dirty || window.confirm(m("last"));
  const reset = (clear: boolean) => {
    if (!discard()) return;
    operation.current?.abort();
    setBusy(undefined);
    setDirty(false);
    setSession(undefined);
    setError(undefined);
    if (clear) {
      setInput("");
      setFile(undefined);
    }
    requestAnimationFrame(() => composer.current?.focus());
  };
  useEffect(() => {
    const home = () => reset(true);
    const guard = (ev: Event) => {
      if (!discard()) ev.preventDefault();
    };
    window.addEventListener("assist:leaving", guard);
    window.addEventListener("assist:home", home);
    return () => {
      window.removeEventListener("assist:home", home);
      window.removeEventListener("assist:leaving", guard);
    };
  });
  const view = (data: Session) => {
    setDirty(false);
    setSession(data);
    setTurn((n) => n + 1);
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      body.current?.focus();
    });
  };
  const select = (files: FileList | null) => {
    if (!files?.length || busy) return;
    setFile(undefined);
    if (files.length !== 1) {
      setError("limit");
      return;
    }
    const f = files[0]!;
    if (f.size > 12 * 1024 * 1024) {
      setError("large");
      return;
    }
    setError(undefined);
    setFile(f);
  };
  const open = async () => {
    if (busy) return;
    const text = input.trim();
    setError(undefined);
    if (!text && !file) {
      setError("addInfo");
      composer.current?.focus();
      return;
    }
    if (!file) {
      if (text.startsWith("https://") && !/\s/.test(text)) {
        try {
          const u = new URL(text);
          if (
            u.origin === window.location.origin &&
            !u.username &&
            !u.password &&
            /^\/(f|catalog|simulate)\/[a-zA-Z0-9_.-]+$/.test(u.pathname)
          ) {
            go(u.pathname);
            return;
          }
        } catch {
          /* a partial link can still be explained below */
        }
      }
      view({ input: text });
      return;
    }
    const ctl = new AbortController();
    operation.current = ctl;
    setBusy("busy");
    let scan = false;
    try {
      const { readDocument, scanPage } = await import("./assist/document");
      const doc = await readDocument(file);
      ctl.signal.throwIfAborted();
      if (doc.kind === "image" || (doc.scanned && !doc.fields.length)) {
        scan = true;
        setBusy("ocr");
        const { readImage } = await import("./assist/ocr");
        doc.text = await readImage(doc.kind === "image" ? file : await scanPage(file, 1), locale, ctl.signal);
      }
      if (!doc.fields.length && !doc.text.trim()) throw Error("invalid_file");
      if (!ctl.signal.aborted) view({ input: text, doc, scan });
    } catch (e) {
      if (ctl.signal.aborted) return;
      const reason = e instanceof Error ? e.message : "";
      setError(
        reason === "too_large"
          ? "large"
          : reason === "encrypted"
            ? "locked"
            : reason === "unsupported"
              ? "limit"
              : scan
                ? "ocrBad"
                : "bad",
      );
    } finally {
      if (operation.current === ctl) setBusy(undefined);
    }
  };

  if (session) {
    const canShowAdvice = !hasFields || result.kind === "return";
    return (
      <div className="a2a-wide-page help-root" data-testid="g04-home-page">
        <div ref={body} tabIndex={-1} className="help-review" key={turn}>
          <div className="help-line help-back">
            <button onClick={() => reset(false)}>
              <ArrowLeft size={16} />
              {m("open")}
            </button>
            <button onClick={() => reset(true)}>{m("new")}</button>
          </div>
          <div className="help-sheet">
            <div className="help-kicker">
              <ShieldCheck size={16} />
              {session.sample ? m("sampleLabel") : m("plain")}
              {file ? " · " + file.name : ""}
            </div>
            {session.scan && (
              <p className="help-muted">{m(session.doc?.kind === "image" ? "imageCheck" : "scan")}</p>
            )}
            {canShowAdvice && <Guide result={result} go={go} />}
            {hasFields && <Draft fields={fields} documentData={session.doc} onDirty={setDirty} />}
            {!canShowAdvice && result.items.length > 0 && (
              <details className="help-disclose">
                <summary>{result.title}</summary>
                <Guide result={result} showTitle={false} go={go} />
              </details>
            )}
            {session.sample && (
              <button className="help-action-link" onClick={() => reset(true)}>
                {m("switch")} <ArrowRight size={15} />
              </button>
            )}
            {!hasFields && !result.items.length && (
              <form
                className="help-field"
                onSubmit={(e) => {
                  e.preventDefault();
                  const extra = String(new FormData(e.currentTarget).get("more") ?? "").trim();
                  if (!extra) return;
                  // An unrecognised link would mask a follow-up if retained in the matching input.
                  const next = result.kind === "url" ? extra : [extra, inputText].join("\n").trim();
                  setInput(next);
                  view({ ...session, input: next });
                }}
              >
                <label htmlFor="assist-next">{m("extra")}</label>
                <input id="assist-next" name="more" maxLength={800} required autoComplete="off" />
                <div className="help-actions">
                  <button className="help-primary">
                    {m("go")}
                    <ArrowRight size={16} />
                  </button>
                  <button type="button" onClick={() => go("/catalog")}>
                    {m("resources")}
                  </button>
                </div>
              </form>
            )}
            {documentText && !session.doc?.fields.length && (
              <details className="help-disclose" open={!hasFields && !result.items.length}>
                <summary>
                  <FileText size={17} />
                  {m("fileText")}
                </summary>
                <form
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    const value = String(new FormData(ev.currentTarget).get("extracted") ?? "").trim();
                    if (value && session.doc && discard())
                      view({ ...session, doc: { ...session.doc, text: value } });
                  }}
                >
                  <textarea
                    rows={7}
                    name="extracted"
                    aria-label={m("fileText")}
                    defaultValue={documentText}
                    required
                  />
                  <div className="help-actions">
                    <button>{m("again")}</button>
                  </div>
                </form>
              </details>
            )}
            {inputText && !hasFields && (
              <details className="help-disclose">
                <summary>
                  <FileText size={16} />
                  {m("yourText")}
                </summary>
                <p>{inputText}</p>
              </details>
            )}
            <PrivateHandoff result={result} hasFile={Boolean(file)} />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="a2a-wide-page help-root" data-testid="g04-home-page">
      <CatalogNavHeader
        active="home"
        connectionMode={snapshot.connectionMode}
        mirrorOrigin={snapshot.mirrorOrigin}
      />
      <section className="help-welcome" aria-labelledby="home-search-heading">
        <Paper />
        <h1 id="home-search-heading">{m("heading")}</h1>
        <p className="help-sub">{m("sub")}</p>
        <form
          className={"help-compose" + (drag ? " dragging" : "")}
          onSubmit={(e) => {
            e.preventDefault();
            void open();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            select(e.dataTransfer.files);
          }}
        >
          {drag && <div className="help-drop">{m("drop")}</div>}
          <textarea
            ref={composer}
            aria-label={m("hint")}
            value={input}
            data-testid="home-search-input"
            rows={3}
            maxLength={32768}
            disabled={Boolean(busy)}
            placeholder={m("hint")}
            onChange={(e) => {
              setInput(e.target.value);
              setError(undefined);
            }}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                select(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.shiftKey) {
                e.preventDefault();
                void open();
              }
            }}
          />
          {file && (
            <div className="help-file">
              <FileText size={16} />
              <span>{file.name}</span>
              <button
                type="button"
                aria-label={m("remove")}
                disabled={Boolean(busy)}
                onClick={() => {
                  setFile(undefined);
                  setError(undefined);
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}
          <div className="help-line">
            <input
              type="file"
              hidden
              ref={picker}
              aria-label={m("add")}
              accept=".pdf,.docx,.xlsx,.txt,.png,.jpg,.jpeg,.webp"
              onChange={(e) => {
                select(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              title={m("limit")}
              className="help-add"
              disabled={Boolean(busy)}
              onClick={() => picker.current?.click()}
            >
              <Paperclip size={18} />
              {m("add")}
            </button>
            {busy ? (
              <button
                type="button"
                onClick={() => {
                  operation.current?.abort();
                  setBusy(undefined);
                }}
              >
                {m("cancel")}
              </button>
            ) : (
              <button type="submit" className="help-primary">
                {m("go")}
                <ArrowRight size={18} />
              </button>
            )}
          </div>
        </form>
        {busy && (
          <p role="status" className="help-progress">
            <LoaderCircle className="help-spin" size={17} />
            {m(busy)}
          </p>
        )}
        {error && (
          <p role="alert" className="help-error">
            {m(error)}
          </p>
        )}
        {!file && !input.trim() && !busy && !error && (
          <div className="help-examples" aria-label={m("example")}>
            {(["visa", "hire", "returned"] as const).map((key) => (
              <button
                type="button"
                key={key}
                onClick={() => {
                  view({ input: m(key === "returned" ? "sample" : key), sample: key === "returned" });
                }}
              >
                {m(key)}
              </button>
            ))}
          </div>
        )}
      </section>
      <footer className="help-foot">
        <span>
          <ShieldCheck size={15} />
          {m("privacy")}
        </span>
        <details>
          <summary>
            {m("more")} <ChevronDown size={13} />
          </summary>
          <div>
            <button data-testid="home-create-blank" onClick={() => go("/builder?mode=blank")}>
              {t("catalog.nav.createBlank")}
            </button>
            <button data-testid="home-open-contribute" onClick={() => setContribute(true)}>
              {t("catalog.nav.contribute")}
            </button>
            <button data-testid="home-open-relocation" onClick={() => go("/f/relocation")}>
              {t("home.openDemo")}
            </button>
            <button
              data-testid="home-sim-asset-interest-disclosure"
              onClick={() => go("/simulate/asset-interest-disclosure")}
            >
              {t("catalog.home.disclosure")} · {m("practice")}
            </button>
          </div>
        </details>
      </footer>
      <ContributionModal
        open={contribute}
        client={client}
        onClose={() => setContribute(false)}
        onSubmitted={() => setContribute(false)}
      />
    </div>
  );
}
export function CatalogHomePage(props: CatalogHomePageProps) {
  return (
    <CatalogI18nBridge>
      <CatalogHomePageInner {...props} />
    </CatalogI18nBridge>
  );
}
