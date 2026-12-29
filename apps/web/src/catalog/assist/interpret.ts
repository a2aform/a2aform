import type { SimulationScenarioId } from "@a2aform/contracts";
import { SYNTHETIC_CATALOG_ITEMS } from "../seed-data";
import { readNotice } from "./intentCorrections";

export type HelpLocale = "zh-CN" | "en" | "ja" | "es";
export interface HelpItem { label: string; detail: string; evidence?: string }
export interface HelpResult {
  kind: "task" | "return" | "url" | "unknown";
  title: string;
  hint: string;
  items: HelpItem[];
  /** Always a catalog keyword, never the user's text or an uploaded filename. */
  query: string;
  scenarioId?: SimulationScenarioId;
  sourceUrl?: string;
}

const L = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });
const candidates = SYNTHETIC_CATALOG_ITEMS.filter(entry => entry.simulationScenarioId || entry.id === "us-w4");
const topics: [RegExp, SimulationScenarioId][] = [
  [/民间借贷|借贷纠纷|借款纠纷|欠钱|欠款不还|借钱.{0,15}不还|借了.{0,12}钱.{0,12}不还|借条|private lending|loan dispute|civil loan|貸金|借金|préstamo privado|deuda impagada/i, "cn-civil-loan"],
  [/财产.{0,6}申报|资产.{0,6}申报|利益冲突|公职披露|(?:asset|interest|financial) disclosure|資産申告|利益相反|declaración (?:patrimonial|de bienes)|conflicto de interés/i, "asset-interest-disclosure"],
  [/供应商|supplier|vendor registration|取引先登録|proveedor/i, "supplier"],
  [/入职|新员工|上岗登记|onboarding|new hire|new employee|start(?:ing)? (?:a |my )?new job|入社|新入社員|incorporación|nuevo (?:empleo|empleado)|empezar un trabajo|alta de personal/i, "onboarding"],
  [/安家补贴|租房补贴|搬迁津贴|relocation|転居手当|ayuda (?:de|por) traslado/i, "relocation"],
  [/报销|expense report|travel expenses?|reimbursement|出張費|経費精算|reembolso|gastos de viaje/i, "travel-expense"],
  [/请假|休假|request (?:a )?leave|leave request|time off|休暇|有給|solicitud de permiso|pedir vacaciones/i, "leave"],
  [/设备领用|领用电脑|领电脑|equipment request|request (?:a )?laptop|備品申請|機器貸与|solicitud de equipo/i, "device"],
  [/志愿者|义工|volunteer|ボランティア|voluntari[ao]/i, "volunteer"],
  [/学生社团|社团招新|student club|join (?:a )?club|サークル入会|club estudiantil/i, "club"],
  [/活动报名|报名.{0,6}活动|event (?:registration|sign.?up)|register for (?:an? )?event|イベント参加|inscripción (?:al|a un|de) evento/i, "event"],
];

const us = /美国|美签|赴美|去美旅游|旅美|アメリカ|米国|渡米|\b(?:american?|u\.s\.?a?|usa|united states|ee\.?\s?uu|estados unidos|the us|us visa)\b/i;
const travel = /旅游|旅行|出行|出差|赴美|旅美|渡米|渡航|観光|touris|visiting|visit |going to|vacation|trip to|travel|viaj|turis|vacaciones/i;
const visa = /签证|美签|ビザ|査証|\bvisa(?:do)?s?\b/i;
const tax = /报税|税收申报|个人所得税|个税|税务|tax return|income tax|taxes|確定申告|所得税|impuesto|declaración de la renta/i;
const codeW4 = /(?:^|[^a-z0-9])w[\s‐‑–—-]?4(?![a-z0-9-])|员工预扣税|給与源泉徴収|employee.s withholding/i;
const codeDS = /(?:^|[^a-z0-9])ds[\s‐‑–—-]?160(?![a-z0-9])/i;
const code1040 = /(?:^|[^a-z0-9])1040(?![a-z0-9-])/i;

