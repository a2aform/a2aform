import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AppError,
  type CatalogResourceItem,
  type FormDefinitionSpec,
  type PackageKind,
} from "@a2aform/contracts";
import { createWorkerHandler } from "../router.ts";
import {
  bytesToBase64,
  createTrustRootStore,
  generateSigningKeyPair,
  issueKeyRotationCertificate,
  publicRecordFromKeyPair,
  verifyDistributionManifestSignature,
} from "./crypto.ts";
import {
  buildDistributionPackage,
  encodeOfflineBundle,
  REQUIRED_PACKAGE_DIRECTORIES,
  type PublishedTemplateEntry,
} from "./package-format.ts";
import { SelfHostedCatalogStore } from "./local-store.ts";
import { INSTALL_STEP_NAMES, installDistributionPackage } from "./installer.ts";
import { DistributionCatalogService } from "./service.ts";
import { createDistributionRouter } from "./router.ts";

function sampleDefinition(slug: string, extraField = false): FormDefinitionSpec {
  return {
    schemaVersion: "1.0.0",
    slug,
    title: { "zh-CN": "示例模板", en: "Sample Template", ja: "サンプル", es: "Plantilla" },
    jurisdiction: "GLOBAL",
    category: "hr",
    applicableYear: 2026,
    sourceLocale: "zh-CN",
    supportedLocales: ["zh-CN", "en", "ja", "es"],
    defaultLocale: "zh-CN",
    sections: [{ sectionId: "main", title: "Main", fieldKeys: extraField ? ["fullName", "department"] : ["fullName"] }],
    fields: [
      { key: "fullName", type: "personName", label: "Full Name", required: true },
      ...(extraField ? [{ key: "department", type: "text" as const, label: "Department", required: false }] : []),
    ],
    visibilityRules: [],
    requirementRules: [],
    validationRules: [],
    attachmentRequirements: [],
  };
}

function sampleEntry(
  id: string,
  version: string,
  opts: { country?: string; category?: string; lang?: string; indexOnly?: boolean; extraField?: boolean } = {},
): PublishedTemplateEntry {
  const indexOnly = opts.indexOnly === true;
  const item: CatalogResourceItem = {
    id,
    title: indexOnly ? `Official Index ${id}` : `Licensed Blank ${id}`,
    localizedTitles: {
      "zh-CN": `模板 ${id}`,
      en: `Template ${id}`,
      ja: `テンプレート ${id}`,
      es: `Plantilla ${id}`,
    },
    code: id.toUpperCase(),
    country: opts.country ?? "GLOBAL",
    category: opts.category ?? "hr",
    kind: indexOnly ? "form_page" : "template",
    lang: opts.lang ?? "zh-CN",
    applicableYear: 2026,
    publisher: indexOnly ? "Official Agency" : "A2A Form Community",
    sourceUrl: `https://official.example.org/forms/${id}`,
    sourceOrigin: "official.example.org",
    version,
    reviewStatus: "verified",
    officialAffiliation: false,
    license: indexOnly
      ? {
          reusePolicy: "index_only",
          indexAllowed: true,
          redistributeOriginalAllowed: false,
          templateReuseAllowed: false,
          derivativeAllowed: false,
          translationAllowed: false,
          officialIntakeAuthorized: false,
        }
      : {
          spdxId: "Apache-2.0",
          attribution: "A2A Form Community Authors",
          reusePolicy: "blank_redistributable",
          indexAllowed: true,
          redistributeOriginalAllowed: true,
          templateReuseAllowed: true,
          derivativeAllowed: true,
          translationAllowed: true,
          officialIntakeAuthorized: false,
        },
    allowedActions: indexOnly ? ["view_source"] : ["view_source", "download_blank", "clone_local", "simulate"],
    updatedAt: "2026-12-25T00:00:00.000Z",
  };
  return {
    item,
    ...(indexOnly ? {} : { definition: sampleDefinition(id, opts.extraField) }),
    ...(indexOnly
      ? {}
      : {
          assets: [
            {
              name: "blank-guide.txt",
              mediaType: "text/plain",
              bytes: new TextEncoder().encode("Licensed blank guide"),
            },
          ],
        }),
  };
}

