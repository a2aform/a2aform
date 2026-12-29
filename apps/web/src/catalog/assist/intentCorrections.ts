import type { HelpItem, HelpLocale, HelpResult } from "./interpret";

const L = (zh: string, en: string, ja: string, es: string) => ({ "zh-CN": zh, en, ja, es });

// Match each reason against its own clause. A problem in the date must not
// turn every field mentioned elsewhere in the letter into a correction.
const returned = /退回|退件|退修|补件|驳回|打回|未通过|不通过|未获批准|被拒|差し戻|再提出|返却|不備|\b(?:rejected|returned|resubmit|rejection|corrections? requested|sent back|needs? changes|rechazad[oa]|devuelt[oa]|devolvieron|subsanar|devolución)\b/i;
const action = /缺少|缺失|欠缺|漏填|漏签|漏传|缺了|未签|未填|请上传|需上传|补正面|补交|补传|补充|补齐|补上|重传|重新上传|重新提交|不符|不一致|不匹配|有误|不正确|错误|不清|模糊|过期|无效|无法识别|不支持|太大|过大|超限|超过|不足|不鮮明|未記入|未署名|ありません|ないため|異な|一致しな|不明瞭|大きすぎ|有効期限切れ|追加提出|再提出|添付して|\b(?:missing|absent|unsigned|not signed|incorrect|does not match|do not match|doesn['’]t match|mismatch(?:ed)?|blurry?|blurred|unclear|illegible|unreadable|invalid|expired|too large|unsupported|inconsistent|re-?upload|resubmit|please (?:provide|attach|upload|add)|falta[n]?|sin firmar|incorrect[oa]s?|no coincide[n]?|borros[oa]|ilegible|caducad[oa]|demasiado grande|no admitido|adjunt[ea])\b/i;

const corrections = [
  {
    match: /模糊|不清|无法识别|看不清|不鮮明|不明瞭|blur|unclear|illegible|unreadable|borros|ilegible/i,
    label: L("清晰度", "Readability", "画像の鮮明さ", "Legibilidad"),
    detail: L("避开反光，拍全四角。放大检查文字清晰后，只替换这张图。", "Retake the image without glare. Zoom in to check the text and all four corners.", "反射を避けて四隅まで撮り直し、拡大して文字を確認します。", "Repite la foto sin reflejos, incluye las cuatro esquinas y amplía el texto para comprobarlo."),
  },
  {
    match: /正面|人像面|人像页|表面|顔写真の面|\bfront\b|anverso/i,
    label: L("证件正面", "Front of the document", "書類の表面", "Anverso del documento"),
    detail: L("看清通知要求的那一面。若要求正面，请拍全四角再替换。", "Check which side is requested. If it is the front, retake it with all four corners visible.", "表面が指定されていれば、四隅が写るように撮り直してください。", "Si piden el anverso, vuelve a fotografiarlo con las cuatro esquinas visibles."),
  },
  {
    match: /背面|反面|裏面|\bback (?:of|side)|reverso/i,
    label: L("证件背面", "Back of the document", "書類の裏面", "Reverso del documento"),
    detail: L("对照通知确认需要哪一面，再替换对应图片。", "Check the side requested before replacing the image.", "指定された面を確認してから、該当の写真だけを差し替えます。", "Comprueba qué cara te piden antes de sustituir la imagen."),
  },
  {
    match: /签字|签名|签章|签署|漏签|未签|署名|サイン|signature|unsigned|not signed|firma/i,
    label: L("签署信息", "Signature", "署名", "Firma"),
    detail: L("核对谁需要签字，再查看提交的文件是否包含签字的那一页。", "Check who needs to sign and whether the copy includes the signed page.", "署名者を確認し、署名のあるページが含まれているか確認しましょう。", "Comprueba quién debe firmar y si incluiste la página firmada."),
  },
  {
    match: /地址|住址|住所|address|dirección|domicilio/i,
    label: L("地址", "Address", "住所", "Dirección"),
    detail: L("逐行对照原表和住址证明，留意门牌号、房号和邮编。", "Compare the form and proof of address, including the unit and postal code.", "住所の証明書と申請書の番地、部屋番号、郵便番号を見比べましょう。", "Compara el número, el piso y el código postal con el comprobante de domicilio."),
  },
  {
    match: /姓名|名字|氏名|ふりがな|\bname\b|nombre|apellido/i,
    label: L("姓名", "Name", "氏名", "Nombre"),
    detail: L("对照指定证件检查拼写、顺序和空格。", "Check spelling, order and spaces against the requested ID.", "指定された証明書と表記、順序、空白を照合してください。", "Compara la ortografía, el orden y los espacios con el documento solicitado."),
  },
  {
    match: /日期|出发日|开始日|结束日|日付|年月日|\bdates?\b|fecha/i,
    label: L("日期", "Date", "日付", "Fecha"),
    detail: L("对照原始材料确认年月日和日期格式。两处日期冲突时，请先核实再改。", "Check the original date and its format. Resolve any conflict before editing.", "原本の日付と指定の形式を照合し、正しい日付を確認してから直しましょう。", "Revisa el documento original y el formato de fecha antes de cambiarla."),
  },
  {
    match: /文件大小|格式|过大|超限|太大|ファイルサイズ|形式|大きすぎ|file size|format|too large|unsupported|tamaño|demasiado grande/i,
    label: L("文件要求", "File requirements", "ファイル要件", "Requisitos del archivo"),
    detail: L("查看允许的格式和大小，另存一份符合要求的副本。", "Check the accepted types and size limit before exporting a new copy.", "形式と容量の上限を確認して、条件に合うコピーを作ります。", "Comprueba el formato y el tamaño máximo y exporta una copia compatible."),
  },
  {
    match: /编号|号码|证件号|番号|reference number|document number|número/i,
    label: L("编号", "Reference number", "番号", "Número de referencia"),
    detail: L("对照通知指明的原件，核对编号每一位和开头的零。", "Compare the number, including leading zeros, with the document named in the notice.", "原本と一桁ずつ照合し、先頭のゼロにも注意してください。", "Compara cada dígito con el original, incluidos los ceros iniciales."),
  },
  {
    match: /过期|有效期|有効期限切れ|expired|caducad/i,
    label: L("有效期", "Validity", "有効期限", "Vigencia"),
    detail: L("核对材料的签发日和截止日，以及通知要求的有效期。", "Compare the issue and expiry dates with the requested validity period.", "発行日と有効期限を通知の条件と照合します。", "Compara las fechas de emisión y vencimiento con el plazo solicitado."),
  },
];

const general = {
  label: L("核对通知原文", "Review the notice", "通知文を確認", "Revisa el aviso"),
  detail: L("按原文确认要改的内容。要求不明确时，先向收件方核实。", "Check the requested change. If it is unclear, ask the recipient first.", "変更する箇所が不明な場合は提出先に確認しましょう。", "Confirma el cambio solicitado. Si tienes dudas, pregunta a quien recibe el formulario."),
};

export function readNotice(text: string, lang: HelpLocale): HelpResult | undefined {
  const items: HelpItem[] = [];
  const seen = new Set<string>();
  const explicitReturn = returned.test(text);
  for (const part of text.split(/[\n\r;；。!?！？,，、]|\.(?=\s|$)|\s+(?:and|y)\s+|并且|以及/iu)) {
    const clause = part.trim();
    if (!action.test(clause) || /没有缺少|无需补|无需再|并未缺|不缺少|問題なし|不足なし|no (?:longer )?missing|no falta/i.test(clause)) continue;
    const rule = corrections.find(r => r.match.test(clause));
    if (!rule && !explicitReturn && !/补交|补传|补齐|漏传|再提出|re-?upload|resubmit/i.test(clause)) continue;
    const { label, detail } = rule ?? general;
    const evidence = clause.slice(0, 130);
    const key = rule ? label.en : evidence;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ label: label[lang], detail: detail[lang], evidence });
  }
  if (!items.length && !explicitReturn) return;
  return {
    kind: "return", query: "", items,
    title: items.length
      ? L("先核对这些地方", "Start with these corrections", "ここから確認しましょう", "Empieza por estos puntos")[lang]
      : L("退件通知里怎么说？", "What did the notice say?", "差し戻しの理由は何ですか？", "¿Qué indica el aviso?")[lang],
    hint: items.length
      ? L("我从通知里找到了这些线索。请对照原文，保留已经填对的内容。", "These suggestions come from the notice. Check the wording and keep the parts that are already correct.", "通知から読み取れた点です。原文を確認し、正しい部分はそのままにしましょう。", "Estas pistas proceden del aviso. Revisa el texto y conserva los datos correctos.")[lang]
      : L("请粘贴说明原因的那几行，先去掉姓名、证件号和联系方式。", "Paste just the lines giving the reason, without names, ID numbers or contact details.", "氏名、証明書番号、連絡先を除いて、理由の箇所だけ貼り付けてください。", "Pega solo el motivo, sin nombres, identificaciones ni datos de contacto.")[lang],
  };
}
