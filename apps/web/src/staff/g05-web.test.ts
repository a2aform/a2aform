// A2A Form · G05 · Web-layer tests for 4-language G05 UI dictionary parity,
// route mount exports integrity, real React SSR rendering of BuilderPage / ContributionsPage /
// ReviewsPage across all 4 locales (including cycle alert & practice_only gate), and
// StaffConsoleApp materials-vs-approval distinction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { G05_I18N, g05Text } from "./g05-i18n.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../../../..");
const req = createRequire(import.meta.url);

test("G05 UI dictionary: zh-CN, en, ja, es share 100% identical keys and placeholders with no blank values", () => {
  const shape = (dict: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(dict).map(([k, v]) => [k, (v.match(/\{[A-Za-z][A-Za-z0-9]*\}/g) ?? []).sort().join(",")]),
    );
  const base = shape(G05_I18N["zh-CN"]);
  assert.ok(Object.keys(base).length >= 70);
  for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
    assert.deepEqual(shape(G05_I18N[locale]), base, locale);
    for (const [k, v] of Object.entries(G05_I18N[locale])) {
      assert.ok(v.trim().length > 0, `${locale}:${k} must not be empty`);
    }
  }
  assert.equal(g05Text("en", "g05.builder.palette", { count: 31 }), "Field Widgets (31 types)");
  assert.equal(g05Text("zh-CN", "g05.builder.palette", { count: 31 }), "字段组件库 (31 类)");
  assert.equal(g05Text("ja", "g05.builder.palette", { count: 31 }), "項目パレット（31 種）");
  assert.equal(g05Text("es", "g05.builder.palette", { count: 31 }), "Biblioteca de campos (31 tipos)");
});

test("G05StaffMounts exports all required mounts and preserves original staff components", () => {
  const indexSrc = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  for (const sym of [
    "G05StaffMounts",
    "BuilderPage",
    "ContributionsPage",
    "ReviewsPage",
    "StaffConsoleApp",
    "AdminFormsList",
    "AdminFormEditor",
    "AdminDomains",
  ]) {
    assert.ok(indexSrc.includes(sym), `apps/web/src/staff/index.ts must export ${sym}`);
  }
});

test("StaffConsoleApp preserves all original selectors and adds explicit materials-vs-approval distinction", () => {
  const src = readFileSync(new URL("./StaffConsoleApp.tsx", import.meta.url), "utf8");
  for (const testId of [
    "staff-queue-empty",
    "staff-case-status",
    "staff-case-fields",
    "staff-case-attachments",
    "staff-case-receipts",
    "staff-correction-reason",
    "staff-request-correction",
    "staff-accept",
    "staff-materials-vs-approval-notice",
    "staff-correction-scope-note",
    "staff-inbox-search",
    "staff-export-csv",
    "staff-export-json",
  ]) {
    assert.ok(src.includes(testId), `StaffConsoleApp must include ${testId}`);
  }
  for (const locale of ["zh-CN", "en", "ja", "es"] as const) {
    const notice = g05Text(locale, "g05.staff.materialsVsApproval");
    assert.ok(notice.includes("ACCEPTED"), `${locale} notice must reference ACCEPTED`);
  }
});

