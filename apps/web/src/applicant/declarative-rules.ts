import type {
  DeclarativeConditionNode,
  FormDefinitionSpec,
  FormFieldSpec,
  UnifiedValidationIssue,
} from "@a2aform/contracts";
import { formatMessage, resolveLocalizedText, type SupportedLocale } from "../i18n";

export interface GenericAttachmentRecord {
  fieldPath: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  uploadedAt: string;
  previewText?: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getValueAtPath(
  values: Record<string, unknown>,
  fieldPath: string | undefined,
): unknown {
  if (!fieldPath) return undefined;
  if (fieldPath in values) return values[fieldPath];
  const parts = fieldPath.split(".");
  let cur: unknown = values;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function toNumeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function compareValues(
  left: unknown,
  right: unknown,
  op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte",
): boolean {
  const numL = toNumeric(left);
  const numR = toNumeric(right);
  if (numL !== null && numR !== null) {
    switch (op) {
      case "eq":
        return numL === numR;
      case "neq":
        return numL !== numR;
      case "lt":
        return numL < numR;
      case "lte":
        return numL <= numR;
      case "gt":
        return numL > numR;
      case "gte":
        return numL >= numR;
    }
  }
  const strL = String(left ?? "");
  const strR = String(right ?? "");
  switch (op) {
    case "eq":
      return strL === strR;
    case "neq":
      return strL !== strR;
    case "lt":
      return strL < strR;
    case "lte":
      return strL <= strR;
    case "gt":
      return strL > strR;
    case "gte":
      return strL >= strR;
  }
}

/**
 * Pure declarative condition evaluator with zero eval/Function execution.
 */
export function evaluateConditionNode(
  node: DeclarativeConditionNode,
  values: Record<string, unknown>,
  attachments: Record<string, GenericAttachmentRecord> = {},
): boolean {
  const raw = getValueAtPath(values, node.fieldPath);
  const compareTarget = node.compareToFieldPath
    ? getValueAtPath(values, node.compareToFieldPath)
    : node.value;

  switch (node.op) {
    case "allOf":
      return (node.children ?? []).every((c) => evaluateConditionNode(c, values, attachments));
    case "anyOf":
      return (node.children ?? []).some((c) => evaluateConditionNode(c, values, attachments));
    case "not":
      return !(node.children?.[0] ? evaluateConditionNode(node.children[0], values, attachments) : false);
    case "required":
    case "requiredIf":
      return !isEmptyValue(raw);
    case "visibleIf":
    case "enabledIf":
      return node.value !== undefined ? raw === node.value : !isEmptyValue(raw);
    case "equals":
      return raw === compareTarget;
    case "notEquals":
      return raw !== compareTarget;
    case "contains": {
      if (Array.isArray(raw)) return raw.includes(node.value);
      return String(raw ?? "").includes(String(node.value ?? ""));
    }
    case "enum":
      return Array.isArray(node.values) ? node.values.includes(raw) : true;
    case "min": {
      const n = toNumeric(raw);
      return n === null || node.min === undefined ? true : n >= node.min;
    }
    case "max": {
      const n = toNumeric(raw);
      return n === null || node.max === undefined ? true : n <= node.max;
    }
    case "minLength": {
      if (isEmptyValue(raw)) return true;
      return String(raw).trim().length >= (node.min ?? 0);
    }
    case "maxLength": {
      if (isEmptyValue(raw)) return true;
      return String(raw).trim().length <= (node.max ?? Number.MAX_SAFE_INTEGER);
    }
    case "pattern": {
      if (isEmptyValue(raw) || !node.pattern) return true;
      try {
        return new RegExp(node.pattern).test(String(raw));
      } catch {
        return true;
      }
    }
    case "before": {
      if (isEmptyValue(raw) || isEmptyValue(compareTarget)) return true;
      return String(raw) <= String(compareTarget);
    }
    case "after": {
      if (isEmptyValue(raw) || isEmptyValue(compareTarget)) return true;
      return String(raw) >= String(compareTarget);
    }
    case "dateRange": {
      if (isEmptyValue(raw) || isEmptyValue(compareTarget)) return true;
      return String(raw) <= String(compareTarget);
    }
    case "compare": {
      if (isEmptyValue(raw) || isEmptyValue(compareTarget)) return true;
      return compareValues(raw, compareTarget, node.compareOp ?? "eq");
    }
    case "sum": {
      if (!Array.isArray(raw)) return true;
      const total = raw.reduce((acc, item) => acc + (toNumeric(item) ?? 0), 0);
      if (node.min !== undefined && total < node.min) return false;
      if (node.max !== undefined && total > node.max) return false;
      return true;
    }
    case "fileRequired":
      return Boolean(node.fieldPath && attachments[node.fieldPath]);
    case "fileType": {
      const att = node.fieldPath ? attachments[node.fieldPath] : undefined;
      if (!att || !node.values) return true;
      return node.values.includes(att.mediaType);
    }
    case "fileSize": {
      const att = node.fieldPath ? attachments[node.fieldPath] : undefined;
      if (!att || node.max === undefined) return true;
      return att.sizeBytes <= node.max;
    }
    case "groupMinItems": {
      const list = Array.isArray(raw) ? raw : [];
      return list.length >= (node.min ?? 0);
    }
    case "groupMaxItems": {
      const list = Array.isArray(raw) ? raw : [];
      return node.max === undefined ? true : list.length <= node.max;
    }
    default:
      return true;
  }
}

/**
 * Computes the set of visible top-level field keys according to declarative visibilityRules.
 */
export function computeVisibleFieldKeys(
  definition: FormDefinitionSpec,
  values: Record<string, unknown>,
  attachments: Record<string, GenericAttachmentRecord> = {},
): Set<string> {
  const rulesByTarget = new Map<string, DeclarativeConditionNode[]>();
  for (const rule of definition.visibilityRules) {
    const existing = rulesByTarget.get(rule.targetPath) ?? [];
    existing.push(rule.condition);
    rulesByTarget.set(rule.targetPath, existing);
  }

  const visible = new Set<string>();
  for (const field of definition.fields) {
    const conditions = rulesByTarget.get(field.key);
    if (!conditions || conditions.length === 0) {
      visible.add(field.key);
    } else if (conditions.every((cond) => evaluateConditionNode(cond, values, attachments))) {
      visible.add(field.key);
    }
  }
  return visible;
}

/**
 * Strips all currently hidden fields from a values map so hidden fields never
 * leak into validation, previews, or output payloads (TH-007 / EX-07).
 */
export function stripHiddenFields(
  definition: FormDefinitionSpec,
  values: Record<string, unknown>,
  attachments: Record<string, GenericAttachmentRecord> = {},
): Record<string, unknown> {
  const visible = computeVisibleFieldKeys(definition, values, attachments);
  const out: Record<string, unknown> = {};
  for (const field of definition.fields) {
    if (!visible.has(field.key)) continue;
    if (field.key in values) {
      out[field.key] = values[field.key];
    }
  }
  return out;
}

export function computeCalculatedValue(
  field: FormFieldSpec,
  values: Record<string, unknown>,
): string {
  if (!field.calculationExpr) return "";
  const { op, sourcePaths } = field.calculationExpr;
  if (op === "sum") {
    let total = 0;
    for (const p of sourcePaths) {
      const raw = getValueAtPath(values, p);
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item === "object" && "amount" in (item as Record<string, unknown>)) {
            total += toNumeric((item as Record<string, unknown>).amount) ?? 0;
          } else {
            total += toNumeric(item) ?? 0;
          }
        }
      } else {
        total += toNumeric(raw) ?? 0;
      }
    }
    return String(Math.round(total * 100) / 100);
  }
  if (op === "count") {
    let count = 0;
    for (const p of sourcePaths) {
      const raw = getValueAtPath(values, p);
      if (Array.isArray(raw)) count += raw.length;
      else if (!isEmptyValue(raw)) count += 1;
    }
    return String(count);
  }
  return sourcePaths
    .map((p) => String(getValueAtPath(values, p) ?? "").trim())
    .filter(Boolean)
    .join(" · ");
}

