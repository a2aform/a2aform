import type { LocalField } from "./document";
import type { HelpLocale } from "./interpret";
import { langIndex } from "./words";

// Translate common labels only. Always keep the original field and value visible.
const dictionary: [RegExp, string, string, string, string][] = [
  [/^(full ?name|name|姓名|氏名|nombre completo|nombre)$/i, "姓名", "Full name", "氏名", "Nombre completo"],
  [/^(family ?name|surnames?|last ?name|姓|apellidos?)$/i, "姓", "Family name", "姓", "Apellidos"],
  [/^(given ?names?|first ?name|名|nombres?)$/i, "名", "Given name", "名", "Nombre"],
  [
    /^(middle ?name|中间名|ミドルネーム|segundo nombre)$/i,
    "中间名",
    "Middle name",
    "ミドルネーム",
    "Segundo nombre",
  ],
  [/^(address|street address|住址|地址|住所|dirección)$/i, "地址", "Address", "住所", "Dirección"],
  [
    /^(e[ -]?mail( address)?|邮箱|电子邮箱|メールアドレス|correo electrónico)$/i,
    "电子邮箱",
    "Email",
    "メールアドレス",
    "Correo electrónico",
  ],
  [
    /^(mobile|phone( number)?|tel|telephone|电话|手机|電話番号|teléfono)$/i,
    "电话",
    "Phone",
    "電話番号",
    "Teléfono",
  ],
  [
    /^(date of birth|dob|出生日期|生年月日|fecha de nacimiento)$/i,
    "出生日期",
    "Date of birth",
    "生年月日",
    "Fecha de nacimiento",
  ],
  [/^(employer|雇主|勤務先|empleador)$/i, "雇主", "Employer", "勤務先", "Empleador"],
  [
    /^(zip( code)?|postal code|邮编|郵便番号|código postal)$/i,
    "邮编",
    "Postal code",
    "郵便番号",
    "Código postal",
  ],
  [
    /^(mailing address|通讯地址|邮寄地址|送付先|dirección postal)$/i,
    "邮寄地址",
    "Mailing address",
    "送付先",
    "Dirección postal",
  ],
  [
    /^(place of birth|出生地|lugar de nacimiento)$/i,
    "出生地",
    "Place of birth",
    "出生地",
    "Lugar de nacimiento",
  ],
  [/^(occupation|职业|職業|ocupación)$/i, "职业", "Occupation", "職業", "Ocupación"],
  [
    /^(emergency contact|紧急联系人|緊急連絡先|contacto de emergencia)$/i,
    "紧急联系人",
    "Emergency contact",
    "緊急連絡先",
    "Contacto de emergencia",
  ],
  [/^(country|国家|国|país)$/i, "国家", "Country", "国", "País"],
  [/^(city|城市|市区町村|ciudad)$/i, "城市", "City", "市区町村", "Ciudad"],
];

export function translatedLabel(label: string, locale: HelpLocale): string {
  const simple = label.replace(/[_*]/g, " ").trim();
  const found = dictionary.find(([re]) => re.test(simple));
  if (!found) return label;
  const local = found[langIndex(locale) + 1] as string;
  return local.toLowerCase() === simple.toLowerCase() ? label : local + " · " + label;
}

const tips: Record<string, readonly string[]> = {
  "Family name": [
    "这里填姓。以“王小明”为例，这一栏是“王”。",
    "For Alex Rivera, the family name is Rivera.",
    "例が山田太郎なら「山田」です。",
    "Para Ana Rivera, el apellido es Rivera.",
  ],
  "Given name": [
    "这里填名。以“王小明”为例，这一栏是“小明”。",
    "For Alex Rivera, the given name is Alex.",
    "例が山田太郎なら「太郎」です。",
    "Para Ana Rivera, el nombre es Ana.",
  ],
  "Middle name": [
    "证件上没有中间名时，请查看表格对空白项的说明。",
    "If you have no middle name, check the instructions for blank fields.",
    "ミドルネームがない場合は空欄の扱いを確認してください。",
    "Si no tienes segundo nombre, revisa cómo dejarlo en blanco.",
  ],
  "Mailing address": [
    "填能收到邮寄材料的地址。",
    "Use an address where you receive mail.",
    "郵便物を受け取れる住所です。",
    "Indica dónde recibes la correspondencia.",
  ],
  "Date of birth": [
    "先核对表格要求的年、月、日顺序。",
    "Check the order of the day, month and year on the form.",
    "年月日の記載順を確認しましょう。",
    "Comprueba el orden del día, mes y año.",
  ],
  "Emergency contact": [
    "通常填紧急时可以联系到的人，请先征得对方同意。",
    "Check that your contact agrees to be listed for emergencies.",
    "事前に相手の了承を得てください。",
    "Pide permiso a tu contacto antes de incluir sus datos.",
  ],
};

export function fieldTip(label: string, locale: HelpLocale) {
  const match = dictionary.find(([re]) => re.test(label.replace(/[_*]/g, " ").trim()));
  return match && tips[match[2]]?.[langIndex(locale)];
}

export function suggestFields(source: string): LocalField[] {
  const fields: LocalField[] = [];
  for (const raw of source.split(/\r?\n/, 2500)) {
    const line = raw.trim();
    if (!line || line.length > 200 || /https?:\/\//i.test(line)) continue;
    const match = /^([^:：\t]{1,50}?)(?:[:：\t]|[ _]{3,})\s*(.*)$/u.exec(line);
    const phrase = line
      .replace(/^(?:what (?:is|does)|how (?:do i|to) (?:fill in|fill out)|qué significa|请问|¿)\s*/i, "")
      .replace(/\s*(?:是什么意思|怎么填|填什么|什么意思|とは|の意味|mean)?[?？。!！]*$/i, "")
      .trim();
    const key = (match?.[1] ?? phrase).replace(/[*＊]/g, "").trim();
    if (!key || (!dictionary.some(([re]) => re.test(key)) && (!match || !/^[_….\s]*$/u.test(match[2] ?? ""))))
      continue;
    if (/签名|签字|署名|firma\b|signature|password|密码|パスワード|contraseña/i.test(key)) continue;
    const value = (match?.[2] ?? "").trim().replace(/^[_….]+$/u, "");
    fields.push({
      id: "row-" + fields.length,
      label: key,
      value,
      type: "text",
      required: /[*＊]/.test(match?.[1] ?? line),
    });
    if (fields.length === 60) break;
  }
  return fields;
}

export function problem(field: LocalField, value: string) {
  if (field.required && (!value.trim() || (field.type === "checkbox" && value !== "true"))) return "error";
  if (
    /e[ -]?mail|邮箱|メール|correo electrónico/i.test(field.label) &&
    value.trim() &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim())
  )
    return "format";
  return null;
}

export function saveFile(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
