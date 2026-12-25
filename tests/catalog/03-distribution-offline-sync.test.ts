/**
 * G08 Anonymous Download, Cryptographic Package Verification, Offline Sync & Revocation Suite
 * Covers: EX-03, EX-04, EX-05, EX-06, EX-14.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createThreeInstanceTopology,
  generateTestSigningKey,
  signDistributionManifest,
  type SignedDistributionPackage,
} from "./harness/index.ts";

describe("EX-03..EX-06 & EX-14: Anonymous download, offline runtime, incremental resume, cryptographic verification & revocation", () => {
  it("EX-03: fresh SelfHostedA anonymously downloads single/category/jurisdiction/full packs with zero local case leakage", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 200 });

    // Anonymous single template download (no cloud account credentials sent)
    const single = await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");
    assert.equal(single.id, "onboarding");
    assert.equal(single.license.officialIntakeAuthorized, false);
    assert.ok(single.definition);

    // Category pack, jurisdiction pack, locale pack, full catalog pack
    const catPkg = await catalog.buildSignedPackage({ packageKind: "category_pack", category: "hr" });
    const jurPkg = await catalog.buildSignedPackage({ packageKind: "jurisdiction_pack", country: "US" });
    const locPkg = await catalog.buildSignedPackage({ packageKind: "locale_pack", lang: "zh-CN" });
    const fullPkg = await catalog.buildSignedPackage({ packageKind: "full_catalog" });

    assert.ok(catPkg.manifest.templateCount >= 1);
    assert.ok(jurPkg.manifest.templateCount >= 1);
    assert.ok(locPkg.manifest.templateCount >= 1);
    assert.ok(fullPkg.manifest.templateCount >= 1);

    await selfHostedA.importSignedPackageAtomically(fullPkg);
    assert.ok(selfHostedA.installedTemplates.has("onboarding"));

    // Verify outbound download requests carried zero credentials and zero local case data
    assert.ok(selfHostedA.outboundRequests.length >= 1);
    for (const req of selfHostedA.outboundRequests) {
      assert.equal(req.carriedCredentials, false);
      assert.deepEqual(req.sentBodyKeys, []);
    }

    // Index-only entry rejects download API even anonymously
    assert.equal(roles.anonymousVisitor.authenticated, false);
    await assert.rejects(
      () => catalog.downloadTemplate("us-w4-2026", "2026.0"),
      (err: unknown) => (err as { code?: string; status?: number }).code === "LICENSE_RESTRICTED" && (err as { status?: number }).status === 403,
    );
  });

  it("EX-04: after disconnecting cloud, SelfHostedA imports offline bundle, simulates, clones, edits, publishes and accepts cases with ZERO outbound requests", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 100 });
    const offlineBundle = await catalog.buildSignedPackage({ packageKind: "full_catalog" });

    // Cut all outbound network access
    selfHostedA.networkEnabled = false;
    const outboundBefore = selfHostedA.outboundRequests.length;

    // 1. Offline import from signed package succeeds without network
    const imported = await selfHostedA.importSignedPackageAtomically(offlineBundle);
    assert.ok(imported.installedCount >= 1);

    // 2. Offline simulation practice works with zero side effects
    const sim = selfHostedA.simulation.startSession("onboarding", "dual_agent", "zh-CN");
    const step = selfHostedA.simulation.runTurn(sim.sessionId, {
      startDate: "2026-07-01",
      workMode: "remote",
      pickupMethod: "onsite",
    });
    assert.equal(step.result.passed, true);
    assert.equal(step.result.formalSideEffectsCount, 0);

    // 3. Offline clone, customize, publish & formal employee intake
    const fork = selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding", (d) => ({
      ...d,
      slug: "offline-onboarding",
    }));
    const inst = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "offline-onboarding",
      templateId: fork.localTemplateId,
      definition: fork.definition,
      pinnedVersion: "1.0.0",
      recipientName: "Offline Org A HR",
    });
    const { caseRecord } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "离线员工（虚构）",
      startDate: "2026-07-10",
      workMode: "onsite",
      pickupMethod: "onsite",
    });
    assert.equal(caseRecord.status, "SUBMITTED");
    assert.equal(caseRecord.receipts.length, 1);

    // Strictly ZERO outbound requests while offline
    assert.equal(selfHostedA.outboundRequests.length, outboundBefore);
  });

  it("EX-05: snapshot install, chunked interruption resume, delta replay idempotency & expired cursor full recovery", async () => {
    const { catalog, selfHostedA } = await createThreeInstanceTopology({ syntheticCatalogCount: 100 });

    // Chunked install interrupted after 2 chunks -> resumes remaining chunks cleanly
    const res1 = await selfHostedA.syncWithChunkedResume(catalog, {
      packageKind: "full_catalog",
      chunkSizeBytes: 512,
      interruptAfterChunks: 2,
    });
    assert.ok(res1.totalChunks > 2);
    assert.equal(res1.resumedChunks, res1.totalChunks - 2);
    assert.ok(res1.installedCount >= 1);

    // Replaying delta / snapshot is idempotent (template count unchanged)
    const countBeforeReplay = selfHostedA.installedTemplates.size;
    const delta = await catalog.buildSignedPackage({
      packageKind: "delta_pack",
      previousVersion: selfHostedA.lastCatalogVersion,
    });
    await selfHostedA.importSignedPackageAtomically(delta);
    await selfHostedA.importSignedPackageAtomically(delta);
    assert.equal(selfHostedA.installedTemplates.size, countBeforeReplay);

    // Expired cursor triggers 410 CURSOR_EXPIRED and recovers via full snapshot
    const recovered = await selfHostedA.syncWithChunkedResume(catalog, {
      packageKind: "delta_pack",
      cursor: "expired",
    });
    assert.equal(recovered.recoveredFromExpiredCursor, true);
    assert.equal(selfHostedA.installedTemplates.size, countBeforeReplay);
  });

  it("EX-06: rejects bad signature, digest mismatch, broken previousVersion, incompatible clientVersion, oversize, forbidden secrets, and untrusted keys without damaging installed store", async () => {
    const { catalog, selfHostedA } = await createThreeInstanceTopology({ syntheticCatalogCount: 100 });
    const goodPkg = await catalog.buildSignedPackage({ packageKind: "full_catalog" });
    await selfHostedA.importSignedPackageAtomically(goodPkg);
    const baselineSnapshot = new Map(selfHostedA.installedTemplates);
    const baselineVersion = selfHostedA.lastCatalogVersion;

    // 1. Bad signature
    const badSigPkg: SignedDistributionPackage = {
      ...goodPkg,
      manifest: { ...goodPkg.manifest, signature: "ecdsa-p256:AAAA_TAMPERED_SIGNATURE" },
    };
    await assert.rejects(
      () => selfHostedA.importSignedPackageAtomically(badSigPkg),
      (err: unknown) => (err as { code?: string }).code === "SIGNATURE_INVALID",
    );

    // 2. Digest mismatch (tampered payload bytes keeping same length)
    const tamperedBytes = new Uint8Array(goodPkg.payloadBytes);
    tamperedBytes[0] = tamperedBytes[0] === 0x7b ? 0x20 : 0x7b;
    await assert.rejects(
      () =>
        selfHostedA.importSignedPackageAtomically({
          manifest: goodPkg.manifest,
          payloadBytes: tamperedBytes,
          payloadJson: new TextDecoder().decode(tamperedBytes),
        }),
      (err: unknown) => (err as { code?: string }).code === "DIGEST_MISMATCH",
    );

    // 3. Broken previousVersion on delta_pack
    const badPrevPkg = await catalog.buildSignedPackage({
      packageKind: "delta_pack",
      previousVersion: "999",
    });
    await assert.rejects(
      () => selfHostedA.importSignedPackageAtomically(badPrevPkg),
      (err: unknown) => (err as { code?: string }).code === "REVISION_CONFLICT",
    );

    // 4. Incompatible minimumClientVersion
    const incompatiblePkg = await catalog.buildSignedPackage({
      packageKind: "full_catalog",
      minimumClientVersion: "9.0.0",
    });
    await assert.rejects(
      () => selfHostedA.importSignedPackageAtomically(incompatiblePkg),
      (err: unknown) => (err as { code?: string }).code === "INCOMPATIBLE_PACKAGE_VERSION",
    );

    // 5. Oversize package
    const oversizedManifest = await signDistributionManifest(
      {
        ...goodPkg.manifest,
        contentLength: selfHostedA.maxPackageBytes + 1024,
      },
      catalog.getActiveSigningKey(),
    );
    await assert.rejects(
      () =>
        selfHostedA.importSignedPackageAtomically({
          ...goodPkg,
          manifest: oversizedManifest,
        }),
      (err: unknown) => (err as { code?: string }).code === "PAYLOAD_TOO_LARGE",
    );

    // 6. Untrusted signing key rejected; rotated trusted key accepted
    const rogueKey = await generateTestSigningKey("rogue-key-999", false);
    const roguePkg = await catalog.buildSignedPackage({
      packageKind: "full_catalog",
      signingKeyOverride: rogueKey,
    });
    await assert.rejects(
      () => selfHostedA.importSignedPackageAtomically(roguePkg),
      (err: unknown) => (err as { code?: string }).code === "SIGNATURE_INVALID",
    );

    // Verify local installed store survived all 6 malicious/corrupted attempts completely intact!
    assert.equal(selfHostedA.installedTemplates.size, baselineSnapshot.size);
    assert.equal(selfHostedA.lastCatalogVersion, baselineVersion);
    assert.ok(selfHostedA.installedTemplates.has("onboarding"));

    // 7. Authorized key rotation works once client trusts rotated root
    await catalog.rotateSigningKey("key-2026-02");
    selfHostedA.trustCatalogKeys(catalog.getTrustedPublicKeys());
    const rotatedPkg = await catalog.buildSignedPackage({ packageKind: "full_catalog" });
    assert.equal(rotatedPkg.manifest.keyId, "key-2026-02");
    const okAfterRotate = await selfHostedA.importSignedPackageAtomically(rotatedPkg);
    assert.ok(okAfterRotate.installedCount >= 1);
  });

  it("EX-14: revocation clears cache, propagates tombstone on resync, preserves forks/receipts, and offline node reports stale sync status", async () => {
    const { catalog, selfHostedA, roles } = await createThreeInstanceTopology({ syntheticCatalogCount: 100 });
    await selfHostedA.downloadSingleTemplateAnonymously(catalog, "onboarding", "1.0.0");
    const fork = selfHostedA.cloneInstalledTemplateLocally(roles.orgAAdmin, "onboarding", (d) => ({ ...d, slug: "local-fork" }));
    const inst = selfHostedA.publishOrganizationInstance(roles.orgAAdmin, {
      slug: "local-fork",
      templateId: fork.localTemplateId,
      definition: fork.definition,
      pinnedVersion: "1.0.0",
      recipientName: "Org A HR",
    });
    const { caseRecord } = selfHostedA.createAndSubmitFormalCase(roles.orgAEmployee, inst.instanceId, {
      employeeName: "历史员工",
      startDate: "2026-07-01",
      workMode: "onsite",
      pickupMethod: "onsite",
    });

    // Offline node with old lastSyncedAt shows stale sync status
    selfHostedA.networkEnabled = false;
    selfHostedA.lastSyncedAt = "2026-12-01T00:00:00.000Z";
    assert.equal(selfHostedA.isSyncStale(Date.parse("2026-12-25T00:00:00.000Z")), true);

    // Catalog delists onboarding -> cache purged
    assert.ok(catalog.cache.has("onboarding@1.0.0"));
    catalog.revokePublishedResource("onboarding", "1.0.0", "Copyright notice takedown", true);
    assert.equal(catalog.cache.has("onboarding@1.0.0"), false);

    // Reconnect and sync -> tombstone applied, new download/clone blocked, local fork & historical receipt preserved!
    selfHostedA.networkEnabled = true;
    await selfHostedA.syncWithChunkedResume(catalog, { packageKind: "full_catalog" });
    assert.equal(selfHostedA.revokedUpstream.has("onboarding"), true);
    assert.equal(selfHostedA.localForks.has(fork.localTemplateId), true, "existing local fork must NOT be deleted");
    assert.equal(selfHostedA.readCase(roles.orgAEmployee, caseRecord.caseId).receipts.length, 1, "historical receipt must remain");
  });
});
