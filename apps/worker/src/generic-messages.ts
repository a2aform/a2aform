// A2A Form · 通用规则预检问题的四语提示。规则可自定义 code；已知 code 使用专门文案，其余使用通用文案。

type Lang = "zh-CN" | "en" | "ja" | "es";
type Copy = { message: string; suggestion: string };

const GENERIC: Record<Lang, Copy> = {
  "zh-CN": { message: "此项内容不符合表单规则。", suggestion: "请按字段说明修改此项。" },
  en: { message: "This value does not meet the form rules.", suggestion: "Correct this item as described in the field help." },
  ja: { message: "この項目はフォームのルールを満たしていません。", suggestion: "項目の説明に従って修正してください。" },
  es: { message: "Este valor no cumple las reglas del formulario.", suggestion: "Corrige este dato según la ayuda del campo." },
};

const BY_CODE: Record<string, Record<Lang, Copy>> = {
  INVALID_EMAIL: {
    "zh-CN": { message: "请输入有效的电子邮箱地址。", suggestion: "例如 name@example.com。" },
    en: { message: "Enter a valid email address.", suggestion: "For example name@example.com." },
    ja: { message: "有効なメールアドレスを入力してください。", suggestion: "例：name@example.com。" },
    es: { message: "Introduce una dirección de correo válida.", suggestion: "Por ejemplo name@example.com." },
  },
  INVALID_PHONE: {
    "zh-CN": { message: "请输入有效的电话号码。", suggestion: "可包含国家区号、数字、空格或连字符。" },
    en: { message: "Enter a valid phone number.", suggestion: "Digits, spaces, hyphens and an optional country code are allowed." },
    ja: { message: "有効な電話番号を入力してください。", suggestion: "国番号、数字、空白、ハイフンが使えます。" },
    es: { message: "Introduce un número de teléfono válido.", suggestion: "Se permiten dígitos, espacios, guiones y el prefijo del país." },
  },
  INVALID_ID_NUMBER: {
    "zh-CN": { message: "证件号码格式不正确。", suggestion: "请按证件上的号码原样填写。" },
    en: { message: "The ID number format is not valid.", suggestion: "Enter the number exactly as shown on the ID document." },
    ja: { message: "証明書番号の形式が正しくありません。", suggestion: "証明書に記載された番号をそのまま入力してください。" },
    es: { message: "El formato del número de identificación no es válido.", suggestion: "Escribe el número tal como aparece en el documento." },
  },
  INVALID_FORMAT: {
    "zh-CN": { message: "此项格式不正确。", suggestion: "请按字段说明的格式填写。" },
    en: { message: "This value is not in the required format.", suggestion: "Use the format described in the field help." },
    ja: { message: "この項目の形式が正しくありません。", suggestion: "項目の説明にある形式で入力してください。" },
    es: { message: "Este valor no tiene el formato requerido.", suggestion: "Usa el formato indicado en la ayuda del campo." },
  },
  INVALID_LENGTH: {
    "zh-CN": { message: "此项长度不符合要求。", suggestion: "请按字段说明调整字符数。" },
    en: { message: "The length of this value is outside the allowed range.", suggestion: "Adjust the number of characters as described in the field help." },
    ja: { message: "この項目の文字数が条件を満たしていません。", suggestion: "項目の説明に従って文字数を調整してください。" },
    es: { message: "La longitud de este valor está fuera del rango permitido.", suggestion: "Ajusta el número de caracteres según la ayuda del campo." },
  },
  OUT_OF_RANGE: {
    "zh-CN": { message: "此项数值超出允许范围。", suggestion: "请填写允许范围内的数值。" },
    en: { message: "This number is outside the allowed range.", suggestion: "Enter a number within the allowed range." },
    ja: { message: "この項目の数値が許容範囲外です。", suggestion: "許容範囲内の数値を入力してください。" },
    es: { message: "Este número está fuera del rango permitido.", suggestion: "Introduce un número dentro del rango permitido." },
  },
  PATTERN_MISMATCH: {
    "zh-CN": { message: "此项格式与要求不一致。", suggestion: "请按字段说明的格式填写。" },
    en: { message: "This value does not match the required format.", suggestion: "Use the format described in the field help." },
    ja: { message: "この項目は指定された形式と一致しません。", suggestion: "項目の説明にある形式で入力してください。" },
    es: { message: "Este valor no coincide con el formato requerido.", suggestion: "Usa el formato indicado en la ayuda del campo." },
  },
  FIELD_MISMATCH: {
    "zh-CN": { message: "此项与相关字段不一致或不满足比较条件。", suggestion: "请核对此项与相关字段。" },
    en: { message: "This value does not agree with the related field.", suggestion: "Check this item and the related field." },
    ja: { message: "この項目は関連する項目と一致しないか、比較条件を満たしていません。", suggestion: "この項目と関連する項目を確認してください。" },
    es: { message: "Este valor no concuerda con el campo relacionado.", suggestion: "Revisa este dato y el campo relacionado." },
  },
  CONDITIONALLY_REQUIRED: {
    "zh-CN": { message: "根据已填写的其他内容，此项必须填写。", suggestion: "请填写此项。" },
    en: { message: "This item is required based on your other answers.", suggestion: "Fill in this item." },
    ja: { message: "他の回答内容により、この項目は必須です。", suggestion: "この項目を入力してください。" },
    es: { message: "Este dato es obligatorio según tus otras respuestas.", suggestion: "Completa este dato." },
  },
  ATTACHMENT_CONTENT_MISMATCH: {
    "zh-CN": { message: "附件上的编号与填写的编号不一致。", suggestion: "请只更换该附件，或改正填写的编号。" },
    en: { message: "The number on the attachment does not match the number entered.", suggestion: "Replace only this attachment, or correct the number entered." },
    ja: { message: "添付ファイルの番号が入力した番号と一致しません。", suggestion: "この添付ファイルだけを差し替えるか、入力した番号を修正してください。" },
    es: { message: "El número del adjunto no coincide con el número introducido.", suggestion: "Sustituye solo este adjunto o corrige el número introducido." },
  },
};


