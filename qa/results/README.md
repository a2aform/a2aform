# 验收执行记录（G08）

本目录只记录产品验收结果。`python -B tools/verify.py` 的绿色基线只证明规格、夹具和参考实现可检查，**不计为产品验收**。

## 文件

| 文件 | 用途 |
|---|---|
| `acceptance-map.csv` | 56 条 AF 用例到计划证据的映射：自动化/人工/混合、计划证据类型、责任组、计划测试文件、覆盖维度 |
| `acceptance-results.csv` | 执行副本。保留 `qa/acceptance.csv` 原有条件、步骤和期望，追加 `coreSha,environment,locale,client,kind,runAtUtc,owner,actual,status,evidence,issue` |
| `summarize.py` | 校验结构并汇总 PASS / FAIL / BLOCKED / NOT_RUN |

## 规则

- `status` 只能是 `PASS`、`FAIL`、`BLOCKED`、`NOT_RUN`。未执行一律 `NOT_RUN`。
- `kind` 只能是 `reference / mock / local-worker / staging / client / manual`。`reference` 与 `mock` 只能作为辅助记录，不能让产品用例成为 `PASS`。
- `PASS` 必须填写 `kind`、`evidence`、`actual`、`runAtUtc`（UTC）和固定的 `coreSha`。
- `FAIL` 与 `BLOCKED` 必须在 `issue` 写明原因或缺陷编号。
- 每个用例、环境、语言、客户端组合一行。一个用例任一行 FAIL 则该用例 FAIL；否则任一行 BLOCKED 则 BLOCKED；只有全部行为 PASS 且证据属于产品层时该用例才 PASS。
- 不同层证据不能互相替代。54 条 P0 全部 PASS 前 `mvpAccepted=false`。

## 命令

```bash
python3 qa/results/summarize.py               # 校验并汇总，结构错误退出 1
python3 qa/results/summarize.py --json
python3 qa/results/summarize.py --require-p0   # 任一 P0 未 PASS 退出 3
```

公共仓库只保存虚构样例和可公开结果；运营环境、客户数据与凭据证据留在受控位置。