function prepare(id: string, lang: HelpLocale, kind: "url" | "task" = "task"): HelpResult {
  const entry = candidates.find(item => item.id === id)!;
  const reply: HelpResult = {
    kind,
    title: entry.localizedTitles?.[lang] || entry.title,
    query: entry.code || id,
    sourceUrl: entry.sourceUrl,
    scenarioId: entry.simulationScenarioId,
    hint: L("可以先用虚构资料练习。实际填写时，请对照收件方的要求。", "You can practise with sample data first. Use the recipient’s instructions when filling in the real form.", "架空の内容で練習できます。実際の記入時は提出先の案内を確認してください。", "Practica primero con datos ficticios. Para el trámite real, sigue las indicaciones del destinatario.")[lang],
    items: [
      { label: L("先准备", "Gather", "準備するもの", "Prepara")[lang], detail: entry.requiredMaterials.map(line => line[lang]).join(" · ") },
      { label: L("再核对", "Check", "確認すること", "Comprueba")[lang], detail: entry.fillingSteps[0]?.[lang] ?? "" },
    ].filter(item => item.detail),
  };

  if (id === "us-w4") {
    reply.title = L("W-4 员工预扣税表", "Form W-4 for employees", "従業員向け W-4", "Formulario W-4 para empleados")[lang];
    reply.hint = L("先对照雇主发来的表号和年份。这里可以帮你准备，填写前请阅读 IRS 原表说明。", "Check the form number and year with your employer. Read the IRS instructions before filling it in.", "雇用主の案内と様式番号・年度を照合し、記入前に IRS の説明を確認しましょう。", "Confirma el número y el año con tu empleador. Lee las instrucciones del IRS antes de completar el formulario.")[lang];
    reply.items = [
      { label: L("确认版本", "Check the edition", "様式を確認", "Revisa la versión")[lang],
        detail: L("打开 IRS 原站，对照表格标题和年份，避免沿用旧文件。", "Compare the title and year with the IRS copy to avoid using an older version.", "IRS の原本とタイトル・年度を見比べてください。", "Compara el título y el año con la copia del IRS para evitar una versión antigua.")[lang] },
      { label: L("看不懂某一栏？", "Stuck on a field?", "項目の意味が不明ですか？", "¿Dudas sobre un campo?")[lang],
        detail: L("单独摘出字段名称和说明，隐去个人号码和实际金额。", "Isolate the label and instructions. Leave out identifying numbers and financial amounts.", "項目名と説明だけ抜き出し、個人番号と金額は伏せましょう。", "Separa el nombre del campo y las instrucciones. Omite los números personales y los importes.")[lang] },
    ];
  }
  if (id === "asset-interest-disclosure") {
    reply.hint = L("你要办理公职或单位利益披露，还是家庭资产核查？此练习只适用于前者。", "Is this for work or a household asset check? The practice covers workplace disclosures only.", "職務上の開示ですか、世帯の資産調査ですか？ 練習は前者のみです。", "¿Es una declaración laboral o una revisión de bienes familiares? La práctica solo cubre la primera.")[lang];
    // The generic exercise does not establish the user's jurisdiction.
    delete reply.sourceUrl;
  }
  return reply;
}

function clarify(lang: HelpLocale, title: string, question: string, query = ""): HelpResult {
  return { kind: "task", title, hint: question, query, items: [] };
}

function fromLink(raw: string, lang: HelpLocale): HelpResult {
  // Only return a bundled, known public source. Never reflect an arbitrary URL
  // or share credentials, query strings, fragments or document contents.
  let key = "";
  try {
    const url = new URL(raw.replace(/[，。！？、）),.!]+$/u, ""));
    if (url.protocol === "https:" && !url.username && !url.password && !url.port) {
      key = url.origin + url.pathname.replace(/\/$/, "");
    }
  } catch { /* Keep unrecognized links local. */ }
  if (key === "https://www.irs.gov/pub/irs-pdf/fw4.pdf" || key === "https://irs.gov/forms-pubs/about-form-w-4") {
    return prepare("us-w4", lang, "url");
  }
  if (key === "https://ceac.state.gov/GenNIV/Default.aspx") return prepare("us-ds160", lang, "url");
  const entry = candidates.find(item => item.sourceUrl === key || key === "https://a2aform.com/catalog/" + item.id);
  if (entry) return prepare(entry.id, lang, "url");
  return {
    kind: "url", query: "", items: [],
    title: L("暂时没认出这张表", "I don’t recognize this link yet", "このリンクはまだ特定できません", "No reconozco este enlace")[lang],
    hint: L("没有打开这个网址。请粘贴表格标题、表号或不含个人信息的说明。", "I haven’t opened this link. Paste the form title, number or instructions without personal details.", "リンクは開いていません。個人情報を除き、書類名や様式番号、説明を貼り付けてください。", "No abrí el enlace. Pega el título, el número o las instrucciones sin datos personales.")[lang],
  };
}