/**
 * 内置（非通用规则）预检问题的四语提示。此前这些 code 固定返回英文，
 * 导致中文、日文、西班牙文页面上出现英文的“缺少必填项”等提示。
 */
const BUILTIN: Record<string, Record<Lang, Copy>> = {
  MISSING: {
    "zh-CN": { message: "请补充这一项。", suggestion: "请填写此项，或上传所需附件。" },
    en: { message: "Please complete this item.", suggestion: "Provide a value or upload the required file." },
    ja: { message: "この項目を入力してください。", suggestion: "この項目を入力するか、必要なファイルをアップロードしてください。" },
    es: { message: "Completa este apartado.", suggestion: "Escribe un valor o sube el archivo requerido." },
  },
  REQUIRED: {
    "zh-CN": { message: "请补充这一项。", suggestion: "请填写此项，或上传所需附件。" },
    en: { message: "Please complete this item.", suggestion: "Provide a value or upload the required file." },
    ja: { message: "この項目を入力してください。", suggestion: "この項目を入力するか、必要なファイルをアップロードしてください。" },
    es: { message: "Completa este apartado.", suggestion: "Escribe un valor o sube el archivo requerido." },
  },
  REPLACEMENT_REQUIRED: {
    "zh-CN": { message: "重新提交前，请先更新经办人要求补交的项目。", suggestion: "请修改或更换经办人指定的字段或附件。" },
    en: { message: "Requested correction item must be updated before resubmitting.", suggestion: "Replace or update the requested field or attachment." },
    ja: { message: "再提出する前に、担当者が指定した項目を更新してください。", suggestion: "指定された項目または添付ファイルを修正・差し替えしてください。" },
    es: { message: "Antes de volver a enviar, actualiza el elemento solicitado por el revisor.", suggestion: "Corrige o sustituye el campo o archivo solicitado." },
  },
  INVALID_DATE: {
    "zh-CN": { message: "日期必须是有效的 YYYY-MM-DD 日期。", suggestion: "请按 YYYY-MM-DD 格式填写日期。" },
    en: { message: "Date must be a valid YYYY-MM-DD calendar date.", suggestion: "Enter the date in YYYY-MM-DD format." },
    ja: { message: "日付は有効な YYYY-MM-DD 形式で入力してください。", suggestion: "YYYY-MM-DD 形式で日付を入力してください。" },
    es: { message: "La fecha debe ser una fecha válida con formato AAAA-MM-DD.", suggestion: "Escribe la fecha con formato AAAA-MM-DD." },
  },
  TOO_FEW_ITEMS: {
    "zh-CN": { message: "该重复分组的条目数少于最少要求。", suggestion: "请添加更多条目以满足最少数量要求。" },
    en: { message: "This repeated group has fewer items than required.", suggestion: "Add more items to meet the minimum required count." },
    ja: { message: "この繰り返しグループの項目数が最小数未満です。", suggestion: "最小項目数を満たすように項目を追加してください。" },
    es: { message: "Este grupo repetido tiene menos elementos de los requeridos.", suggestion: "Agrega más elementos para cumplir el mínimo requerido." },
  },
  TOO_MANY_ITEMS: {
    "zh-CN": { message: "该重复分组的条目数超过了最多限制。", suggestion: "请删除多余的条目以符合数量上限。" },
    en: { message: "This repeated group exceeds the maximum number of items allowed.", suggestion: "Remove extra items to stay within the allowed limit." },
    ja: { message: "この繰り返しグループの項目数が上限を超えています。", suggestion: "上限以内に収まるよう余分な項目を削除してください。" },
    es: { message: "Este grupo repetido supera el número máximo de elementos permitidos.", suggestion: "Elimina los elementos adicionales para cumplir el límite." },
  },
  INVALID_RANGE: {
    "zh-CN": { message: "结束日期不得早于开始日期。", suggestion: "请检查并修正日期范围。" },
    en: { message: "End date must be on or after the start date.", suggestion: "Check and correct the date range." },
    ja: { message: "終了日は開始日以降の日付にしてください。", suggestion: "日付の範囲を確認して修正してください。" },
    es: { message: "La fecha de fin no puede ser anterior a la fecha de inicio.", suggestion: "Revisa y corrige el intervalo de fechas." },
  },
};

