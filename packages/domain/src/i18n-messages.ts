/**
 * Four-locale (zh-CN, en, ja, es) friendly validation explanation & suggestion generator
 * plus translation completeness verification (TH-012).
 *
 * Reusable across Web UI, MCP, A2A, and backend precheck responses.
 */

import {
  DOMAIN_DEFAULT_LOCALE,
  DOMAIN_SUPPORTED_LOCALES,
  type DomainLocale,
  type FormDefinitionSpec,
  type FormFieldSpec,
  type LocalizedText,
  type UnifiedValidationIssue,
} from "./catalog-models.ts";

interface MessageTemplate {
  readonly reason: Record<DomainLocale, string>;
  readonly suggestedAction: Record<DomainLocale, string>;
}

const MESSAGE_CATALOG: Readonly<Record<string, MessageTemplate>> = {
  "validation.required": {
    reason: {
      "zh-CN": "「{field}」为必填项，当前为空。",
      en: '"{field}" is required and cannot be empty.',
      ja: "「{field}」は必須項目ですが未入力です。",
      es: '"{field}" es obligatorio y no puede estar vacío.',
    },
    suggestedAction: {
      "zh-CN": "请补充填写「{field}」，其余已填内容已为您保留。",
      en: 'Please fill in "{field}". Your other valid entries are preserved.',
      ja: "「{field}」を入力してください。他の入力済み内容は保持されています。",
      es: 'Complete "{field}". El resto de sus datos válidos se conserva.',
    },
  },
  "validation.attachment_required": {
    reason: {
      "zh-CN": "缺少必需的材料附件「{field}」。",
      en: 'Required attachment "{field}" is missing.',
      ja: "必須の添付書類「{field}」が不足しています。",
      es: 'Falta el documento adjunto obligatorio "{field}".',
    },
    suggestedAction: {
      "zh-CN": "请上传符合格式与大小要求的「{field}」，其他已填字段无需重填。",
      en: 'Please upload "{field}" in an accepted format and size. Other entries remain saved.',
      ja: "対応形式・サイズ内の「{field}」をアップロードしてください。",
      es: 'Suba "{field}" con un formato y tamaño válidos. Sus demás datos permanecen guardados.',
    },
  },
  "validation.invalid_text": {
    reason: {
      "zh-CN": "「{field}」必须为单行有效文本，不能包含换行符或控制字符。",
      en: '"{field}" must be a valid single-line text without line breaks or control characters.',
      ja: "「{field}」は改行や制御文字を含まない1行テキストで入力してください。",
      es: '"{field}" debe ser un texto válido de una sola línea sin saltos de línea ni caracteres de control.',
    },
    suggestedAction: {
      "zh-CN": "请移除换行或非法控制字符后重新确认。",
      en: "Remove line breaks or control characters and re-check.",
      ja: "改行や制御文字を取り除いて再確認してください。",
      es: "Elimine los saltos de línea o caracteres de control y vuelva a comprobar.",
    },
  },
  "validation.invalid_integer": {
    reason: {
      "zh-CN": "「{field}」必须为有效整数。",
      en: '"{field}" must be a valid integer.',
      ja: "「{field}」は有効な整数で入力してください。",
      es: '"{field}" debe ser un número entero válido.',
    },
    suggestedAction: {
      "zh-CN": "请输入不含小数点的整数，例如 1 或 42。",
      en: "Enter a whole number without decimals, e.g. 1 or 42.",
      ja: "小数点を含まない整数（例: 1、42）を入力してください。",
      es: "Introduzca un número entero sin decimales, por ejemplo 1 o 42.",
    },
  },
  "validation.invalid_decimal": {
    reason: {
      "zh-CN": "「{field}」不是有效的十进制数值或超出允许的小数位数。",
      en: '"{field}" is not a valid decimal number or exceeds allowed decimal precision.',
      ja: "「{field}」は有効な小数ではないか、許可された小数桁数を超えています。",
      es: '"{field}" no es un número decimal válido o supera la precisión permitida.',
    },
    suggestedAction: {
      "zh-CN": "请输入规范数值（如 12.50），并遵循小数位限制。",
      en: "Enter a valid numeric value (e.g. 12.50) within the allowed decimal places.",
      ja: "許可された小数桁数以内の数値（例: 12.50）を入力してください。",
      es: "Introduzca un número válido (p. ej. 12.50) dentro de los decimales permitidos.",
    },
  },
  "validation.invalid_money": {
    reason: {
      "zh-CN": "「{field}」的金额格式或币种精度无效（{currency} 允许 {scale} 位小数）。",
      en: '"{field}" has an invalid monetary format or precision ({currency} allows {scale} decimal places).',
      ja: "「{field}」の金額形式または通貨精度が無効です（{currency} は小数 {scale} 桁まで）。",
      es: '"{field}" tiene un formato o precisión monetaria no válidos ({currency} admite {scale} decimales).',
    },
    suggestedAction: {
      "zh-CN": "请提供有效币种和符合精度要求的金额（例如 USD 为 2 位小数、JPY 为整数）。",
      en: "Provide a valid currency code and amount matching its minor-unit precision (e.g., 2 decimals for USD, 0 for JPY).",
      ja: "有効な通貨コードと最小単位精度に合った金額を入力してください（USD は2桁、JPY は整数）。",
      es: "Indique una moneda válida y un importe acorde a sus decimales (p. ej., 2 para USD, 0 para JPY).",
    },
  },
  "validation.invalid_percentage": {
    reason: {
      "zh-CN": "「{field}」必须为有效的百分比数值。",
      en: '"{field}" must be a valid percentage value.',
      ja: "「{field}」は有効なパーセンテージ数値である必要があります。",
      es: '"{field}" debe ser un porcentaje válido.',
    },
    suggestedAction: {
      "zh-CN": "请输入 0 到 100 之间的百分比数值（如 15 或 12.5%）。",
      en: "Enter a percentage value between 0 and 100 (e.g. 15 or 12.5%).",
      ja: "0〜100 の範囲のパーセンテージ（例: 15 や 12.5%）を入力してください。",
      es: "Introduzca un porcentaje entre 0 y 100 (p. ej. 15 o 12.5%).",
    },
  },
  "validation.invalid_date": {
    reason: {
      "zh-CN": "「{field}」不是有效的日历日期（格式需为 YYYY-MM-DD）。",
      en: '"{field}" is not a valid calendar date (expected YYYY-MM-DD).',
      ja: "「{field}」は有効な日付ではありません（YYYY-MM-DD 形式で入力してください）。",
      es: '"{field}" no es una fecha de calendario válida (formato esperado YYYY-MM-DD).',
    },
    suggestedAction: {
      "zh-CN": "请使用真实存在的 YYYY-MM-DD 日期（如 2026-06-01）。",
      en: "Use a real calendar date formatted as YYYY-MM-DD (e.g. 2026-06-01).",
      ja: "実在する日付を YYYY-MM-DD 形式（例: 2026-06-01）で入力してください。",
      es: "Use una fecha real en formato YYYY-MM-DD (p. ej. 2026-06-01).",
    },
  },
  "validation.invalid_time": {
    reason: {
      "zh-CN": "「{field}」不是有效的 24 小时制时间（格式 HH:MM 或 HH:MM:SS）。",
      en: '"{field}" is not a valid 24-hour time (expected HH:MM or HH:MM:SS).',
      ja: "「{field}」は有効な24時間制時刻ではありません（HH:MM または HH:MM:SS）。",
      es: '"{field}" no es una hora válida de 24 horas (HH:MM o HH:MM:SS).',
    },
    suggestedAction: {
      "zh-CN": "请输入 00:00 至 23:59:59 之间的时间。",
      en: "Enter a time between 00:00 and 23:59:59.",
      ja: "00:00 から 23:59:59 の範囲で入力してください。",
      es: "Introduzca una hora entre 00:00 y 23:59:59.",
    },
  },
  "validation.date_range_inverted": {
    reason: {
      "zh-CN": "「{field}」的结束日期早于开始日期，存在日期倒置。",
      en: '"{field}" has an end date earlier than its start date.',
      ja: "「{field}」の終了日が開始日より前になっています。",
      es: '"{field}" tiene una fecha de fin anterior a la fecha de inicio.',
    },
    suggestedAction: {
      "zh-CN": "请核对起止日期，确保结束日期不早于开始日期。",
      en: "Verify the start and end dates so that the end date is on or after the start date.",
      ja: "開始日と終了日を確認し、終了日が開始日以降になるよう修正してください。",
      es: "Compruebe las fechas para asegurar que la fecha de fin sea igual o posterior a la de inicio.",
    },
  },
  "validation.invalid_boolean": {
    reason: {
      "zh-CN": "「{field}」必须为是/否布尔值。",
      en: '"{field}" must be a boolean true/false value.',
      ja: "「{field}」は真偽値（はい/いいえ）で指定してください。",
      es: '"{field}" debe ser un valor booleano (verdadero/falso).',
    },
    suggestedAction: {
      "zh-CN": "请选择明确的是或否选项。",
      en: "Select either true or false.",
      ja: "はい または いいえ を選択してください。",
      es: "Seleccione verdadero o falso.",
    },
  },
  "validation.invalid_option": {
    reason: {
      "zh-CN": "「{field}」的值不在允许的选项列表中或该选项已停用。",
      en: '"{field}" contains a value outside the allowed active options.',
      ja: "「{field}」の値が許可された有効な選択肢に含まれていません。",
      es: '"{field}" contiene un valor fuera de las opciones activas permitidas.',
    },
    suggestedAction: {
      "zh-CN": "请从提供的有效选项中重新选择。",
      en: "Select one of the available active options.",
      ja: "提供されている有効な選択肢から選び直してください。",
      es: "Seleccione una de las opciones activas disponibles.",
    },
  },
  "validation.invalid_country": {
    reason: {
      "zh-CN": "「{field}」不是有效的 ISO-3166-1 两位国家或地区代码。",
      en: '"{field}" is not a valid ISO-3166-1 alpha-2 country/region code.',
      ja: "「{field}」は有効な ISO-3166-1 2文字国・地域コードではありません。",
      es: '"{field}" no es un código de país o región ISO-3166-1 alfa-2 válido.',
    },
    suggestedAction: {
      "zh-CN": "请使用两位代码，例如 CN、US、JP、ES。",
      en: "Use a two-letter country/region code such as US, CN, JP, or ES.",
      ja: "JP、US、CN、ES などの2文字コードを指定してください。",
      es: "Use un código de dos letras como ES, US, CN o JP.",
    },
  },
  "validation.invalid_person_name": {
    reason: {
      "zh-CN": "「{field}」包含无效字符或缺少必要的姓名部分。",
      en: '"{field}" contains invalid characters or is missing required name parts.',
      ja: "「{field}」に無効な文字が含まれているか、氏名の必須部分が不足しています。",
      es: '"{field}" contiene caracteres no válidos o le faltan partes obligatorias del nombre.',
    },
    suggestedAction: {
      "zh-CN": "请输入规范姓名（支持中文、拉丁字符、假名等，不含数字或控制符）。",
      en: "Enter a valid personal name (Unicode letters supported; avoid digits or control characters).",
      ja: "有効な氏名を入力してください（漢字・かな・ラテン文字対応、数字や制御文字不可）。",
      es: "Introduzca un nombre válido (se admiten letras Unicode; evite dígitos o caracteres de control).",
    },
  },
  "validation.invalid_address": {
    reason: {
      "zh-CN": "「{field}」的结构化地址不完整或邮编格式不符合目标地区要求。",
      en: '"{field}" has an incomplete structured address or invalid postal code for its country.',
      ja: "「{field}」の住所情報が不完全か、対象地域の郵便番号形式に一致しません。",
      es: '"{field}" tiene una dirección estructurada incompleta o un código postal no válido para el país.',
    },
    suggestedAction: {
      "zh-CN": "请补齐国家/地区、城市、详细地址及符合当地格式的邮编。",
      en: "Provide country, city, street line 1, and a region-appropriate postal code.",
      ja: "国・地域、市区町村、番地、および地域形式に沿った郵便番号を入力してください。",
      es: "Complete país, ciudad, dirección y un código postal válido para la región.",
    },
  },
  "validation.invalid_email": {
    reason: {
      "zh-CN": "「{field}」不是有效的电子邮箱地址。",
      en: '"{field}" is not a valid email address.',
      ja: "「{field}」は有効なメールアドレスではありません。",
      es: '"{field}" no es una dirección de correo electrónico válida.',
    },
    suggestedAction: {
      "zh-CN": "请检查邮箱拼写，例如 name@example.org。",
      en: "Check the email address format, e.g. name@example.org.",
      ja: "メールアドレスの形式（例: name@example.org）を確認してください。",
      es: "Verifique el formato del correo electrónico, p. ej. name@example.org.",
    },
  },
  "validation.invalid_phone": {
    reason: {
      "zh-CN": "「{field}」不是有效的国际电话号码（E.164 格式）。",
      en: '"{field}" is not a valid international phone number (E.164).',
      ja: "「{field}」は有効な国際電話番号（E.164形式）ではありません。",
      es: '"{field}" no es un número de teléfono internacional válido (E.164).',
    },
    suggestedAction: {
      "zh-CN": "请包含国家区号并输入 7 至 15 位数字，例如 +86 13800138000 或 +1-202-555-0142。",
      en: "Include the country dialing code with 7 to 15 digits, e.g. +1-202-555-0142.",
      ja: "国番号を含めて7〜15桁で入力してください（例: +81-3-1234-5678）。",
      es: "Incluya el prefijo internacional con entre 7 y 15 dígitos, p. ej. +34 612 345 678.",
    },
  },
  "validation.invalid_identifier": {
    reason: {
      "zh-CN": "「{field}」的编号格式不规范。",
      en: '"{field}" is not a valid identifier code.',
      ja: "「{field}」の識別番号形式が正しくありません。",
      es: '"{field}" no tiene un formato de identificador válido.',
    },
    suggestedAction: {
      "zh-CN": "请核对编号中的字母、数字和连字符（如 ZL-2846）。",
      en: "Check the identifier letters, digits, and hyphens (e.g. ZL-2846).",
      ja: "識別番号の英数字とハイフン（例: ZL-2846）を確認してください。",
      es: "Compruebe las letras, dígitos y guiones del identificador (p. ej. ZL-2846).",
    },
  },
  "validation.invalid_identity_document": {
    reason: {
      "zh-CN": "「{field}」的证件类型、证件号校验或有效期无效。",
      en: '"{field}" has an invalid identity document type, number checksum, or expiry date.',
      ja: "「{field}」の本人確認書類の種類・番号・有効期限が無効です。",
      es: '"{field}" tiene un tipo de documento, número o fecha de vencimiento no válidos.',
    },
    suggestedAction: {
      "zh-CN": "请核对证件类型和证件号码（身份证号需通过校验位核验）。",
      en: "Verify the document type and document number format.",
      ja: "書類の種類と番号を正しく入力してください。",
      es: "Verifique el tipo y número de documento de identidad.",
    },
  },
  "validation.invalid_file": {
    reason: {
      "zh-CN": "附件「{field}」的格式、大小或安全状态不符合要求。",
      en: 'Attachment "{field}" does not satisfy type, size, or safety scan requirements.',
      ja: "添付ファイル「{field}」の形式・サイズまたは安全検査状態が要件を満たしていません。",
      es: 'El archivo adjunto "{field}" no cumple los requisitos de tipo, tamaño o seguridad.',
    },
    suggestedAction: {
      "zh-CN": "请替换为允许类型、未超大小限制且通过安全扫描的文件。",
      en: "Upload an allowed file type within the size limit that passes safety scanning.",
      ja: "許可された形式・サイズ内で安全検査済みのファイルに差し替えてください。",
      es: "Reemplace el archivo por uno de tipo permitido, dentro del tamaño límite y escaneado.",
    },
  },
  "validation.declaration_required": {
    reason: {
      "zh-CN": "必须勾选并确认声明项「{field}」。",
      en: 'Declaration "{field}" must be explicitly accepted.',
      ja: "宣誓・確認項目「{field}」への同意が必要です。",
      es: 'Debe aceptar explícitamente la declaración "{field}".',
    },
    suggestedAction: {
      "zh-CN": "请仔细阅读声明内容并勾选确认。",
      en: "Review the declaration statement and check to confirm.",
      ja: "内容を確認のうえ同意チェックを入れてください。",
      es: "Revise la declaración y marque la casilla de confirmación.",
    },
  },
  "validation.range_or_length": {
    reason: {
      "zh-CN": "「{field}」超出允许的数值或长度范围。",
      en: '"{field}" is outside the permitted numeric or length range.',
      ja: "「{field}」が許可された数値または文字数の範囲外です。",
      es: '"{field}" está fuera del rango numérico o de longitud permitido.',
    },
    suggestedAction: {
      "zh-CN": "请根据提示范围调整「{field}」的值。",
      en: 'Adjust "{field}" to fall within the specified limits.',
      ja: "指定された範囲内に収まるよう「{field}」を修正してください。",
      es: 'Ajuste "{field}" para que esté dentro de los límites indicados.',
    },
  },
  "validation.pattern_mismatch": {
    reason: {
      "zh-CN": "「{field}」不符合规定的格式规则。",
      en: '"{field}" does not match the required format pattern.',
      ja: "「{field}」が規定の形式パターンに一致しません。",
      es: '"{field}" no coincide con el patrón de formato requerido.',
    },
    suggestedAction: {
      "zh-CN": "请对照示例格式修改「{field}」。",
      en: 'Update "{field}" to match the expected format.',
      ja: "規定の形式に合わせて「{field}」を修正してください。",
      es: 'Corrija "{field}" para que coincida con el formato esperado.',
    },
  },
  "validation.sum_mismatch": {
    reason: {
      "zh-CN": "「{field}」的合计金额与明细累加结果不一致。",
      en: 'The total in "{field}" does not match the exact sum of its line items.',
      ja: "「{field}」の合計額が明細の合算結果と一致しません。",
      es: 'El total en "{field}" no coincide con la suma exacta de las partidas.',
    },
    suggestedAction: {
      "zh-CN": "请核对每条明细金额并更新合计，避免手工加总偏差。",
      en: "Verify each line item amount and update the declared total to match the exact sum.",
      ja: "各明細の金額を確認し、正確な合計額に修正してください。",
      es: "Verifique cada partida y actualice el total declarado para que coincida exactamente.",
    },
  },
  "validation.rule_failed": {
    reason: {
      "zh-CN": "「{field}」未通过跨字段或业务规则校验（{code}）。",
      en: '"{field}" failed cross-field or business validation ({code}).',
      ja: "「{field}」が項目間または業務ルール検証（{code}）に一致しません。",
      es: '"{field}" no superó la validación entre campos o reglas ({code}).',
    },
    suggestedAction: {
      "zh-CN": "请仅核对并修正「{field}」，其余正确填写的数据已保留。",
      en: 'Review and correct only "{field}". All other valid fields remain preserved.',
      ja: "「{field}」のみ確認・修正してください。他の正しい入力内容は保持されます。",
      es: 'Revise y corrija únicamente "{field}". Los demás campos válidos se conservan.',
    },
  },
  "validation.group_bounds": {
    reason: {
      "zh-CN": "重复字段组「{field}」的条目数量不符合要求。",
      en: 'Repeated group "{field}" item count is outside the allowed bounds.',
      ja: "繰り返しグループ「{field}」の件数が許可範囲外です。",
      es: 'El número de elementos del grupo repetible "{field}" está fuera del límite permitido.',
    },
    suggestedAction: {
      "zh-CN": "请按要求增删「{field}」中的记录条目。",
      en: 'Add or remove entries in "{field}" to satisfy the item count requirement.',
      ja: "要件を満たす件数になるよう「{field}」の項目を追加・削除してください。",
      es: 'Agregue o elimine elementos en "{field}" hasta cumplir con el límite requerido.',
    },
  },
  "validation.readonly_modified": {
    reason: {
      "zh-CN": "「{field}」为只读或自动计算字段，不能手动覆盖。",
      en: '"{field}" is read-only or calculated and cannot be overwritten manually.',
      ja: "「{field}」は読み取り専用または自動計算項目のため手動変更できません。",
      es: '"{field}" es de solo lectura o calculado y no puede modificarse manualmente.',
    },
    suggestedAction: {
      "zh-CN": "请保留系统生成值，或修改其依赖的源字段。",
      en: "Keep the system-calculated value or edit the source fields instead.",
      ja: "自動算出値を保持するか、元の参照項目を修正してください。",
      es: "Mantenga el valor calculado o edite los campos de origen.",
    },
  },
};