function localizedRuleHint(
  code: string,
  locale: SupportedLocale,
  fieldLabel: string,
): { reason: string; suggestedAction: string } {
  const byCode: Record<
    string,
    Record<SupportedLocale, { reason: string; suggestedAction: string }>
  > = {
    DATE_CONFLICT: {
      "zh-CN": {
        reason: `${fieldLabel} 与日程/行程日期不一致。`,
        suggestedAction: "请核对出行日期并统一为本人确认后的日期，不要凭经验猜测。",
      },
      en: {
        reason: `${fieldLabel} conflicts with your planned itinerary date.`,
        suggestedAction: "Verify and align both dates personally instead of guessing.",
      },
      ja: {
        reason: `${fieldLabel} が予定表の日付と一致していません。`,
        suggestedAction: "推測せず、ご本人の予定と照合して日付を統一してください。",
      },
      es: {
        reason: `${fieldLabel} no coincide con la fecha de tu itinerario.`,
        suggestedAction: "Verifica y unifica ambas fechas personalmente sin adivinar.",
      },
    },
    TAX_YEAR_MISMATCH: {
      "zh-CN": {
        reason: "收入资料年份与所选申报年度不一致。",
        suggestedAction: "请将不同年度的工资单分开整理，并将缺失年度标为待补。",
      },
      en: {
        reason: "Income document year does not match the selected filing tax year.",
        suggestedAction: "Separate prior-year documents and mark the target tax year item as pending.",
      },
      ja: {
        reason: "収入資料の年度が申告対象年度と一致していません。",
        suggestedAction: "別年度の資料を分け、対象年度の不足分を要確認として記録してください。",
      },
      es: {
        reason: "El año del comprobante de ingresos no coincide con el año fiscal seleccionado.",
        suggestedAction: "Separa los documentos de otro año y marca el año objetivo como pendiente.",
      },
    },
    MISSING_EVIDENCE_MATCH: {
      "zh-CN": {
        reason: "所述转账笔数与已整理证据条数不一致，存在缺少对应材料的记录。",
        suggestedAction: "请将缺失凭证的转账单列待核对，切勿复制上一笔记录顶替。",
      },
      en: {
        reason: "Reported transfer count does not match the evidence items listed.",
        suggestedAction: "List the undocumented transfer as pending verification instead of duplicating another record.",
      },
      ja: {
        reason: "申告された送金回数と証拠資料の件数が一致していません。",
        suggestedAction: "1件目を複製せず、未確認の送金を要確認リストに記録してください。",
      },
      es: {
        reason: "El número de transferencias no coincide con las pruebas listadas.",
        suggestedAction: "Registra la transferencia sin respaldo como pendiente en lugar de duplicar otra.",
      },
    },
    PICKUP_METHOD_MISSING: {
      "zh-CN": {
        reason: "已选择远程办公，但尚未说明电脑设备领取方式。",
        suggestedAction: "请选择“现场领用”或“快递寄送”；选现场领用将自动跳过收货地址。",
      },
      en: {
        reason: "Remote work is selected, but equipment pickup method is still empty.",
        suggestedAction: "Choose onsite pickup or courier delivery; onsite pickup skips the shipping address.",
      },
      ja: {
        reason: "リモート勤務を選択していますが、端末の受取方法が未選択です。",
        suggestedAction: "「現地受取」または「郵送」を選択してください（現地受取なら住所は不要です）。",
      },
      es: {
        reason: "Se eligió trabajo remoto, pero falta indicar cómo recogerás el equipo.",
        suggestedAction: "Elige recogida presencial o envío; la recogida presencial omite la dirección.",
      },
    },
    ENTITY_DOC_MISMATCH: {
      "zh-CN": {
        reason: "资质材料主体名称与申请企业名称不一致。",
        suggestedAction: "请仅更换为与申请企业名称一致的资质材料，其他联系人信息已保留。",
      },
      en: {
        reason: "Qualification document entity name does not match the applying company name.",
        suggestedAction: "Replace only the mismatched qualification document; contact details stay preserved.",
      },
      ja: {
        reason: "資格書類の法人名が申請企業名と一致していません。",
        suggestedAction: "該当する資格資料のみ差し替えてください。連絡先情報は保持されます。",
      },
      es: {
        reason: "El nombre en el documento de acreditación no coincide con la empresa solicitante.",
        suggestedAction: "Reemplaza únicamente la acreditación; los datos de contacto se conservan.",
      },
    },
    LEASE_NO_MISMATCH: {
      "zh-CN": {
        reason: "签署证明上的合同编号与租约编号不一致。",
        suggestedAction: "请只更换为与租约编号一致的签署证明，租期与地址均已保留。",
      },
      en: {
        reason: "Contract number on signed proof does not match the lease number.",
        suggestedAction: "Replace only the signed proof with the matching contract number; lease dates and address stay intact.",
      },
      ja: {
        reason: "署名証明書の契約番号が賃貸契約番号と一致していません。",
        suggestedAction: "契約番号が一致する署名証明書のみ差し替えてください。他の項目は保持されます。",
      },
      es: {
        reason: "El número de contrato del comprobante firmado no coincide con el contrato de alquiler.",
        suggestedAction: "Cambia solo el comprobante firmado; fechas y dirección permanecen intactas.",
      },
    },
    COMPANION_COUNT_REQUIRED: {
      "zh-CN": {
        reason: "已选择线下到场，但未填写随行人数。",
        suggestedAction: "请补充随行人数（无随行人填 0），已选线下场次保持不变。",
      },
      en: {
        reason: "In-person attendance is selected, so companion count is required.",
        suggestedAction: "Enter the number of companions (0 if alone); your in-person session remains selected.",
      },
      ja: {
        reason: "会場参加を選択しているため、同伴人数の入力が必要です。",
        suggestedAction: "同伴人数を入力してください（単独なら0）。会場参加の選択は保持されます。",
      },
      es: {
        reason: "Elegiste asistencia presencial y falta indicar el número de acompañantes.",
        suggestedAction: "Indica el número de acompañantes (0 si vas solo); la sesión presencial se mantiene.",
      },
    },
    DUPLICATE_RECEIPT_NO: {
      "zh-CN": {
        reason: "两笔报销明细引用了同一张票据编号。",
        suggestedAction: "请修改重复的票据编号或标记待核对，其他报销项与出差日期已保留。",
      },
      en: {
        reason: "Two expense line items reference the exact same receipt number.",
        suggestedAction: "Assign distinct receipt numbers or mark the duplicate for review; other items stay intact.",
      },
      ja: {
        reason: "複数の精算明細で同じ領収書番号が重複しています。",
        suggestedAction: "重複した領収書番号を修正するか要確認としてください。他項目は保持されます。",
      },
      es: {
        reason: "Dos gastos hacen referencia al mismo número de factura o recibo.",
        suggestedAction: "Corrige el número duplicado o márcalo para revisión; los demás datos se conservan.",
      },
    },
    INVALID_DATE_ORDER: {
      "zh-CN": {
        reason: "结束日期早于开始日期，起止时间倒置。",
        suggestedAction: "请调整开始日期或结束日期使开始日不晚于结束日。",
      },
      en: {
        reason: "End date is earlier than start date.",
        suggestedAction: "Adjust the start or end date so the start date is on or before the end date.",
      },
      ja: {
        reason: "終了日が開始日より前になっています。",
        suggestedAction: "開始日が終了日以前になるよう日付を修正してください。",
      },
      es: {
        reason: "La fecha de fin es anterior a la fecha de inicio.",
        suggestedAction: "Ajusta las fechas para que el inicio sea igual o anterior al fin.",
      },
    },
    RETURN_PLAN_REQUIRED: {
      "zh-CN": {
        reason: "设备领用类型为临时借用，必须填写预计归还日期与安排。",
        suggestedAction: "请补充预计归还日期，无需修改原有临时借用类型。",
      },
      en: {
        reason: "Temporary loan requires a scheduled return date.",
        suggestedAction: "Fill in the return date; your temporary loan selection stays preserved.",
      },
      ja: {
        reason: "一時貸出を選択しているため、返却予定日の入力が必要です。",
        suggestedAction: "返却予定日のみ追記してください。貸出区分は保持されます。",
      },
      es: {
        reason: "El préstamo temporal requiere indicar una fecha de devolución.",
        suggestedAction: "Completa la fecha de devolución sin cambiar el tipo de préstamo.",
      },
    },
    SLOT_CONFLICT: {
      "zh-CN": {
        reason: "所选预约/培训时段与你的可用时段冲突或重叠。",
        suggestedAction: "请更换为与可用时段匹配或不重叠的场次，其余志愿与小组意向已保留。",
      },
      en: {
        reason: "Selected interview or training slot conflicts with your availability/service shift.",
        suggestedAction: "Pick a non-overlapping slot matching your availability; other preferences remain preserved.",
      },
      ja: {
        reason: "選択した面談・研修枠が希望時間帯または活動時間と重複しています。",
        suggestedAction: "重複しない別の枠に変更してください。他の希望内容は保持されます。",
      },
      es: {
        reason: "El horario elegido entra en conflicto o se superpone con tu disponibilidad.",
        suggestedAction: "Selecciona un horario compatible; tus demás preferencias permanecen intactas.",
      },
    },
    DISCLOSURE_DETAIL_REQUIRED: {
      "zh-CN": {
        reason: "已声明存在关联方利益或需披露资产，必须补充说明适用对象范围与关联详情。",
        suggestedAction: "请填写关联方与资产披露说明，并确认本次属于公职/合规披露而非家庭普查。",
      },
      en: {
        reason: "Related-party interest is declared, so disclosure details and applicable scope are required.",
        suggestedAction: "Describe the related-party interest clearly and confirm the applicable disclosure scope.",
      },
      ja: {
        reason: "利害関係ありと申告したため、該当範囲と詳細説明の入力が必須です。",
        suggestedAction: "利害関係の詳細と対象区分を記入してください。他の項目は保持されます。",
      },
      es: {
        reason: "Declaraste un interés relacionado, por lo que debes detallar el alcance y la relación.",
        suggestedAction: "Completa los detalles del interés relacionado y confirma el ámbito aplicable.",
      },
    },
  };

  const entry = byCode[code]?.[locale];
  if (entry) return entry;

  const fallbackMsg = formatMessage(locale, `issue.${code}`, undefined, "");
  return {
    reason: fallbackMsg || formatMessage(locale, "issue.MISSING"),
    suggestedAction:
      fallbackMsg ||
      (locale === "zh-CN"
        ? `请检查并修正「${fieldLabel}」，其他已填内容会完整保留。`
        : locale === "ja"
          ? `「${fieldLabel}」を確認して修正してください。他の入力内容は保持されます。`
          : locale === "es"
            ? `Revisa y corrige «${fieldLabel}»; el resto de tus datos se conserva.`
            : `Review and fix "${fieldLabel}"; all other entered values stay preserved.`),
  };
}