/** Local, deterministic guidance. This never fetches, persists, submits or determines eligibility. */
export function interpret(text: string, locale: HelpLocale): HelpResult {
  const raw = text.trim().slice(0, 32_768);
  const linkPattern = /(?:[a-z][a-z\d+.-]{0,16}:\/\/|javascript:|data:|www\.)[^\s<>，。]+/gi;
  const link = raw.match(linkPattern)?.[0];
  const body = link ? raw.replace(linkPattern, " ") : raw;
  const notice = readNotice(body, locale);
  if (notice) return notice;
  if (link) return fromLink(link, locale);

  const input = body.normalize("NFKC");
  if (codeW4.test(input)) return prepare("us-w4", locale);
  if (codeDS.test(input)) return prepare("us-ds160", locale);
  if (code1040.test(input)) return prepare("us-1040", locale);
  const inUS = us.test(input) || /\bUS\b/.test(input);
  if (inUS && tax.test(input)) return prepare("us-1040", locale);
  if (inUS && (travel.test(input) || visa.test(input))) {
    const result = prepare("us-ds160", locale);
    result.title = L("去美国前，先确认出行情况", "Planning a trip to the US", "米国渡航の準備", "Preparar un viaje a Estados Unidos")[locale];
    result.hint = L("你持哪国护照，已有有效签证吗？先核对适用流程。如果需要 DS-160，可以在这里做非官方练习。", "Which passport will you use, and do you already hold a valid visa? Check which process applies. If you need DS-160, you can practise here unofficially.", "どの国のパスポートを使いますか？ 有効なビザはありますか？ 必要な手続きを確認し、DS-160 が必要なら非公式の練習ができます。", "¿Qué pasaporte usarás? ¿Ya tienes un visado vigente? Comprueba qué trámite corresponde. Si necesitas el DS-160, puedes practicar aquí de forma no oficial.")[locale];
    return result;
  }
  if (/家庭资产|家庭财产|household assets?|世帯の資産|bienes familiares/i.test(input)) {
    return clarify(locale, L("家庭资产核查", "Household assets", "世帯の資産調査", "Bienes familiares")[locale],
      L("哪个机构要求申报？请提供表名或说明，不用透露资产金额。", "Which agency requested this? Share the form title without asset amounts.", "どの機関の手続きですか？ 金額を伏せて書類名を教えてください。", "¿Qué organismo lo pide? Indica el nombre del formulario sin incluir importes.")[locale]);
  }
  for (const [pattern, id] of topics) {
    if (pattern.test(input)) return prepare(id, locale);
  }
  if (visa.test(input)) {
    return clarify(locale, L("签证准备", "Visa preparation", "ビザの準備", "Preparar un visado")[locale],
      L("要去哪个国家或地区，目的是什么？可以先说目的地和出行原因。", "Where are you going and why? Start with your destination and purpose.", "どちらへ、何の目的で渡航しますか？", "¿Cuál es tu destino y el motivo del viaje?")[locale], "visa");
  }
  if (tax.test(input)) {
    return clarify(locale, L("税表准备", "Tax preparation", "申告書の準備", "Preparar impuestos")[locale],
      L("在哪个地区申报，申报哪一年？如果有表号，请一并提供。", "Which country and tax year? Include the form number if you have it.", "どの地域の何年分ですか？ 分かれば様式番号も教えてください。", "¿En qué país y para qué año? Si tienes el número del formulario, añádelo.")[locale], "tax");
  }
  if (/法院|起诉|诉状|court|lawsuit|裁判所|訴状|tribunal|demanda/i.test(input)) {
    return clarify(locale, L("法院材料", "Court paperwork", "裁判所の書類", "Documentos judiciales")[locale],
      L("是哪种纠纷，准备交到哪里？可以先写“民间借贷”等事项，无需提供当事人信息。", "What kind of dispute and where? Describe the issue without identifying anyone.", "どこで、どのような争いについてですか？ 氏名は不要です。", "¿Qué tipo de conflicto y dónde? No incluyas nombres.")[locale], "court");
  }
  return {
    kind: "unknown", query: "", items: [],
    title: L("你想办什么事？", "What are you trying to do?", "どのような手続きですか？", "¿Qué trámite quieres hacer?")[locale],
    hint: L("试试表号、收件机构和事项，或粘贴让你困惑的那几行。请隐去个人信息。", "Try a form number, the organization and purpose, or the part you find confusing. Leave out personal details.", "様式番号や提出先、目的、分かりにくい箇所を個人情報を除いて教えてください。", "Indica el número del formulario, el organismo y el trámite o pega el texto que no entiendas. Omite los datos personales.")[locale],
  };
}