function interpolate(
  template: string,
  params?: Record<string, string | number | boolean>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const value = params[key];
    return value === undefined ? "" : String(value);
  });
}

export interface ResolvedText {
  readonly text: string;
  readonly resolvedLocale: DomainLocale | string;
  readonly usedFallback: boolean;
}

/**
 * Resolves a string or 4-locale LocalizedText with explicit fallback reporting.
 */
export function resolveLocalizedText(
  input: string | LocalizedText | undefined,
  locale: DomainLocale = DOMAIN_DEFAULT_LOCALE,
  fallbackLocale: DomainLocale = DOMAIN_DEFAULT_LOCALE,
): ResolvedText {
  if (input === undefined) {
    return { text: "", resolvedLocale: fallbackLocale, usedFallback: true };
  }
  if (typeof input === "string") {
    return { text: input, resolvedLocale: fallbackLocale, usedFallback: false };
  }
  const direct = input[locale];
  if (typeof direct === "string" && direct.trim().length > 0) {
    return { text: direct, resolvedLocale: locale, usedFallback: false };
  }
  const fallback = input[fallbackLocale];
  if (typeof fallback === "string" && fallback.trim().length > 0) {
    return { text: fallback, resolvedLocale: fallbackLocale, usedFallback: true };
  }
  for (const candidate of DOMAIN_SUPPORTED_LOCALES) {
    const val = input[candidate];
    if (typeof val === "string" && val.trim().length > 0) {
      return { text: val, resolvedLocale: candidate, usedFallback: true };
    }
  }
  return { text: "", resolvedLocale: fallbackLocale, usedFallback: true };
}