/**
 * Validates a FormDefinitionSpec against current values and attachments.
 * Hidden conditional fields are automatically skipped (TH-007).
 */
export function evaluateFormDefinition(
  definition: FormDefinitionSpec,
  values: Record<string, unknown>,
  attachments: Record<string, GenericAttachmentRecord> = {},
  locale: SupportedLocale = "zh-CN",
): UnifiedValidationIssue[] {
  const issues: UnifiedValidationIssue[] = [];
  const visibleKeys = computeVisibleFieldKeys(definition, values, attachments);
  const fieldByKey = new Map(definition.fields.map((f) => [f.key, f]));

  const requiredByRule = new Set<string>();
  for (const reqRule of definition.requirementRules) {
    if (!visibleKeys.has(reqRule.targetPath)) continue;
    if (evaluateConditionNode(reqRule.condition, values, attachments)) {
      requiredByRule.add(reqRule.targetPath);
    }
  }

  for (const field of definition.fields) {
    if (!visibleKeys.has(field.key)) continue;
    if (field.type === "calculated" || field.type === "readonly") continue;

    const fieldLabel = resolveLocalizedText(field.label, locale, definition.defaultLocale).text || field.key;
    const isRequired = field.required || requiredByRule.has(field.key);
    const val = values[field.key];

    if (field.type === "attachment" || field.type === "file" || field.type === "image") {
      if (isRequired && !attachments[field.key]) {
        issues.push({
          errorCode: "MISSING_ATTACHMENT",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "NEEDS_ATTACHMENT",
          messageKey: "issue.MISSING",
          reason:
            locale === "zh-CN"
              ? `缺少必需材料：${fieldLabel}。`
              : locale === "ja"
                ? `必須書類「${fieldLabel}」が未添付です。`
                : locale === "es"
                  ? `Falta el documento obligatorio: ${fieldLabel}.`
                  : `Missing required file: ${fieldLabel}.`,
          suggestedAction:
            locale === "zh-CN"
              ? `请上传「${fieldLabel}」，其他已填字段与文件保持不变。`
              : locale === "ja"
                ? `「${fieldLabel}」をアップロードしてください。他の入力内容は保持されます。`
                : locale === "es"
                  ? `Sube «${fieldLabel}»; los demás campos y archivos se conservan.`
                  : `Upload "${fieldLabel}"; all other fields and files remain preserved.`,
          blocking: true,
        });
      }
      continue;
    }

    if (field.type === "group") {
      const items = Array.isArray(val) ? (val as Array<Record<string, unknown>>) : [];
      const minItems = field.minItems ?? (isRequired ? 1 : 0);
      if (items.length < minItems) {
        issues.push({
          errorCode: "GROUP_MIN_ITEMS",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "issue.MISSING",
          reason:
            locale === "zh-CN"
              ? `「${fieldLabel}」至少需要填写 ${minItems} 条记录。`
              : locale === "ja"
                ? `「${fieldLabel}」は最低 ${minItems} 件の登録が必要です。`
                : locale === "es"
                  ? `«${fieldLabel}» requiere al menos ${minItems} elemento(s).`
                  : `"${fieldLabel}" requires at least ${minItems} item(s).`,
          suggestedAction:
            locale === "zh-CN"
              ? "请点击“添加一项”补充记录。"
              : locale === "ja"
                ? "「項目を追加」を押して登録してください。"
                : locale === "es"
                  ? "Haz clic en «Agregar elemento» para añadir una fila."
                  : "Click Add item to add an entry.",
          blocking: true,
        });
      }
      // Check required children inside each group item
      items.forEach((item, idx) => {
        for (const child of field.children ?? []) {
          if (child.required && isEmptyValue(item[child.key])) {
            const childLabel =
              resolveLocalizedText(child.label, locale, definition.defaultLocale).text || child.key;
            issues.push({
              errorCode: "MISSING",
              fieldPath: `${field.key}[${idx}].${child.key}`,
              sectionId: field.sectionId,
              severity: "ERROR",
              messageKey: "issue.MISSING",
              reason:
                locale === "zh-CN"
                  ? `第 ${idx + 1} 项的「${childLabel}」尚未填写。`
                  : locale === "ja"
                    ? `${idx + 1}件目の「${childLabel}」が未入力です。`
                    : locale === "es"
                      ? `Falta «${childLabel}» en el elemento #${idx + 1}.`
                      : `Item #${idx + 1} "${childLabel}" is required.`,
              suggestedAction:
                locale === "zh-CN"
                  ? `请补充第 ${idx + 1} 项的「${childLabel}」。`
                  : locale === "ja"
                    ? `${idx + 1}件目の「${childLabel}」を入力してください。`
                    : locale === "es"
                      ? `Completa «${childLabel}» en el elemento #${idx + 1}.`
                      : `Enter "${childLabel}" for item #${idx + 1}.`,
              blocking: true,
            });
          }
        }
      });
      continue;
    }

    if (field.type === "declaration") {
      if (isRequired && val !== true) {
        issues.push({
          errorCode: "DECLARATION_REQUIRED",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "NEEDS_CONFIRMATION",
          messageKey: "issue.MISSING",
          reason:
            locale === "zh-CN"
              ? `尚未勾选确认「${fieldLabel}」。`
              : locale === "ja"
                ? `「${fieldLabel}」の確認チェックが必要です。`
                : locale === "es"
                  ? `Debes confirmar la declaración «${fieldLabel}».`
                  : `You must confirm "${fieldLabel}".`,
          suggestedAction:
            locale === "zh-CN"
              ? "请阅读声明后勾选确认框。"
              : locale === "ja"
                ? "内容を確認しチェックボックスをオンにしてください。"
                : locale === "es"
                  ? "Lee la declaración y marca la casilla de confirmación."
                  : "Read the declaration and check the confirmation box.",
          blocking: true,
        });
      }
      continue;
    }

    if (isRequired && isEmptyValue(val)) {
      issues.push({
        errorCode: "MISSING",
        fieldPath: field.key,
        sectionId: field.sectionId,
        severity: "ERROR",
        messageKey: "issue.MISSING",
        reason:
          locale === "zh-CN"
            ? `必填项「${fieldLabel}」为空。`
            : locale === "ja"
              ? `必須項目「${fieldLabel}」が未入力です。`
              : locale === "es"
                ? `El campo obligatorio «${fieldLabel}» está vacío.`
                : `Required field "${fieldLabel}" is empty.`,
        suggestedAction:
          locale === "zh-CN"
            ? `请填写「${fieldLabel}」，其他已填字段已完整保留。`
            : locale === "ja"
              ? `「${fieldLabel}」を入力してください。他の入力内容は保持されます。`
              : locale === "es"
                ? `Completa «${fieldLabel}»; los demás campos ya ingresados se conservan.`
                : `Enter "${fieldLabel}"; all other filled fields remain preserved.`,
        blocking: true,
      });
      continue;
    }

    if (!isEmptyValue(val)) {
      if (field.type === "email" && !EMAIL_RE.test(String(val).trim())) {
        issues.push({
          errorCode: "INVALID_EMAIL",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "admin.code.INVALID_FORMAT",
          reason:
            locale === "zh-CN"
              ? `「${fieldLabel}」不是有效的电子邮箱格式。`
              : locale === "ja"
                ? `「${fieldLabel}」のメールアドレス形式が正しくありません。`
                : locale === "es"
                  ? `«${fieldLabel}» no tiene un formato de correo válido.`
                  : `"${fieldLabel}" is not a valid email address.`,
          suggestedAction:
            locale === "zh-CN"
              ? "请输入类似 name@example.org 的有效邮箱地址。"
              : locale === "ja"
                ? "name@example.org のような形式で入力してください。"
                : locale === "es"
                  ? "Ingresa una dirección válida como name@example.org."
                  : "Enter a valid email such as name@example.org.",
          blocking: true,
        });
      }
      if (field.type === "date" && !ISO_DATE_RE.test(String(val).trim())) {
        issues.push({
          errorCode: "INVALID_DATE",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "paste.reasonInvalidDate",
          reason: formatMessage(locale, "paste.reasonInvalidDate"),
          suggestedAction:
            locale === "zh-CN"
              ? "请使用 YYYY-MM-DD 格式选择或输入日期。"
              : locale === "ja"
                ? "YYYY-MM-DD 形式で日付を入力してください。"
                : locale === "es"
                  ? "Usa el formato de fecha YYYY-MM-DD."
                  : "Use YYYY-MM-DD date format.",
          blocking: true,
        });
      }
      if (
        (field.type === "number" ||
          field.type === "integer" ||
          field.type === "decimal" ||
          field.type === "money" ||
          field.type === "percentage") &&
        toNumeric(val) === null
      ) {
        issues.push({
          errorCode: "INVALID_NUMBER",
          fieldPath: field.key,
          sectionId: field.sectionId,
          severity: "ERROR",
          messageKey: "admin.code.OUT_OF_RANGE",
          reason:
            locale === "zh-CN"
              ? `「${fieldLabel}」必须是有效数字。`
              : locale === "ja"
                ? `「${fieldLabel}」には有効な数値を入力してください。`
                : locale === "es"
                  ? `«${fieldLabel}» debe ser un número válido.`
                  : `"${fieldLabel}" must be a valid number.`,
          suggestedAction:
            locale === "zh-CN"
              ? "请只输入数字字符（不含单位符号）。"
              : locale === "ja"
                ? "半角数字で入力してください。"
                : locale === "es"
                  ? "Ingresa solo dígitos numéricos."
                  : "Enter numeric digits only.",
          blocking: true,
        });
      }
    }
  }

  // Evaluate declarative validation rules ONLY on visible fields
  for (const rule of definition.validationRules) {
    const baseKey = rule.targetPath.split("[")[0]?.split(".")[0] ?? rule.targetPath;
    if (!visibleKeys.has(baseKey)) continue;

    // Special group-duplicate detection if rule.errorCode === "DUPLICATE_RECEIPT_NO"
    if (rule.errorCode === "DUPLICATE_RECEIPT_NO") {
      const items = Array.isArray(values[baseKey])
        ? (values[baseKey] as Array<Record<string, unknown>>)
        : [];
      const seen = new Set<string>();
      let hasDup = false;
      for (const item of items) {
        const rec = String(item.receiptNo ?? "").trim().toUpperCase();
        if (!rec) continue;
        if (seen.has(rec)) {
          hasDup = true;
          break;
        }
        seen.add(rec);
      }
      if (hasDup) {
        const field = fieldByKey.get(baseKey);
        const label = field
          ? resolveLocalizedText(field.label, locale, definition.defaultLocale).text
          : baseKey;
        const hint = localizedRuleHint(rule.errorCode, locale, label);
        issues.push({
          errorCode: rule.errorCode,
          fieldPath: rule.targetPath,
          sectionId: rule.sectionId ?? field?.sectionId,
          severity: rule.severity ?? "ERROR",
          messageKey: rule.messageKey,
          reason: hint.reason,
          suggestedAction: hint.suggestedAction,
          blocking: (rule.severity ?? "ERROR") !== "WARNING" && (rule.severity ?? "ERROR") !== "INFO",
        });
      }
      continue;
    }

    const ok = evaluateConditionNode(rule.condition, values, attachments);
    if (!ok) {
      const field = fieldByKey.get(baseKey);
      const label = field
        ? resolveLocalizedText(field.label, locale, definition.defaultLocale).text
        : baseKey;
      const hint = localizedRuleHint(rule.errorCode, locale, label);
      issues.push({
        errorCode: rule.errorCode,
        fieldPath: rule.targetPath,
        sectionId: rule.sectionId ?? field?.sectionId,
        severity: rule.severity ?? "ERROR",
        messageKey: rule.messageKey,
        reason: hint.reason,
        suggestedAction: hint.suggestedAction,
        blocking: (rule.severity ?? "ERROR") !== "WARNING" && (rule.severity ?? "ERROR") !== "INFO",
      });
    }
  }

  return issues;
}