/** 表单编辑器为 requiredWhen 规则生成的默认 code，与 CONDITIONALLY_REQUIRED 同义。 */
const CODE_ALIASES: Record<string, string> = { REQUIRED_WHEN: "CONDITIONALLY_REQUIRED" };

/** 内置预检问题的本地化文案；未知 code 返回 null。 */
export function builtinIssueCopy(code: string, language: string | undefined): Copy | null {
  const known = BUILTIN[code];
  return known ? known[lang(language)] : null;
}

const GENERIC_CODES = new Set(Object.keys(BY_CODE));
const LEGACY_CODES = new Set(["MISSING", "REPLACEMENT_REQUIRED", "MANUAL_REVIEW_REQUESTED", "REVIEW_REQUIRED", "INVALID_DATE", "INVALID_RANGE", "LEASE_NO_MISMATCH", "DOCUMENT_MISMATCH", "SIGNATURES_INCOMPLETE", "EVIDENCE_NOT_ACCEPTED", "INVALID_ATTACHMENT", "UNSAFE_ATTACHMENT", "INVALID_VALUE"]);

/** op -> 默认 code，便于自定义 code 时仍按规则类型给出文案。 */
export const GENERIC_DEFAULT_CODES: Record<string, string> = {
  format: "INVALID_FORMAT",
  length: "INVALID_LENGTH",
  numericRange: "OUT_OF_RANGE",
  pattern: "PATTERN_MISMATCH",
  compare: "FIELD_MISMATCH",
  requiredWhen: "CONDITIONALLY_REQUIRED",
  attachmentMatchesField: "ATTACHMENT_CONTENT_MISMATCH",
};

function lang(l: string | undefined): Lang {
  return l === "en" || l === "ja" || l === "es" ? l : "zh-CN";
}

/**
 * 仅处理通用规则产生的问题；返回 null 表示沿用原有文案。
 * genericCodes 为本次表单定义中通用规则使用的 code 集合。
 */
export function genericIssueCopy(code: string, language: string | undefined, genericCodes?: ReadonlySet<string>): Copy | null {
  const known = BY_CODE[CODE_ALIASES[code] ?? code];
  if (known) return known[lang(language)];
  if (genericCodes?.has(code) && !LEGACY_CODES.has(code)) return GENERIC[lang(language)];
  return null;
}

export function isKnownGenericCode(code: string): boolean {
  return GENERIC_CODES.has(code);
}
