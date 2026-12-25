"""离线检查接口文件、夹具和 QA 清单。依赖见 qa/requirements.txt。"""
import csv
import json
from pathlib import Path
import re
from collections import Counter
import yaml
from jsonschema import Draft202012Validator, FormatChecker, ValidationError
from openapi_spec_validator import validate

BASE=Path(__file__).resolve().parents[1]
spec=yaml.safe_load((BASE/"contracts/openapi.yaml").read_text(encoding="utf-8"))
validate(spec)


def expand(obj):
    if isinstance(obj, list):
        return [expand(t) for t in obj]
    if not isinstance(obj, dict):
        return obj
    item={}
    if "$ref" in obj:
        assert obj["$ref"].startswith("#/")
        item=spec
        for part in obj["$ref"][2:].split("/"):
            item=item[part]
        item=expand(item)
    return {**item, **{k:expand(v) for k,v in obj.items() if k!="$ref"}}


def valid(schema, data):
    Draft202012Validator(expand(schema), format_checker=FormatChecker()).validate(data)


def check_media(contents):
    for item in contents.values():
        if "example" in item:
            valid(item["schema"], item["example"])


def read(name):
    return json.loads((BASE/"fixtures"/name).read_text(encoding="utf-8"))


if not __debug__:
    raise SystemExit("需要启用 Python 断言。")
operations={}
for path, actions in spec["paths"].items():
    for method, op in actions.items():
        if method=="parameters":
            continue
        operations[op["operationId"]]=op
        check_media(expand(op.get("requestBody",{})).get("content",{}))
        for response in op["responses"].values():
            check_media(expand(response).get("content",{}))
assert len(operations)==54  # 45 prior operations + 9 Public Exchange API v1 operations frozen in G00-A
print(f"OpenAPI 与内嵌样例通过，{len(spec['paths'])} 条路径，{len(operations)} 个操作。")
def active_fields(fields, values):
    index = {f['key']: f for f in fields}
    assert len(index)==len(fields)
    def visible(key, path):
        assert key not in path, 'cycle'
        when = index[key].get('visibleWhen')
        if not when:
            return True
        other = when['key']
        assert other in index and index[other]['type']!='attachment'
        assert not index[other]['webOnly'] or index[key]['webOnly']
        return (visible(other, path | {key})
                and type(values.get(other)) is type(when['equals'])
                and values.get(other)==when['equals'])
    return {k for k in index if visible(k,set())}


sample=[dict(key=k, type='boolean', required=True, webOnly=False, label=k) for k in ['a','b']]
sample[1]['visibleWhen']={'key':'a','equals':True}
for field in sample:
    valid(spec['components']['schemas']['Field'],field)
assert active_fields(sample,{'a':False})=={'a'}
assert active_fields(sample,{'a':True})=={'a','b'}
sample[0]['visibleWhen']={'key':'b','equals':False}
try:
    active_fields(sample,{})
except AssertionError as exc:
    assert str(exc)=='cycle'
else:
    raise AssertionError('cycle accepted')
baseline=None
for lang in ["zh-CN","en","ja","es"]:
    m=read(f"manifest.{lang}.json")
    valid(spec["components"]["schemas"]["Manifest"],m)
    keys=[f["key"] for f in m["fields"]]
    assert len(set(keys))==7 and active_fields(m["fields"],{})==set(keys)
    for rule in m["rules"]:
        assert set(rule["keys"])<=set(keys)
    assert {f["key"] for f in m["fields"] if f["pasteAllowed"]} == {"leaseStart","leaseEnd"}
    stable=(m["rules"],m["slug"],m["formVersion"],
            [{k:v for k,v in f.items() if k not in ("help","label")} for f in m["fields"]])
    if baseline is None:
        baseline=stable
    assert stable==baseline
print("四语字段、版本和校验规则一致。")
trace=read("case-trace.json")
seen=set()
for i,step in enumerate(trace["steps"],1):
    assert step["step"]==i
    req,res=step["request"],step["response"]
    matches=[p for p in spec["paths"] if re.fullmatch(re.sub(r"\{[^}]+\}",r"[^/]+",p),req["path"])]
    assert len(matches)==1, req["path"]
    path=matches[0]
    op=spec["paths"][path][req["method"].lower()]
    if req["method"]!="GET":
        k=req["headers"]["Idempotency-Key"]
        valid(spec["components"]["parameters"]["Idempotency"]["schema"],k)
        assert k not in seen
        seen.add(k)
        payload=expand(op["requestBody"])["content"][req["headers"]["Content-Type"]]
        valid(payload["schema"],req["body"])
    result=expand(op["responses"][str(res["status"])])
    valid(result["content"][res["headers"]["Content-Type"]]["schema"],res["body"])
    if step["actor"]=="agent":
        assert any("OAuth" in a or not a for a in op["security"])
    if op['operationId']=='approveAndSubmit':
        assert step['actor']=='web'
    if op['operationId']=='getManifest':
        assert res["body"]==read("manifest.zh-CN.json")