test("Web Crypto Ed25519 and ECDSA P-256 signing, multi-hop key rotation chain, and untrusted/revoked key rejection (EX-06)", async () => {
  for (const alg of ["ed25519", "ecdsa-p256"] as const) {
    const root = await generateSigningKeyPair(`root-${alg}`, alg);
    const rotated1 = await generateSigningKeyPair(`rot1-${alg}`, alg);
    const rotated2 = await generateSigningKeyPair(`rot2-${alg}`, alg);
    const rogue = await generateSigningKeyPair(`rogue-${alg}`, alg);

    const trustRoot = createTrustRootStore([publicRecordFromKeyPair(root)]);
    const cert1 = await issueKeyRotationCertificate(root, rotated1);
    const cert2 = await issueKeyRotationCertificate(rotated1, rotated2);

    const pkg = await buildDistributionPackage({
      packageId: `pkg_${alg}`,
      packageKind: "single_template",
      packageVersion: "1.0.0",
      catalogVersion: "1",
      publisher: "a2aform-test",
      source: "https://catalog.example.org",
      generatedAt: "2026-12-25T00:00:00.000Z",
      expiresAt: "2027-12-25T00:00:00.000Z",
      entries: [sampleEntry("onboarding", "1.0.0")],
      revokedItems: [],
      signingKey: rotated2,
    });

    // Valid 2-hop chain verifies cleanly
    const ok = await verifyDistributionManifestSignature(pkg.manifest, trustRoot, [cert1, cert2]);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.chainLength, 2);

    // Without rotation chain, rotated2 is rejected
    const missingChain = await verifyDistributionManifestSignature(pkg.manifest, trustRoot, []);
    assert.equal(missingChain.ok, false);

    // Self-signed rogue key rejected
    const rogueSelfCert = await issueKeyRotationCertificate(rogue, rogue);
    const roguePkg = await buildDistributionPackage({
      packageId: `pkg_rogue_${alg}`,
      packageKind: "single_template",
      packageVersion: "1.0.0",
      catalogVersion: "1",
      publisher: "rogue",
      source: "https://catalog.example.org",
      generatedAt: "2026-12-25T00:00:00.000Z",
      expiresAt: "2027-12-25T00:00:00.000Z",
      entries: [sampleEntry("onboarding", "1.0.0")],
      revokedItems: [],
      signingKey: rogue,
    });
    const rogueCheck = await verifyDistributionManifestSignature(roguePkg.manifest, trustRoot, [rogueSelfCert]);
    assert.equal(rogueCheck.ok, false);

    // Tampered rotation cert rejected
    const tamperedCert = { ...cert2, rotatedAt: "2026-12-26T00:00:00.000Z" };
    const tamperedCheck = await verifyDistributionManifestSignature(pkg.manifest, trustRoot, [cert1, tamperedCert]);
    assert.equal(tamperedCheck.ok, false);

    // Revoking intermediate key breaks chain
    trustRoot.revokedKeyIds.add(rotated1.keyId);
    const revokedCheck = await verifyDistributionManifestSignature(pkg.manifest, trustRoot, [cert1, cert2]);
    assert.equal(revokedCheck.ok, false);
  }
});

