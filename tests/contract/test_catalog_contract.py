"""Reference-level contract tests for G00-A frozen Catalog, Distribution, Contribution,
and Review OpenAPI operations, plus synthetic catalog & TH/EX index parity.

Passing here is evidence kind "reference" only; it does not count as product PASS.
"""
from __future__ import annotations

import csv
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_lib as cl  # noqa: E402

SPEC = cl.load_spec()
CATALOG_OPERATIONS = [
    ("GET", "/api/v1/catalog", "searchCatalog"),
    ("GET", "/api/v1/catalog/manifest", "getCatalogManifest"),
    ("GET", "/api/v1/catalog/us-ds160", "getCatalogItem"),
    ("GET", "/api/v1/catalog/onboarding/versions/1.0.0/download", "downloadCatalogTemplate"),
    ("POST", "/api/v1/contributions", "createContribution"),
    ("GET", "/api/v1/contributions/ctb_001", "getContribution"),
    ("POST", "/api/v1/contributions/ctb_001/revisions", "createContributionRevision"),
    ("POST", "/api/v1/contributions/ctb_001/withdraw", "withdrawContribution"),
    ("POST", "/api/v1/reviews/ctb_001/decisions", "decideContributionReview"),
]


class CatalogOpenApiContractTests(unittest.TestCase):
    def test_all_9_catalog_exchange_operations_declared_with_default_error(self) -> None:
        for method, path, expected_op_id in CATALOG_OPERATIONS:
            with self.subTest(method=method, path=path):
                found = cl.find_operation(SPEC, method, path)
                self.assertIsNotNone(found, f"missing OpenAPI operation for {method} {path}")
                _, op, _ = found
                self.assertEqual(op["operationId"], expected_op_id)
                self.assertIn("default", op["responses"])

    def test_catalog_openapi_examples_match_declared_schemas(self) -> None:
        checks = [
            ("GET", "/api/v1/catalog", 200, None),
            ("GET", "/api/v1/catalog/manifest", 200, None),
            ("POST", "/api/v1/contributions", 202, "request"),
            ("POST", "/api/v1/contributions/ctb_001/revisions", None, "request"),
            ("POST", "/api/v1/contributions/ctb_001/withdraw", None, "request"),
            ("POST", "/api/v1/reviews/ctb_001/decisions", 200, "request"),
        ]
        for method, path, resp_status, req_flag in checks:
            _, op, _ = cl.find_operation(SPEC, method, path)
            if req_flag:
                content = op["requestBody"]["content"]["application/json"]
                if "example" in content:
                    schema = cl.request_schema(SPEC, op, "application/json")
                    self.assertEqual(cl.validate(schema, content["example"]), [], f"request example invalid for {method} {path}")
            if resp_status is not None:
                content = op["responses"][str(resp_status)]["content"]["application/json"]
                if "example" in content:
                    schema = cl.response_schema(SPEC, op, resp_status, "application/json")
                    self.assertEqual(cl.validate(schema, content["example"]), [], f"response example invalid for {method} {path}")

    def test_negative_catalog_invariants_rejected_by_schema(self) -> None:
        # 1. officialIntakeAuthorized: true MUST fail TemplateLicense schema
        _, contrib_op, _ = cl.find_operation(SPEC, "POST", "/api/v1/contributions")
        req_schema = cl.request_schema(SPEC, contrib_op, "application/json")
        bad_license_req = dict(contrib_op["requestBody"]["content"]["application/json"]["example"])
        bad_license_req["license"] = {
            "reusePolicy": "blank_redistributable",
            "indexAllowed": True,
            "redistributeOriginalAllowed": True,
            "templateReuseAllowed": True,
            "derivativeAllowed": True,
            "translationAllowed": True,
            "officialIntakeAuthorized": True,
        }
        self.assertTrue(cl.validate(req_schema, bad_license_req), "officialIntakeAuthorized=true must be rejected")

        # 2. officialAffiliation: true MUST fail CatalogItem schema
        _, item_op, _ = cl.find_operation(SPEC, "GET", "/api/v1/catalog/us-ds160")
        item_schema = cl.response_schema(SPEC, item_op, 200, "application/json")
        _, search_op, _ = cl.find_operation(SPEC, "GET", "/api/v1/catalog")
        sample_item = dict(search_op["responses"]["200"]["content"]["application/json"]["example"]["items"][0])
        sample_item["officialAffiliation"] = True
        self.assertTrue(cl.validate(item_schema, sample_item), "officialAffiliation=true must be rejected")

        # 3. confirmedOutbound: false MUST fail ContributionCreateRequest schema
        bad_contrib = dict(contrib_op["requestBody"]["content"]["application/json"]["example"])
        bad_contrib["confirmedOutbound"] = False
        self.assertTrue(cl.validate(req_schema, bad_contrib), "confirmedOutbound=false must be rejected")

        # 4. Unexpected extra private field (e.g. tenantSecret) MUST fail ContributionCreateRequest (additionalProperties: false)
        leak_contrib = dict(contrib_op["requestBody"]["content"]["application/json"]["example"])
        leak_contrib["tenantSecret"] = "should-fail"
        self.assertTrue(cl.validate(req_schema, leak_contrib), "extra private keys must be rejected by additionalProperties:false")

    def test_synthetic_catalog_fixture_and_th_ex_csv_counts(self) -> None:
        syn = json.loads((cl.ROOT / "fixtures" / "catalog" / "synthetic-catalog.v1.json").read_text(encoding="utf-8"))
        scenario_ids = [s["id"] for s in syn["scenarios"]]
        self.assertEqual(len(scenario_ids), 13)
        self.assertIn("asset-interest-disclosure", scenario_ids)

        with (cl.ROOT / "qa" / "th-acceptance.csv").open(encoding="utf-8-sig", newline="") as fh:
            th_rows = list(csv.DictReader(fh))
        with (cl.ROOT / "qa" / "ex-acceptance.csv").open(encoding="utf-8-sig", newline="") as fh:
            ex_rows = list(csv.DictReader(fh))
        self.assertEqual(len(th_rows), 12)
        self.assertEqual(len(ex_rows), 18)


if __name__ == "__main__":
    unittest.main()