/**
 * Generates localized friendly reason & suggestedAction for a UnifiedValidationIssue.
 */
export function localizeValidationIssue(
  issue: UnifiedValidationIssue,
  locale: DomainLocale = DOMAIN_DEFAULT_LOCALE,
): UnifiedValidationIssue {
  const entry = MESSAGE_CATALOG[issue.messageKey] ?? MESSAGE_CATALOG["validation.rule_failed"]!;
  const params: Record<string, string | number | boolean> = {
    field: issue.fieldPath,
    code: issue.errorCode,
    ...issue.messageParams,
  };
  const reason = interpolate(entry.reason[locale] ?? entry.reason["en"], params);
  const suggestedAction = interpolate(
    entry.suggestedAction[locale] ?? entry.suggestedAction["en"],
    params,
  );
  return {
    ...issue,
    reason,
    suggestedAction,
  };
}

export function localizeValidationIssues(
  issues: readonly UnifiedValidationIssue[],
  locale: DomainLocale = DOMAIN_DEFAULT_LOCALE,
): UnifiedValidationIssue[] {
  return issues.map((issue) => localizeValidationIssue(issue, locale));
}

export interface TranslationGap {
  readonly locale: DomainLocale;
  readonly path: string;
  readonly critical: boolean;
}

export interface TranslationCompletenessReport {
  readonly complete: boolean;
  readonly missingCritical: readonly TranslationGap[];
  readonly missingOptional: readonly TranslationGap[];
  readonly localesReadyForFormalPublish: readonly DomainLocale[];
}