test("all 8 package kinds, 8 required directories, license gate, and immutable version protection (EX-03 / EX-06)", async () => {
  const key = await generateSigningKeyPair("key-all-8", "ed25519");
  const svc = new DistributionCatalogService({ signingKey: key });
  svc.publishEntry(sampleEntry("onboarding", "1.0.0", { country: "GLOBAL", category: "hr", lang: "zh-CN" }));
  svc.publishEntry(sampleEntry("us-tax-practice", "1.0.0", { country: "US", category: "tax", lang: "en" }));
  svc.publishEntry(sampleEntry("us-irs-official", "2026", { country: "US", category: "tax", lang: "en", indexOnly: true }));

  // Immutable version check: publishing different definition under onboarding@1.0.0 fails 409 VERSION_CONFLICT
  assert.throws(
    () => svc.publishEntry(sampleEntry("onboarding", "1.0.0", { extraField: true })),
    (err: unknown) => err instanceof AppError && err.code === "VERSION_CONFLICT",
  );

  // License gate: index_only resource cannot be packaged as single_template or downloaded
  await assert.rejects(
    () => svc.getOrBuildPackage({ kind: "single_template", id: "us-irs-official" }),
    (err: unknown) => err instanceof AppError && err.code === "LICENSE_RESTRICTED" && err.status === 403,
  );
  await assert.rejects(
    () => svc.downloadSingleTemplate("us-irs-official", "2026"),
    (err: unknown) => err instanceof AppError && err.code === "LICENSE_RESTRICTED" && err.status === 403,
  );

  // Build all 8 PackageKinds and verify structure
  const queries: { kind: PackageKind; args: Record<string, string> }[] = [
    { kind: "public_index", args: {} },
    { kind: "single_template", args: { id: "onboarding", version: "1.0.0" } },
    { kind: "jurisdiction_pack", args: { country: "US" } },
    { kind: "category_pack", args: { category: "hr" } },
    { kind: "locale_pack", args: { lang: "en" } },
    { kind: "full_catalog", args: {} },
    { kind: "delta_pack", args: { cursor: "cur_v1" } },
    { kind: "revocation_list", args: {} },
  ];

  for (const q of queries) {
    const built = await svc.getOrBuildPackage({ kind: q.kind, ...q.args });
    assert.equal(built.manifest.formatVersion, "a2aform.package.v1");
    assert.equal(built.manifest.packageKind, q.kind);
    const obj = await svc.objects.get(built.record.objectKey);
    assert.ok(obj);
    const archive = JSON.parse(new TextDecoder().decode(obj.bytes)) as {
      directories: string[];
      entries: Record<string, unknown>;
    };
    for (const dir of REQUIRED_PACKAGE_DIRECTORIES) {
      assert.ok(archive.directories.includes(dir), `Missing dir ${dir} in ${q.kind}`);
    }
    assert.ok("checksums/sha256sums.json" in archive.entries);
    assert.ok("revocations/tombstones.json" in archive.entries);
    assert.ok("schemas/form-definition-v1.json" in archive.entries);
    // Index-only item NEVER appears in templates/ of full_catalog or jurisdiction_pack!
    if (q.kind !== "public_index") {
      assert.equal(
        Object.keys(archive.entries).some((k) => k.includes("us-irs-official")),
        false,
        `Index-only item must never be packed in ${q.kind}`,
      );
    }
  }
});