assert len(trace['steps'])==23
print("23 步请求与响应结构通过。未检查真实身份、文件二进制或网络行为。")
with (BASE/"qa/acceptance.csv").open(encoding="utf-8-sig",newline="") as f:
    qa=list(csv.reader(f))[1:]
assert len(qa) >= 56
assert all(len(r)==7 and all(r) for r in qa)
assert [r[0] for r in qa]==[f"AF-{i:03d}" for i in range(1,len(qa)+1)]
print("验收清单结构通过。用例数",dict(Counter(row[1] for row in qa)))
with (BASE/"qa/th-acceptance.csv").open(encoding="utf-8-sig",newline="") as f:
    th_qa=list(csv.reader(f))[1:]
assert len(th_qa)==12 and [r[0] for r in th_qa]==[f"TH-{i:03d}" for i in range(1,13)]
with (BASE/"qa/ex-acceptance.csv").open(encoding="utf-8-sig",newline="") as f:
    ex_qa=list(csv.reader(f))[1:]
assert len(ex_qa)==18 and [r[0] for r in ex_qa]==[f"EX-{i:02d}" for i in range(1,19)]
# Positive and negative contract validation for Public Exchange API v1 schemas
valid(spec["components"]["schemas"]["ContributionCreateRequest"], {
    "kind": "blank_template",
    "confirmedOutbound": True,
    "title": "员工入职模板",
    "purpose": "入职收集",
    "jurisdiction": "GLOBAL",
    "language": "zh-CN",
    "category": "hr",
    "license": {
        "reusePolicy": "blank_redistributable",
        "indexAllowed": True,
        "redistributeOriginalAllowed": True,
        "templateReuseAllowed": True,
        "derivativeAllowed": True,
        "translationAllowed": True,
        "officialIntakeAuthorized": False,
    },
})
for bad_payload in (
    # Unconfirmed outbound contribution must fail
    {
        "kind": "blank_template",
        "confirmedOutbound": False,
        "title": "x",
        "purpose": "y",
        "jurisdiction": "US",
        "language": "en",
        "category": "hr",
        "license": {
            "reusePolicy": "blank_redistributable",
            "indexAllowed": True,
            "redistributeOriginalAllowed": True,
            "templateReuseAllowed": True,
            "derivativeAllowed": True,
            "translationAllowed": True,
            "officialIntakeAuthorized": False,
        },
    },
    # Claiming officialIntakeAuthorized=True in contribution must fail
    {
        "kind": "blank_template",
        "confirmedOutbound": True,
        "title": "x",
        "purpose": "y",
        "jurisdiction": "US",
        "language": "en",
        "category": "hr",
        "license": {
            "reusePolicy": "blank_redistributable",
            "indexAllowed": True,
            "redistributeOriginalAllowed": True,
            "templateReuseAllowed": True,
            "derivativeAllowed": True,
            "translationAllowed": True,
            "officialIntakeAuthorized": True,
        },
    },
    # Leaking private tenant/session field must fail additionalProperties: false
    {
        "kind": "blank_template",
        "confirmedOutbound": True,
        "title": "x",
        "purpose": "y",
        "jurisdiction": "US",
        "language": "en",
        "category": "hr",
        "sessionCookie": "leaked",
        "license": {
            "reusePolicy": "blank_redistributable",
            "indexAllowed": True,
            "redistributeOriginalAllowed": True,
            "templateReuseAllowed": True,
            "derivativeAllowed": True,
            "translationAllowed": True,
            "officialIntakeAuthorized": False,
        },
    },
):
    try:
        valid(spec["components"]["schemas"]["ContributionCreateRequest"], bad_payload)
    except ValidationError:
        pass
    else:
        raise AssertionError("invalid ContributionCreateRequest payload accepted")
print("TH (12) 与 EX (18) 验收索引及交换契约正反例校验通过。")