function hasTextForLocale(value: string | LocalizedText | undefined, locale: DomainLocale): boolean {
  if (value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  const localized = value[locale];
  return typeof localized === "string" && localized.trim().length > 0;
}

function inspectFieldsTranslations(
  fields: readonly FormFieldSpec[],
  prefix: string,
  locale: DomainLocale,
  missingCritical: TranslationGap[],
  missingOptional: TranslationGap[],
): void {
  for (const field of fields) {
    const path = prefix ? `${prefix}.${field.key}` : field.key;
    if (!hasTextForLocale(field.label, locale)) {
      missingCritical.push({ locale, path: `${path}.label`, critical: true });
    }
    if (field.help !== undefined && !hasTextForLocale(field.help, locale)) {
      missingOptional.push({ locale, path: `${path}.help`, critical: false });
    }
    if (field.options) {
      for (const opt of field.options) {
        if (!hasTextForLocale(opt.label, locale)) {
          missingCritical.push({
            locale,
            path: `${path}.options[${opt.value}].label`,
            critical: true,
          });
        }
      }
    }
    if (field.children) {
      inspectFieldsTranslations(field.children, path, locale, missingCritical, missingOptional);
    }
  }
}

/**
 * Checks translation completeness across declared supportedLocales (TH-012).
 * Missing critical labels/titles/options prevent formal publishing for that locale.
 */
export function checkTranslationCompleteness(
  definition: FormDefinitionSpec,
  targetLocales: readonly DomainLocale[] = definition.supportedLocales,
): TranslationCompletenessReport {
  const missingCritical: TranslationGap[] = [];
  const missingOptional: TranslationGap[] = [];
  const localesReadyForFormalPublish: DomainLocale[] = [];

  for (const locale of targetLocales) {
    const beforeCount = missingCritical.length;
    if (!hasTextForLocale(definition.title, locale)) {
      missingCritical.push({ locale, path: "title", critical: true });
    }
    if (definition.description !== undefined && !hasTextForLocale(definition.description, locale)) {
      missingOptional.push({ locale, path: "description", critical: false });
    }
    for (const section of definition.sections) {
      if (!hasTextForLocale(section.title, locale)) {
        missingCritical.push({
          locale,
          path: `sections.${section.sectionId}.title`,
          critical: true,
        });
      }
    }
    inspectFieldsTranslations(definition.fields, "", locale, missingCritical, missingOptional);
    for (const att of definition.attachmentRequirements) {
      if (!hasTextForLocale(att.label, locale)) {
        missingCritical.push({
          locale,
          path: `attachmentRequirements.${att.requirementId}.label`,
          critical: true,
        });
      }
    }
    if (missingCritical.length === beforeCount) {
      localesReadyForFormalPublish.push(locale);
    }
  }

  return {
    complete: missingCritical.length === 0,
    missingCritical,
    missingOptional,
    localesReadyForFormalPublish,
  };
}