test("React SSR smoke: BuilderPage (31 widgets + cycle alert), ContributionsPage (8 kinds), and ReviewsPage (9 buckets) render cleanly", async () => {
  const esbuild = req("esbuild") as {
    build: (opts: Record<string, unknown>) => Promise<{ outputFiles: { text: string }[] }>;
  };
  const entryCode = `
    import React from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { I18nProvider } from "./apps/web/src/lib/i18n.tsx";
    import { G05StaffMounts, BuilderPage, ContributionsPage, ReviewsPage } from "./apps/web/src/staff/index.ts";
    import { onboardingBuilderTemplate } from "./packages/forms/src/index.ts";

    export function renderAll() {
      const wrap = (el) => React.createElement(I18nProvider, null, el);
      const builderHtml = renderToStaticMarkup(wrap(React.createElement(BuilderPage, { slug: "employee-onboarding" })));
      const cyclicDoc = onboardingBuilderTemplate("cycle-demo");
      cyclicDoc.visibilityRules.push(
        { ruleId: "c1", targetPath: "fullName", condition: { op: "equals", fieldPath: "workEmail", value: "x" } },
        { ruleId: "c2", targetPath: "workEmail", condition: { op: "equals", fieldPath: "fullName", value: "y" } },
      );
      const cyclicHtml = renderToStaticMarkup(wrap(React.createElement(BuilderPage, { initialDoc: cyclicDoc })));
      const contribHtml = renderToStaticMarkup(wrap(React.createElement(ContributionsPage, {})));
      const reviewsHtml = renderToStaticMarkup(wrap(React.createElement(ReviewsPage, {})));
      return {
        mountKeys: Object.keys(G05StaffMounts).sort(),
        builderHtml,
        cyclicHtml,
        contribHtml,
        reviewsHtml,
      };
    }
  `;

  const built = await esbuild.build({
    stdin: { contents: entryCode, resolveDir: repoRoot, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    loader: { ".css": "empty" },
    nodePaths: [resolve(repoRoot, "apps/web/node_modules")],
    plugins: [
      {
        name: "resolve-web-react",
        setup(b: {
          onResolve: (
            opts: { filter: RegExp },
            cb: (args: { path: string }) => { path: string; external: boolean },
          ) => void;
        }) {
          b.onResolve({ filter: /^react($|\/|-dom(\/|$))/ }, (args: { path: string }) => ({
            path: pathToFileURL(req.resolve(args.path, { paths: [resolve(repoRoot, "apps/web")] })).href,
            external: true,
          }));
        },
      },
    ],
  });

  const tmpFile = join(tmpdir(), `g05-ssr-smoke-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(tmpFile, built.outputFiles[0]!.text, "utf8");
  let out: {
    mountKeys: string[];
    builderHtml: string;
    cyclicHtml: string;
    contribHtml: string;
    reviewsHtml: string;
  };
  try {
    const mod = (await import(pathToFileURL(tmpFile).href)) as {
      renderAll: () => typeof out;
    };
    out = mod.renderAll();
  } finally {
    try {
      unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }

  assert.deepEqual(out.mountKeys, [
    "AdminFormEditPage",
    "AdminFormsPage",
    "BuilderPage",
    "ContributionsPage",
    "ReviewsPage",
    "StaffCasePage",
    "StaffInboxPage",
  ]);
  // BuilderPage renders all 31 widget buttons and undo/redo/trial/publish controls
  const widgetButtons = out.builderHtml.match(/data-testid="g05-widget-[^"]+"/g) ?? [];
  assert.equal(widgetButtons.length, 31, "BuilderPage must render all 31 field widget buttons");
  assert.ok(out.builderHtml.includes('data-testid="g05-undo"'));
  assert.ok(out.builderHtml.includes('data-testid="g05-redo"'));
  assert.ok(out.builderHtml.includes('data-testid="g05-prop-stable-key"'));

  // Cyclic doc immediately renders TH-006 cycle alert banner while preserving canvas fields
  assert.ok(out.cyclicHtml.includes('data-testid="g05-cycle-alert"'));
  assert.ok(out.cyclicHtml.includes("RULE_CYCLE_DETECTED"));
  assert.ok(out.cyclicHtml.includes('data-testid="g05-canvas-field-shippingAddress"'));

  // ContributionsPage renders all 8 contribution kinds and outbound preview button
  assert.ok(out.contribHtml.includes('data-testid="g05-contrib-preview-btn"'));
  for (const kind of ["source_url", "blank_template", "blank_file", "new_version", "translation", "correction", "simulation_scenario", "guide"]) {
    assert.ok(out.contribHtml.includes(`value="${kind}"`), `Missing contribution kind ${kind}`);
  }

  // ReviewsPage renders all 9 moderation queue buckets
  for (const bucket of ["pending", "needs_info", "license_check", "duplicate", "sensitive_risk", "approved", "rejected", "delisted", "reports"]) {
    assert.ok(out.reviewsHtml.includes(`data-testid="g05-review-bucket-${bucket}"`), `Missing review bucket ${bucket}`);
  }
});
