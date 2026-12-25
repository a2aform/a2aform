// Fail-closed object store used when a hosted deployment (APP_ENV other than "local"/"test")
// has no durable FILES (R2) binding. Every operation fails instead of silently keeping bytes
// in isolate memory, so an upload can never be reported as stored when it was not.
import type { ObjectStore } from "./ports.ts";

export const FILE_STORAGE_UNAVAILABLE = "FILE_STORAGE_UNAVAILABLE";

export class FileStorageUnavailableError extends Error {
  readonly code = FILE_STORAGE_UNAVAILABLE;
  constructor() {
    super("Durable file storage is not configured for this deployment.");
    this.name = "FileStorageUnavailableError";
  }
}

export function isFileStorageUnavailable(err: unknown): boolean {
  return err instanceof FileStorageUnavailableError || (err instanceof Error && err.name === "FileStorageUnavailableError");
}

export class UnavailableObjectStore implements ObjectStore {
  readonly durable = false;
  private fail(): never {
    throw new FileStorageUnavailableError();
  }
  async put(_key?: string, _bytes?: Uint8Array, _options?: unknown): Promise<void> {
    this.fail();
  }
  async get(_key?: string): Promise<null> {
    this.fail();
  }
  async getRange(_key?: string, _range?: unknown): Promise<null> {
    this.fail();
  }
  async getStream(_key?: string, _range?: unknown): Promise<null> {
    this.fail();
  }
  async head(_key?: string): Promise<null> {
    this.fail();
  }
  async delete(_key?: string): Promise<void> {
    this.fail();
  }
  async list(_prefix?: string): Promise<{ key: string; uploadedAt: number; size: number }[]> {
    this.fail();
  }
}

/** True when the deployment may fall back to in-memory/local object storage (local dev and tests only). */
export function allowsEphemeralFileStorage(appEnv: string | undefined): boolean {
  return appEnv === "local" || appEnv === "test";
}

type Locale4 = "zh-CN" | "en" | "ja" | "es";

/** Four-language user messages: the file could not be stored; retry later or use another channel; saved data is kept. */
export const FILE_STORAGE_UNAVAILABLE_MESSAGES: Record<Locale4, string> = {
  "zh-CN": "文件未能保存：当前服务的文件存储不可用。请稍后重试，或改用其他方式提交文件。已保存的草稿和其他资料不受影响。",
  en: "The file could not be stored because file storage is currently unavailable. Try again later, or submit the file through another channel. Your saved draft and other information are kept.",
  ja: "ファイルを保存できませんでした。現在、ファイルストレージを利用できません。しばらくしてから再試行するか、別の方法でファイルを提出してください。保存済みの下書きやその他の情報はそのまま保持されます。",
  es: "No se pudo guardar el archivo porque el almacenamiento de archivos no está disponible en este momento. Inténtalo de nuevo más tarde o envía el archivo por otro canal. Se conservan el borrador y los demás datos guardados.",
};

export const FILE_STORAGE_UNAVAILABLE_READ_MESSAGES: Record<Locale4, string> = {
  "zh-CN": "文件暂时无法读取：当前服务的文件存储不可用。请稍后重试，或通过其他方式获取文件。",
  en: "The file cannot be read right now because file storage is currently unavailable. Try again later, or obtain the file through another channel.",
  ja: "ファイルを読み取れませんでした。現在、ファイルストレージを利用できません。しばらくしてから再試行するか、別の方法でファイルを取得してください。",
  es: "No se puede leer el archivo en este momento porque el almacenamiento de archivos no está disponible. Inténtalo de nuevo más tarde u obtén el archivo por otro canal.",
};

export function fileStorageMessage(locale: string | null | undefined, kind: "upload" | "read" = "upload"): string {
  const l = (locale ?? "").toLowerCase();
  const key: Locale4 = l.startsWith("zh") ? "zh-CN" : l.startsWith("ja") ? "ja" : l.startsWith("es") ? "es" : l.startsWith("en") ? "en" : "zh-CN";
  return (kind === "read" ? FILE_STORAGE_UNAVAILABLE_READ_MESSAGES : FILE_STORAGE_UNAVAILABLE_MESSAGES)[key];
}
