import type { SupportedLocale } from "../../i18n";

export async function readImage(image: Blob, locale: SupportedLocale, signal: AbortSignal) {
  const input = await createImageBitmap(image);
  const factor = Math.min(2, 2200 / Math.max(input.width, input.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(input.width * factor));
  canvas.height = Math.max(1, Math.round(input.height * factor));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("ocrBad");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(input, 0, 0, canvas.width, canvas.height);
  input.close();
  const { createWorker, OEM } = await import("tesseract.js");
  signal.throwIfAborted();
  const lang = { "zh-CN": "chi_sim+eng", ja: "jpn+eng", en: "eng", es: "spa+eng" }[locale];
  const worker = await createWorker(lang, OEM.LSTM_ONLY, {
    workerPath: "/assets/ocr/worker.min.js",
    corePath: "/assets/ocr/core.wasm.js",
    langPath: "/assets/ocr",
    workerBlobURL: false,
    cacheMethod: "none",
    errorHandler: () => {},
  });
  const stop = () => {
    void worker.terminate();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const { data } = await worker.recognize(canvas);
    const text = data.text.replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/g, "$1").trim();
    if (text.length < 3) throw Error("ocrBad");
    return text;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
