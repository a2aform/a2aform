import type { Locale } from "../../../../packages/adapters/identity/src/index.ts";

const MESSAGES: Record<string, Record<Locale, string>> = {
  AUTHENTICATION_REQUIRED: {
    "zh-CN": "请先登录本机构账号后再继续。",
    en: "Please sign in with your organization account to continue.",
    ja: "続行するには組織アカウントでサインインしてください。",
    es: "Inicie sesión con su cuenta de la organización para continuar.",
  },
  WEB_SESSION_REQUIRED: {
    "zh-CN": "此操作仅允许在本人登录的网页浏览器中完成。",
    en: "This action can only be completed in your own signed-in web browser.",
    ja: "この操作はご本人がサインインしたウェブブラウザでのみ完了できます。",
    es: "Esta acción solo puede completarse en su propio navegador web con sesión iniciada.",
  },
  FORM_ACCESS_DENIED: {
    "zh-CN": "您无权访问此私有表单。",
    en: "You do not have permission to access this private form.",
    ja: "この非公開フォームにアクセスする権限がありません。",
    es: "No tiene permiso para acceder a este formulario privado.",
  },
  FORBIDDEN: {
    "zh-CN": "您无权执行此操作。",
    en: "You do not have permission to perform this action.",
    ja: "この操作を実行する権限がありません。",
    es: "No tiene permiso para realizar esta acción.",
  },
  INSUFFICIENT_SCOPE: {
    "zh-CN": "当前助手授权范围不足，请重新授权或在网页中办理。",
    en: "The assistant authorization lacks the required scope. Re-authorize or continue in the browser.",
    ja: "アシスタントの認可範囲が不足しています。再認可するかブラウザで続行してください。",
    es: "La autorización del asistente no tiene el alcance necesario. Vuelva a autorizar o continúe en el navegador.",
  },
  GRANT_FORM_MISMATCH: {
    "zh-CN": "当前助手授权未包含此表单。",
    en: "This assistant authorization does not cover the requested form.",
    ja: "このアシスタント認可は対象フォームを含んでいません。",
    es: "Esta autorización del asistente no cubre el formulario solicitado.",
  },
  GRANT_REVOKED: {
    "zh-CN": "助手授权已撤销或过期，请重新授权。",
    en: "Assistant authorization has been revoked or expired. Please re-authorize.",
    ja: "アシスタント認可は取り消されたか期限切れです。再度認可してください。",
    es: "La autorización del asistente fue revocada o expiró. Vuelva a autorizar.",
  },
  WEB_ONLY_FIELD_FORBIDDEN: {
    "zh-CN": "该字段仅允许本人在网页中填写或查看。",
    en: "This field can only be entered or viewed by you on the webpage.",
    ja: "この項目はご本人がウェブページ上でのみ入力・閲覧できます。",
    es: "Este campo solo puede ser ingresado o visto por usted en la página web.",
  },
  TENANT_ISOLATION_VIOLATION: {
    "zh-CN": "禁止跨机构访问数据。",
    en: "Cross-organization access is forbidden.",
    ja: "異なる組織間のデータアクセスは禁止されています。",
    es: "Se prohíbe el acceso entre organizaciones.",
  },
  HOST_NOT_VERIFIED: {
    "zh-CN": "当前访问域名未完成机构验证。",
    en: "This hostname is not verified for any active organization.",
    ja: "このホスト名は有効な組織として検証されていません。",
    es: "Este nombre de host no está verificado para ninguna organización activa.",
  },
  SERVICE_UNCONFIGURED: {
    "zh-CN": "所需安全验证服务尚未配置，当前操作已暂停。",
    en: "Required security service is not configured; this action is paused.",
    ja: "必要なセキュリティサービスが未構成のため、この操作は一時停止されています。",
    es: "El servicio de seguridad requerido no está configurado; esta acción está pausada.",
  },
  SELF_REVIEW_FORBIDDEN: {
    "zh-CN": "投稿人不能审核自己的投稿，必须由独立审核人处理。",
    en: "Contributors cannot review their own contribution; an independent reviewer is required.",
    ja: "投稿者自身は自分の投稿を審査できません。独立した審査者が必要です。",
    es: "Los colaboradores no pueden revisar su propia contribución; se requiere un revisor independiente.",
  },
  LICENSE_RESTRICTED: {
    "zh-CN": "当前条目仅有公开索引或练习许可，不支持下载空白原件，请前往原始官方网站。",
    en: "This entry is index-only or practice-only and cannot be downloaded; please visit the official source website.",
    ja: "この項目は索引または練習のみ許可されておりダウンロードできません。公式サイトをご確認ください。",
    es: "Este recurso es solo de índice o práctica y no se puede descargar; visite el sitio oficial de origen.",
  },
  RESOURCE_REVOKED: {
    "zh-CN": "该模板或资源已被撤回或下架，已停止新增下载与复制。",
    en: "This template or resource has been revoked or delisted and is no longer available for new downloads or clones.",
    ja: "このテンプレートまたはリソースは撤回・公開停止されたため、新規ダウンロードや複製はできません。",
    es: "Esta plantilla o recurso ha sido revocado o retirado y no está disponible para nuevas descargas o copias.",
  },
  RESOURCE_NOT_PUBLIC: {
    "zh-CN": "私有、团队或待审核的模板不会出现在公开目录中。",
    en: "Private, team, or pending-review templates are not visible in the public catalog.",
    ja: "非公開・チーム限定・審査待ちのテンプレートは公開カタログには表示されません。",
    es: "Las plantillas privadas, de equipo o pendientes de revisión no son visibles en el catálogo público.",
  },
  AUTHOR_NO_INTAKE_ACCESS: {
    "zh-CN": "模板作者和投稿人无权查看使用该模板产生的任何正式申请或收件材料。",
    en: "Template authors and contributors do not have permission to view applications or submissions created from their templates.",
    ja: "テンプレート作成者や投稿者は、そのテンプレートから作成された申請や提出物を閲覧できません。",
    es: "Los autores y colaboradores de plantillas no tienen permiso para ver solicitudes o envíos creados a partir de ellas.",
  },
  MODERATOR_NO_INTAKE_ACCESS: {
    "zh-CN": "平台内容审核人无权读取任何机构的实际办件草稿、答案或业务附件。",
    en: "Platform moderators cannot access organization drafts, formal application answers, or business attachments.",
    ja: "プラットフォーム審査者は、組織の実際の下書き・回答・業務添付ファイルを閲覧できません。",
    es: "Los moderadores de la plataforma no pueden acceder a borradores, respuestas ni adjuntos de solicitudes reales.",
  },
  SIMULATION_ONLY: {
    "zh-CN": "此资源仅限模拟演练或参考，不能用于正式受理或提交。",
    en: "This resource is for simulation practice or reference only and cannot accept formal submissions.",
    ja: "このリソースは模擬練習または参考専用であり、正式な提出はできません。",
    es: "Este recurso es solo para práctica de simulación o referencia y no admite envíos formales.",
  },
  OFFICIAL_INTAKE_NOT_AUTHORIZED: {
    "zh-CN": "当前资源未获得受理机构的正式收件授权。",
    en: "This resource is not authorized for official intake submission.",
    ja: "このリソースは受理機関による正式な受付権限を持っていません。",
    es: "Este recurso no está autorizado para la recepción oficial de solicitudes.",
  },
  AGENT_FORMAL_SUBMIT_FORBIDDEN: {
    "zh-CN": "AI 助手不能代替本人执行正式提交，请由本人在网页中确认提交。",
    en: "AI assistants cannot perform formal submission on your behalf; please confirm and submit in the web browser.",
    ja: "AIアシスタントは本人に代わって正式提出できません。ご本人がブラウザで確認・提出してください。",
    es: "Los asistentes de IA no pueden realizar envíos formales por usted; confirme y envíe en el navegador web.",
  },
  AGENT_CONFIRMATION_FORBIDDEN: {
    "zh-CN": "AI 助手不能代替本人确认或签署重要声明。",
    en: "AI assistants cannot confirm or sign declarations on your behalf.",
    ja: "AIアシスタントは本人に代わって確認や重要宣言への署名はできません。",
    es: "Los asistentes de IA no pueden confirmar ni firmar declaraciones en su nombre.",
  },
  AGENT_CONTRIBUTION_FORBIDDEN: {
    "zh-CN": "AI 助手不能自动公开或投稿用户及机构模板。",
    en: "AI assistants cannot automatically publish or contribute user or organization templates.",
    ja: "AIアシスタントはユーザーや組織のテンプレートを自動公開・投稿できません。",
    es: "Los asistentes de IA no pueden publicar ni contribuir plantillas automáticamente.",
  },
  SIMULATION_CONVERSION_FORBIDDEN: {
    "zh-CN": "禁止将模拟练习数据自动转为正式申请。",
    en: "Simulation practice data cannot be converted into a formal application.",
    ja: "模擬練習データを正式申請へ変換することは禁止されています。",
    es: "No se permite convertir datos de práctica de simulación en una solicitud formal.",
  },
  A2A_ID_INSUFFICIENT: {
    "zh-CN": "仅凭 A2A ID 不能读取用户资料或跳过显式授权。",
    en: "An A2A ID alone cannot access user data or bypass explicit authentication and delegation.",
    ja: "A2A ID のみでユーザー資料を読み取ったり認可を省略したりすることはできません。",
    es: "Un A2A ID por sí solo no puede leer datos del usuario ni omitir la autorización explícita.",
  },
  CONFIRMATION_INVALIDATED: {
    "zh-CN": "申请内容、附件或版本已变更，原本人确认已失效，请重新核对确认。",
    en: "Application content, attachments, or version changed; the previous confirmation is now invalid. Please review and confirm again.",
    ja: "申請内容・添付ファイル・バージョンが変更されたため、以前の確認は無効になりました。再度ご確認のうえ確定してください。",
    es: "El contenido, los adjuntos o la versión cambiaron; la confirmación anterior quedó invalidada. Revise y confirme nuevamente.",
  },
  CONFIRMATION_EXPIRED: {
    "zh-CN": "本人确认挑战已过期，请重新发起确认。",
    en: "The confirmation challenge has expired; please request a new confirmation.",
    ja: "本人確認チャレンジの有効期限が切れました。再度確認を開始してください。",
    es: "El desafío de confirmación ha expirado; solicite una nueva confirmación.",
  },
  SPOOFED_CONFIRMATION_REJECTED: {
    "zh-CN": "不接受调用方自报已确认状态，必须完成服务端本人确认挑战。",
    en: "Caller-asserted confirmation flags are rejected; a verified server-issued confirmation challenge is required.",
    ja: "呼び出し元の自己申告による確認済みフラグは拒否されます。サーバー発行の本人確認が必要です。",
    es: "Se rechazan los indicadores de confirmación enviados por el cliente; se requiere un desafío verificado por el servidor.",
  },
  LOCAL_DEV_IDENTITY_FORBIDDEN: {
    "zh-CN": "本地开发测试身份仅限本地回环开发环境使用，当前环境已强制禁止。",
    en: "Local development test identity is strictly prohibited outside local loopback development environments.",
    ja: "ローカル開発用テストIDはローカルループバック開発環境以外では厳格に禁止されています。",
    es: "La identidad de prueba local está estrictamente prohibida fuera del entorno de desarrollo loopback local.",
  },
  UNSAFE_OUTBOUND_CONTENT: {
    "zh-CN": "出站投稿内容包含禁止上传的本地凭据、会话或隐私信息，已拦截。",
    en: "Outbound contribution contains forbidden local credentials, session data, or private fields and was blocked.",
    ja: "送信対象の投稿にローカル認証情報・セッション・個人情報が含まれているためブロックされました。",
    es: "La contribución saliente contiene credenciales locales, datos de sesión o campos privados prohibidos y fue bloqueada.",
  },
  REVISION_CONFLICT: {
    "zh-CN": "当前操作基于过期修订版本，请刷新后重试。",
    en: "This action targets an outdated revision; please refresh and retry.",
    ja: "この操作は古いリビジョンに基づいています。最新状態を読み込んで再試行してください。",
    es: "Esta operación apunta a una revisión obsoleta; actualice e inténtelo de nuevo.",
  },
  SPOOFED_IDENTITY_CLAIM: {
    "zh-CN": "禁止在请求中伪造用户、租户、角色或权限声明。",
    en: "Caller-asserted user, tenant, role, or permission claims in the request are forbidden.",
    ja: "リクエスト内でユーザー・テナント・ロール・権限を自己申告することは禁止されています。",
    es: "Se prohíben las declaraciones de usuario, inquilino, rol o permisos falsificadas en la solicitud.",
  },
};

export function localizeIdentityError(
  code: string,
  locale: Locale,
  fallbackMessage: string,
): string {
  const entry = MESSAGES[code];
  if (!entry) return fallbackMessage;
  return entry[locale] ?? entry["zh-CN"] ?? fallbackMessage;
}