test("14-step offline installer enforces path safety, no-script, expiry, limits, dry-run preview, and atomic rollback on failure (EX-04 / EX-06)", async () => {
  const key = await generateSigningKeyPair("key-inst", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const store = new SelfHostedCatalogStore({ instanceName: "offline-a", tenantId: "t_a", deploymentMode: "offline" });
  const nowMs = Date.parse("2026-12-25T12:00:00.000Z");

  const validPkg = await buildDistributionPackage({
    packageId: "pkg_v1",
    packageKind: "full_catalog",
    packageVersion: "1.0.0",
    catalogVersion: "1",
    publisher: "a2aform-catalog",
    source: "https://catalog.example.org",
    generatedAt: "2026-12-25T00:00:00.000Z",
    expiresAt: "2026-12-30T00:00:00.000Z",
    entries: [sampleEntry("onboarding", "1.0.0")],
    revokedItems: [],
    signingKey: key,
  });

  // 1. Dry-run executes steps 1..11 without mutating store
  const dry = await installDistributionPackage(
    { manifest: validPkg.manifest, payloadBytes: validPkg.payloadBytes },
    { store, trustRoot, dryRun: true, nowMs },
  );
  assert.equal(dry.status, "PREVIEW_ONLY");
  assert.equal(dry.steps.length, 11);
  assert.equal(store.getActiveSnapshot().generation, 0);

  // 2. Full install executes all 14 ordered steps
  const installed = await installDistributionPackage(
    { manifest: validPkg.manifest, payloadBytes: validPkg.payloadBytes },
    { store, trustRoot, nowMs },
  );
  assert.equal(installed.status, "INSTALLED");
  assert.deepEqual(
    installed.steps.map((s) => s.name),
    [...INSTALL_STEP_NAMES],
  );
  assert.equal(store.getActiveSnapshot().generation, 1);
  assert.equal(store.activeStagingCount, 0);

  // 3. Adversarial package with path traversal "../escape.json" signed by valid key is STILL rejected at step 7!
  const evilArchive = structuredClone(validPkg.archive);
  evilArchive.entries["../escape.json"] = {
    path: "../escape.json",
    mediaType: "application/json",
    encoding: "utf8",
    content: "{}",
    sizeBytes: 2,
    sha256: "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
  };
  const evilBytes = new TextEncoder().encode(JSON.stringify(evilArchive));
  const { signDistributionManifest, sha256Prefixed } = await import("./crypto.ts");
  const evilManifest = await signDistributionManifest(
    {
      ...validPkg.manifest,
      packageId: "pkg_traversal",
      catalogVersion: "2",
      contentLength: evilBytes.byteLength,
      contentDigest: await sha256Prefixed(evilBytes),
    },
    key,
  );
  await assert.rejects(
    () => installDistributionPackage({ manifest: evilManifest, payloadBytes: evilBytes }, { store, trustRoot, nowMs }),
    (err: unknown) => err instanceof AppError && err.message.includes("VERIFY_STRUCTURE_AND_PATH_SAFETY"),
  );
  assert.equal(store.getActiveSnapshot().generation, 1);
  assert.equal(store.getActiveSnapshot().localCatalogVersion, "1");

  // 4. Executable .js script inside signed archive rejected at step 7!
  const scriptArchive = structuredClone(validPkg.archive);
  const scriptText = "console.log('pwn')";
  scriptArchive.entries["assets/onboarding/1.0.0/run.js"] = {
    path: "assets/onboarding/1.0.0/run.js",
    mediaType: "text/plain",
    encoding: "utf8",
    content: scriptText,
    sizeBytes: scriptText.length,
    sha256: await sha256Prefixed(new TextEncoder().encode(scriptText)),
  };
  const scriptBytes = new TextEncoder().encode(JSON.stringify(scriptArchive));
  const scriptManifest = await signDistributionManifest(
    {
      ...validPkg.manifest,
      packageId: "pkg_script",
      catalogVersion: "2",
      contentLength: scriptBytes.byteLength,
      contentDigest: await sha256Prefixed(scriptBytes),
    },
    key,
  );
  await assert.rejects(
    () => installDistributionPackage({ manifest: scriptManifest, payloadBytes: scriptBytes }, { store, trustRoot, nowMs }),
    (err: unknown) => err instanceof AppError && err.message.includes("VERIFY_STRUCTURE_AND_PATH_SAFETY"),
  );

  // 5. Expired package rejected at step 10
  await assert.rejects(
    () =>
      installDistributionPackage(
        { manifest: validPkg.manifest, payloadBytes: validPkg.payloadBytes },
        { store, trustRoot, nowMs: Date.parse("2027-01-05T00:00:00.000Z") },
      ),
    (err: unknown) => err instanceof AppError && err.message.includes("VERIFY_REVOCATION_AND_EXPIRY"),
  );

  // 6. Oversized package rejected at step 5
  await assert.rejects(
    () =>
      installDistributionPackage(
        { manifest: validPkg.manifest, payloadBytes: validPkg.payloadBytes },
        { store, trustRoot, maxPackageBytes: 128, nowMs },
      ),
    (err: unknown) => err instanceof AppError && err.code === "PAYLOAD_TOO_LARGE",
  );

  // 7. Fault during WRITE_STAGING or ATOMIC_SWAP rolls back cleanly; generation stays 1
  const v2Pkg = await buildDistributionPackage({
    packageId: "pkg_v2",
    packageKind: "full_catalog",
    packageVersion: "2.0.0",
    catalogVersion: "2",
    publisher: "a2aform-catalog",
    source: "https://catalog.example.org",
    generatedAt: "2026-12-25T01:00:00.000Z",
    expiresAt: "2026-12-30T00:00:00.000Z",
    entries: [sampleEntry("onboarding", "2.0.0", { extraField: true })],
    revokedItems: [],
    signingKey: key,
  });
  await assert.rejects(() =>
    installDistributionPackage(
      { manifest: v2Pkg.manifest, payloadBytes: v2Pkg.payloadBytes },
      { store, trustRoot, nowMs, injectFaultAtStep: "WRITE_STAGING" },
    ),
  );
  assert.equal(store.activeStagingCount, 0);
  assert.equal(store.getActiveSnapshot().localCatalogVersion, "1");

  await assert.rejects(() =>
    installDistributionPackage(
      { manifest: v2Pkg.manifest, payloadBytes: v2Pkg.payloadBytes },
      { store, trustRoot, nowMs, injectFaultAtStep: "ATOMIC_SWAP" },
    ),
  );
  assert.equal(store.activeStagingCount, 0);
  assert.equal(store.getActiveSnapshot().localCatalogVersion, "1");
  assert.equal(store.getInstalledTemplate("onboarding")?.version, "1.0.0");
});

test("Worker router integration: createDistributionRouter handles manifest, Range/304 downloads, offline import, and falls through non-distribution catalog routes", async () => {
  const key = await generateSigningKeyPair("key-router", "ed25519");
  const trustRoot = createTrustRootStore([publicRecordFromKeyPair(key)]);
  const svc = new DistributionCatalogService({ signingKey: key });
  svc.publishEntry(sampleEntry("onboarding", "1.0.0"));
  svc.publishEntry(sampleEntry("us-irs-official", "2026", { indexOnly: true }));

  const localStore = new SelfHostedCatalogStore({ instanceName: "self-local", tenantId: "t_local" });
  let catalogFallbackCalled = false;

  const handler = createWorkerHandler({
    distributionRoutes: createDistributionRouter({
      service: svc,
      localStore,
      trustRoot,
      sourceCheckerOptions: {
        fetchImpl: (async () => new Response("<html>Official</html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch,
      },
    }),
    catalogRoutes: {
      async handle() {
        catalogFallbackCalled = true;
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      },
    },
  });

  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const req = (path: string, init?: RequestInit) =>
    handler.fetch!(new Request(`https://catalog.example.org${path}`, init) as never, {}, ctx);

  // 1. Non-distribution /api/v1/catalog falls through to G03 catalogRoutes
  const searchRes = await req("/api/v1/catalog");
  assert.equal(searchRes.status, 200);
  assert.equal(catalogFallbackCalled, true);

  // 2. Manifest + ETag / 304
  const m1 = await req("/api/v1/catalog/manifest?kind=full_catalog");
  assert.equal(m1.status, 200);
  const etag = m1.headers.get("etag")!;
  assert.ok(etag);
  const manifest = (await m1.json()) as { packageId: string; contentLength: number };

  const m304 = await req("/api/v1/catalog/manifest?kind=full_catalog", { headers: { "if-none-match": etag } });
  assert.equal(m304.status, 304);

  // 3. HTTP Range 206 + 416 + HEAD
  const part = await req(`/api/v1/distribution/packages/${manifest.packageId}/download`, {
    headers: { range: "bytes=0-99" },
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 0-99/${manifest.contentLength}`);
  assert.equal((await part.arrayBuffer()).byteLength, 100);

  const badRange = await req(`/api/v1/distribution/packages/${manifest.packageId}/download`, {
    headers: { range: `bytes=${manifest.contentLength + 100}-${manifest.contentLength + 200}` },
  });
  assert.equal(badRange.status, 416);

  // 4. Offline import via HTTP endpoint
  const fullRes = await req(`/api/v1/distribution/packages/${manifest.packageId}/download`);
  const fullBytes = new Uint8Array(await fullRes.arrayBuffer());
  const offlineBundle = encodeOfflineBundle({ manifest: manifest as never, payloadBytes: fullBytes });
  const importRes = await req("/api/v1/distribution/offline/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ manifest: offlineBundle.manifest, payloadBase64: offlineBundle.payloadBase64 }),
  });
  assert.equal(importRes.status, 201);

  // 5. Sync status endpoint
  const statusRes = await req("/api/v1/distribution/sync/status");
  assert.equal(statusRes.status, 200);
  const statusJson = (await statusRes.json()) as { installedVersionCount: number };
  assert.equal(statusJson.installedVersionCount, 1);

  // 6. Controlled HTTPS source check endpoint blocks SSRF (422) and accepts clean HTTPS (200)
  const ssrfRes = await req("/api/v1/distribution/sources/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://169.254.169.254/latest/meta-data/" }),
  });
  assert.equal(ssrfRes.status, 422);

  const okUrlRes = await req("/api/v1/distribution/sources/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: "https://travel.state.gov/ds160" }),
  });
  assert.equal(okUrlRes.status, 200);
  assert.equal(((await okUrlRes.json()) as { status: string }).status, "VERIFIED_ACCESSIBLE");

  // 7. Keys endpoint exposes public keys ONLY (no private key fields)
  const keysRes = await req("/api/v1/distribution/keys");
  const keysText = await keysRes.text();
  assert.equal(keysRes.status, 200);
  assert.ok(!keysText.includes('"d":'), "Private JWK parameter 'd' must never be exposed");
  assert.ok(bytesToBase64(fullBytes).length > 0);

  // 8. Default router without FILES binding in hosted APP_ENV fails closed with 503 FILE_STORAGE_UNAVAILABLE
  const hostedNoR2 = createWorkerHandler({ distributionRoutes: createDistributionRouter() });
  const r2FailRes = await hostedNoR2.fetch!(
    new Request("https://catalog.example.org/api/v1/catalog/manifest?kind=full_catalog") as never,
    { APP_ENV: "production" },
    ctx,
  );
  assert.equal(r2FailRes.status, 503);
  assert.equal(((await r2FailRes.json()) as { code: string }).code, "FILE_STORAGE_UNAVAILABLE");
});
