"""用虚构数据在内存重放 23 步示例，无网络、模型或真实权限。"""
from pathlib import Path
import json
from flow import Actor, Flow, WARNINGS

ROOT = Path(__file__).resolve().parents[1]
trace = json.loads((ROOT / "fixtures/case-trace.json").read_text(encoding="utf-8"))
actors = {k: Actor("hr" if k == "reviewer" else "lin", k)
          for k in ["agent", "web", "reviewer"]}
files = {"lease-ZL-2846.pdf": "at_11", "proof-ZL-1730.pdf": "at_old",
         "proof-ZL-2846.pdf": "at_12", "proof-ZL-2846-clear.pdf": "at_13"}


def replay():
    flow = None
    receipts = []
    # 用样例中的服务端分配结果重放，再独立核对确认页和提交请求的实际路径。
    issued = iter(step["response"]["body"]["confirmationUrl"].rsplit("/", 1)[1]
                  for step in trace["steps"] if step["request"]["path"].endswith("/confirmations"))
    t = [0]
    for step in trace["steps"]:
        req, expected = step["request"], step["response"]["body"]
        t[0] = 30 * (step["step"] - 1)
        actor = actors[step["actor"]]
        path, method, arg = req["path"], req["method"], req.get("body", {})
        version = arg.get("version")
        if method == "GET":
            if path.startswith("/confirm/"):
                assert path == f"/confirm/{flow.confirmation_id}"
        elif method == "POST" and path.endswith("/cases"):
            assert flow is None and arg["formVersion"] == trace["formVersion"]
            flow = Flow(trace["caseId"], actor.subject, now=lambda: t[0],
                        new_confirmation_id=issued.__next__)
        elif method == "PATCH":
            flow.edit(actor, version, arg["fields"])
        elif path.endswith("/attachments"):
            flow.edit(actor, version, {arg["key"]: files[arg["file"]]})
        elif path.endswith("/prechecks"):
            errors = flow.precheck(actor, version)
            assert errors == {e["key"]: e["code"] for e in expected["issues"]}
            assert expected["passed"] == all(code in WARNINGS for code in errors.values())
        elif path.endswith("/confirmations"):
            flow.prepare(actor, version)
        elif path.endswith("/approve"):
            assert actor.channel == "web" and arg["approved"] is True
            confirmation_id = path.rsplit("/", 2)[-2]
            r = flow.confirm(actor, version, req["headers"]["Idempotency-Key"], confirmation_id)
            receipts.append(r.version)
        elif path.endswith("/corrections"):
            flow.request_info(actor, version, arg["keys"])
        elif path.endswith("/review"):
            flow.accept(actor, version)
        else:
            raise AssertionError(path)
        if flow is not None and isinstance(expected, dict):
            assert expected.get("version", flow.version) == flow.version, step["step"]
            assert expected.get("caseId", flow.case_id) == flow.case_id
            assert expected.get("status", flow.state) == flow.state
            if "receipts" in expected:
                assert [r["version"] for r in expected["receipts"]] == receipts
        state = f"v{flow.version} {flow.state}" if flow else "入口"
        print(f"{step['step']:02d}  {step['actor']:8s}  {method:5s} {path:47s} {state}")
    assert flow.state == "ACCEPTED" and flow.version == 12 and receipts == [7, 11]
    print(f"通过。原单 {flow.case_id}，共 {len(receipts)} 份回执，材料已收齐。")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("请启用 Python 断言，不要使用 -O。")
    replay()
