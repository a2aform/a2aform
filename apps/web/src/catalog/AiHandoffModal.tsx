import React, { useMemo, useState } from "react";
import type { FormDefinitionSpec } from "@a2aform/contracts";
import { resolveLocalizedText, useI18n } from "../i18n";
import { Button, Modal } from "../ui";
import { IconCheck, IconCopy, IconSparkles } from "../ui/Icons";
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
  const { locale } = useI18n();
  const [tab, setTab] = useState<"prompt" | "mcp" | "a2a">("prompt");
  const [copied, setCopied] = useState(false);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://a2aform.com";

  const labels = useMemo(() => {
    if (locale === "en") {
      return {
        modalTitle: "Hand Off to AI Assistant (ChatGPT / Claude / Cursor / A2A)",
        tabPrompt: "1. Copy AI Prompt",
        tabMcp: "2. Claude / Cursor MCP",
        tabA2a: "3. A2A & JSON Discovery",
        copy: "Copy to Clipboard",
        copied: "Copied!",
        close: "Done",
        promptHint:
          "Paste this prompt into ChatGPT, Claude, or Gemini. Your AI will inspect required fields, ask only for missing details, and output ready-to-paste JSON without submitting anything behind your back.",
        mcpHint:
          "Add this snippet to Claude Desktop (claude_desktop_config.json) or Cursor (.cursor/mcp.json) to connect directly to all 30 A2A Form MCP tools.",
        a2aHint:
          "Every page on A2A Form supports HTTP Link discovery headers, Accept: application/json content negotiation, and A2A v1.0.1 protocol access.",
      };
    }
    if (locale === "ja") {
      return {
        modalTitle: "AI アシスタント連携（ChatGPT / Claude / Cursor / A2A）",
        tabPrompt: "1. AI プロンプトをコピー",
        tabMcp: "2. Claude / Cursor MCP 設定",
        tabA2a: "3. A2A・JSON 検出エンドポイント",
        copy: "クリップボードにコピー",
        copied: "コピーしました",
        close: "閉じる",
        promptHint:
          "このプロンプトを ChatGPT・Claude・Gemini に貼り付けると、必要書類の整理から下書き JSON 生成まで安全に補助します（本人確認なしの自動提出は行われません）。",
        mcpHint:
          "Claude Desktop または Cursor の MCP 設定に追加すると、30 個のフォーム検索・模擬・下書きツールに直接接続できます。",
        a2aHint:
          "すべての公開 URL は HTTP Link ヘッダー、Accept: application/json ネゴシエーション、A2A v1.0.1 Agent Card に対応しています。",
      };
    }
    if (locale === "es") {
      return {
        modalTitle: "Conectar con Asistente IA (ChatGPT / Claude / Cursor / A2A)",
        tabPrompt: "1. Copiar prompt para IA",
        tabMcp: "2. Configuración MCP",
        tabA2a: "3. Descubrimiento A2A y JSON",
        copy: "Copiar al portapapeles",
        copied: "¡Copiado!",
        close: "Cerrar",
        promptHint:
          "Pegue este prompt en ChatGPT, Claude o Gemini para preparar materiales y generar un borrador JSON validado sin envíos automáticos.",
        mcpHint:
          "Agregue este bloque en Claude Desktop o Cursor para conectar las 30 herramientas MCP directamente.",
        a2aHint:
          "Todas las rutas exponen encabezados HTTP Link, negociación Accept: application/json y Agent Card A2A v1.0.1.",
      };
    }
    return {
      modalTitle: "交给 AI 助手协同办理（ChatGPT / Claude / Cursor / A2A）",
      tabPrompt: "1. 一键复制 AI 提示词",
      tabMcp: "2. Claude / Cursor MCP 配置",
      tabA2a: "3. A2A 与 JSON 发现协议",
      copy: "一键复制内容",
      copied: "已复制到剪贴板",
      close: "完成",
      promptHint:
        "直接复制下方提示词发给 ChatGPT、Claude、Gemini 或豆包/Kimi：AI 将先列出所需材料、向您核对缺失项，并输出可直接粘贴回网页的标准 JSON（绝不会绕过本人确认自动提交）。",
      mcpHint:
        "将下方配置粘贴至 Claude Desktop（claude_desktop_config.json）或 Cursor（.cursor/mcp.json），即可直接调用全站 30 个表单发现、检索、模拟演练与草稿校验工具。",
      a2aHint:
        "本站所有路由均已支持 HTTP Link 发现头、Accept: application/json 直出结构化元数据及 A2A v1.0.1 协议接入。",
    };
  }, [locale]);

  const naturalPrompt = useMemo(() => {
    const fieldLines: string[] = [];
    if (definition) {
      for (const f of definition.fields) {
        if (f.webOnly || f.aiAssistAllowed === false) continue;
        const lbl = resolveLocalizedText(f.label, locale, definition.defaultLocale).text;
        const opts = f.options?.length ? ` [可选值: ${f.options.map((o) => o.value).join(" | ")}]` : "";
        fieldLines.push(`- ${f.key} (${lbl}, 类型: ${f.type}, ${f.required ? "必填" : "选填"})${opts}`);
      }
    } else if (manifest) {
      for (const f of manifest.fields) {
        if (f.webOnly || f.pasteAllowed === false) continue;
        const opts = f.options?.length ? ` [可选值: ${f.options.map((o) => o.value).join(" | ")}]` : "";
        fieldLines.push(`- ${f.key} (${f.label}, 类型: ${f.type}, ${f.required ? "必填" : "选填"})${opts}`);
      }
    }

    const intro =
      locale === "en"
        ? `Please help me prepare the form "${title}" (${pageUrl}).\n1. First summarize the purpose and required materials.\n2. Ask me for any missing values.\n3. Output ONLY a clean JSON object under {"fields": { ... }} using the exact field keys and allowed enum values below so I can review and paste it back before confirming personally.`
        : `请帮我准备并填写表单《${title}》（链接：${pageUrl}）。\n${purpose ? `事项说明：${purpose}\n` : ""}请按以下步骤协助我：\n1. 先用简洁清单告诉我需要准备哪些信息或材料；\n2. 缺少或不确定的内容请逐项向我提问，不要猜测日期或证件号；\n3. 整理完成后，请严格按下方稳定字段键输出 {"fields": { ... }} JSON，方便我粘贴回网页核对并由我本人完成最终确认：`;

    return fieldLines.length > 0 ? `${intro}\n\n${fieldLines.join("\n")}` : intro;
  }, [definition, manifest, locale, title, purpose, pageUrl]);

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            a2aform: {
              type: "streamable-http",
              url: `${origin}/mcp`,
            },
          },
        },
        null,
        2,
      ),
    [origin],
  );

  const a2aSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          pageUrl,
          jsonNegotiationCommand: `curl -sS -H "Accept: application/json" "${pageUrl}"`,
          universalDiscoveryEndpoint: `${origin}/api/v1/agent/discover?url=${encodeURIComponent(pageUrl)}`,
          mcpEndpoint: `${origin}/mcp`,
          a2aAgentCard: `${origin}/.well-known/agent-card.json`,
          oauthProtectedResource: `${origin}/.well-known/oauth-protected-resource`,
        },
        null,
        2,
      ),
    [origin, pageUrl],
  );

  const activeContent = tab === "prompt" ? naturalPrompt : tab === "mcp" ? mcpSnippet : a2aSnippet;
  const activeHint =
    tab === "prompt" ? labels.promptHint : tab === "mcp" ? labels.mcpHint : labels.a2aHint;

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(activeContent).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={labels.modalTitle}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {labels.close}
          </Button>
          <Button variant="primary" onClick={handleCopy}>
            {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
            <span>{copied ? labels.copied : labels.copy}</span>
          </Button>
        </>
      }
    >
      <div className="a2a-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          className="a2a-tab"
          aria-selected={tab === "prompt"}
          onClick={() => {
            setTab("prompt");
            setCopied(false);
          }}
        >
          <IconSparkles size={14} />
          <span>{labels.tabPrompt}</span>
        </button>
        <button
          type="button"
          role="tab"
          className="a2a-tab"
          aria-selected={tab === "mcp"}
          onClick={() => {
            setTab("mcp");
            setCopied(false);
          }}
        >
          <span>{labels.tabMcp}</span>
        </button>
        <button
          type="button"
          role="tab"
          className="a2a-tab"
          aria-selected={tab === "a2a"}
          onClick={() => {
            setTab("a2a");
            setCopied(false);
          }}
        >
          <span>{labels.tabA2a}</span>
        </button>
      </div>

      <p className="a2a-small">{activeHint}</p>

      <pre
        className="a2a-mono"
        style={{
          margin: 0,
          padding: "12px 14px",
          background: "var(--surface-subtle)",
          border: "1px solid var(--line-subtle)",
          borderRadius: "8px",
          fontSize: "12.5px",
          lineHeight: 1.55,
          maxHeight: "300px",
          overflow: "auto",
          whiteSpace: "pre-wrap",
        }}
      >
        {activeContent}
      </pre>
    </Modal>
  );
}
