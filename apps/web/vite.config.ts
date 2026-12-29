import { createRequire } from "node:module";
import { readFileSync, createReadStream } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Serve all recognition assets here. No file data goes to any OCR service.
function localOcr(): Plugin {
  const req = createRequire(import.meta.url);
  const deps = createRequire(req.resolve("tesseract.js"));
  const files = new Map([
    ["worker.min.js", req.resolve("tesseract.js/dist/worker.min.js")],
    ["core.wasm.js", deps.resolve("tesseract.js-core/tesseract-core-lstm.wasm.js")],
    ...["eng", "chi_sim", "spa", "jpn"].map((lang): [string, string] => [
      lang + ".traineddata.gz",
      req.resolve("@tesseract.js-data/" + lang + "/4.0.0_best_int/" + lang + ".traineddata.gz"),
    ]),
  ]);
  return {
    name: "a2a-local-ocr",
    configureServer(server) {
      server.middlewares.use("/assets/ocr", (request, response, next) => {
        const file = files.get(request.url?.slice(1) ?? "");
        if (!file) return next();
        response.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : "application/gzip");
        createReadStream(file).pipe(response);
      });
    },
    generateBundle() {
      for (const [name, file] of files) {
        this.emitFile({ type: "asset", fileName: "assets/ocr/" + name, source: readFileSync(file) });
      }
    },
  };
}
export default defineConfig({
  plugins: [react(), localOcr()],
  base: "/",
  build: { outDir: "../../dist/public", emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      ["/api", "/auth", "/oauth", "/mcp", "/a2a", "/healthz", "/readyz", "/.well-known"].map((prefix) => [
        prefix,
        "http://127.0.0.1:8787",
      ]),
    ),
  },
});
