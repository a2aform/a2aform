"""Reference-level contract checks: fixtures and the 23-step trace against contracts/openapi.yaml.

Passing here is evidence kind "reference" only. It does not change any AF case in
qa/results/acceptance-results.csv.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import contract_lib as cl  # noqa: E402

SPEC = cl.load_spec()


class FixtureContractTests(unittest.TestCase):
    def test_manifests_match_manifest_schema(self):
        for loc in cl.LOCALES:
            with self.subTest(locale=loc):
                manifest = cl.load_json(cl.ROOT / "fixtures" / f"manifest.{loc}.json")
                found = cl.find_operation(SPEC, "GET", "/api/v1/forms/relocation/manifest")
                self.assertIsNotNone(found)
                schema = cl.response_schema(SPEC, found[1], 200, "application/json")
                self.assertEqual(cl.validate(schema, manifest), [])
                self.assertEqual(manifest["languages"], list(cl.LOCALES))

    def test_manifest_schema_rejects_broken_manifest(self):
        manifest = cl.load_json(cl.ROOT / "fixtures" / "manifest.zh-CN.json")
        del manifest["formVersion"]
        found = cl.find_operation(SPEC, "GET", "/api/v1/forms/relocation/manifest")
        schema = cl.response_schema(SPEC, found[1], 200, "application/json")
        self.assertTrue(cl.validate(schema, manifest), "validator must reject a manifest without formVersion")

    def test_trace_steps_match_operations_and_schemas(self):
        trace = cl.load_json(cl.TRACE_PATH)
        self.assertEqual(len(trace["steps"]), 23)
        for step in trace["steps"]:
            req, resp = step["request"], step["response"]
            with self.subTest(step=step["step"]):
                found = cl.find_operation(SPEC, req["method"], req["path"])
                self.assertIsNotNone(found, f"no OpenAPI operation for {req['method']} {req['path']}")
                _, op, _ = found
                statuses = cl.declared_statuses(SPEC, op)
                self.assertTrue(str(resp["status"]) in statuses or "default" in statuses)
                headers = {k.lower(): v for k, v in req.get("headers", {}).items()}
                for h in cl.required_headers(SPEC, op):
                    self.assertIn(h, headers)
                ctype = headers.get("content-type")
                if ctype and isinstance(req.get("body"), dict) and "multipart" not in ctype:
                    schema = cl.request_schema(SPEC, op, ctype)
                    if schema:
                        self.assertEqual(cl.validate(schema, req["body"]), [])
                rtype = resp.get("headers", {}).get("Content-Type", "application/json")
                if isinstance(resp.get("body"), (dict, list)):
                    schema = cl.response_schema(SPEC, op, resp["status"], rtype)
                    self.assertIsNotNone(schema)
                    self.assertEqual(cl.validate(schema, resp["body"]), [])

    def test_unknown_path_is_not_an_operation(self):
        self.assertIsNone(cl.find_operation(SPEC, "GET", "/api/v1/does-not-exist"))

    def test_every_operation_has_default_error(self):
        for path, ops in SPEC["paths"].items():
            for method, op in ops.items():
                if method in ("get", "post", "patch", "put", "delete"):
                    with self.subTest(op=op["operationId"]):
                        self.assertIn("default", op["responses"])


if __name__ == "__main__":
    unittest.main()
