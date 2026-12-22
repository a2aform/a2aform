"""Shared helpers for G08 contract checks against contracts/openapi.yaml.

Uses PyYAML and jsonschema from qa/requirements.txt. Evidence produced by the
fixture checks is of kind "reference": it proves the design samples match the
contract, not that the product implements it.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import yaml
from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[2]
SPEC_PATH = ROOT / "contracts" / "openapi.yaml"
TRACE_PATH = ROOT / "fixtures" / "case-trace.json"
LOCALES = ("zh-CN", "en", "ja", "es")


def load_spec() -> dict[str, Any]:
    return yaml.safe_load(SPEC_PATH.read_text(encoding="utf-8"))


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _resolve(spec: dict[str, Any], node: Any) -> Any:
    while isinstance(node, dict) and "$ref" in node:
        target: Any = spec
        for part in node["$ref"].lstrip("#/").split("/"):
            target = target[part]
        node = target
    return node


def _inline(spec: dict[str, Any], node: Any) -> Any:
    """Replace internal $ref with resolved content so validators need no registry."""
    if isinstance(node, dict):
        if "$ref" in node:
            resolved = _inline(spec, _resolve(spec, node))
            extra = {k: _inline(spec, v) for k, v in node.items() if k != "$ref"}
            return {"allOf": [resolved, extra]} if extra else resolved
        return {k: _inline(spec, v) for k, v in node.items()}
    if isinstance(node, list):
        return [_inline(spec, v) for v in node]
    return node


def find_operation(spec: dict[str, Any], method: str, path: str) -> tuple[str, dict[str, Any], dict[str, str]] | None:
    clean = path.split("?", 1)[0]
    for template, ops in spec["paths"].items():
        pattern = "^" + re.sub(r"\{[^}]+\}", r"([^/]+)", template) + "$"
        m = re.match(pattern, clean)
        if m and method.lower() in ops:
            names = re.findall(r"\{([^}]+)\}", template)
            return template, ops[method.lower()], dict(zip(names, m.groups()))
    return None


def response_schema(spec: dict[str, Any], op: dict[str, Any], status: int, content_type: str) -> dict[str, Any] | None:
    responses = op.get("responses", {})
    resp = responses.get(str(status)) or responses.get("default")
    if resp is None:
        return None
    resp = _resolve(spec, resp)
    media = (resp.get("content") or {}).get(content_type.split(";")[0].strip())
    if not media or "schema" not in media:
        return None
    return _inline(spec, media["schema"])


def validate(schema: dict[str, Any], instance: Any) -> list[str]:
    v = Draft202012Validator(schema, format_checker=FormatChecker())
    return [f"{'/'.join(map(str, e.absolute_path)) or '<root>'}: {e.message}" for e in sorted(v.iter_errors(instance), key=str)]


def request_schema(spec: dict[str, Any], op: dict[str, Any], content_type: str) -> dict[str, Any] | None:
    body = op.get("requestBody")
    if body is None:
        return None
    body = _resolve(spec, body)
    media = (body.get("content") or {}).get(content_type.split(";")[0].strip())
    if not media or "schema" not in media:
        return None
    return _inline(spec, media["schema"])


def required_headers(spec: dict[str, Any], op: dict[str, Any]) -> list[str]:
    out = []
    for p in op.get("parameters", []):
        p = _resolve(spec, p)
        if p.get("in") == "header" and p.get("required"):
            out.append(p["name"].lower())
    return out


def declared_statuses(spec: dict[str, Any], op: dict[str, Any]) -> set[str]:
    return set(op.get("responses", {}).keys())
