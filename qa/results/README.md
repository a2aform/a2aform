# 验收执行记录（G08 · AF + TH + EX 三套独立体系）

本目录记录产品级验收台账与脱敏质量证据。`python -B tools/verify.py` 的绿色基线和 `tests/catalog/` 的 `mock` 夹具测试只证明契约与测试体系可执行，**绝不计为产品验收 PASS**。

## 文件清单

| 文件 | 用途 |
|---|---|
| `acceptance-map.csv` | 56 条 AF 用例到计划证据层和责任组的映射 |
| `acceptance-results.csv` | **严格仅含 `AF-001..AF-056`** 的执行台账（由 `summarize.py` 强制校验，严禁插入 `TH-*` 或 `EX-*`） |
| `summarize.py` / `test_summarize.py` | 校验并汇总 `acceptance-results.csv`（56 条 AF）及自测 |
| `th-results.csv` | 12 条 TH（模板中心与 13 场景模拟演练）独立结果台账（同步分离记录产品状态与 `harnessStatus`） |
| `ex-results.csv` | 18 条 EX（全球目录、下载同步、投稿审核、跨实例再分发与发布验收）独立结果台账 |
| `catalog-acceptance-index.json` | AF 56 + TH 12 + EX 18 共 86 条统一机器可读验收索引（含全部 17 项标准字段） |
| `summarize_catalog.py` / `test_summarize_catalog.py` | 三套统一校验与发布阻断汇总脚本及自测（防 Mock 冒充 PASS、防 CSV/JSON 漂移、防向 AF CSV 注入非 AF 行） |
| `perf-benchmark-baseline.json` | 20,000 条合成目录检索、50 项重复组规则、草稿冲突与分片/游标故障恢复基准实测数据 |
| `baseline-report.md` | 冻结基线 `185327e9` 全量命令实测耗时、4 浏览器 Playwright E2E 与性能摘要 |
| `defects-and-pending-integration.json` | 结构化缺陷、契约差异、待 G00-B 集成转实测清单及外部环境阻断清单 |
| `G08-HANDOFF.md` | G08 交接说明与 G00-B / G08-B / G08-C 一键复验操作手册 |

## 诚实验收规则

- `status` 只能是 `PASS`、`FAIL`、`BLOCKED`、`NOT_RUN`。
- `evidenceKind`（AF 表中为 `kind`）只能是 `reference / mock / local-worker / staging / client / manual`。
- `reference` 与 `mock` **禁止**将任何产品用例标为 `PASS`（`summarize.py` 与 `summarize_catalog.py` 均强制退出码 1 拒绝）。
- `PASS` 必须具备固定 `testedSha`（非 `UNSET`）、`actualResult`、`evidence` 与 UTC `executedAt`。
- `FAIL` 与 `BLOCKED` 必须填写非空 `issue` 说明缺陷编号或阻断原因。
- `releaseReady=true` 仅当 AF + TH + EX 全部 P0 均以产品级证据（`local-worker`/`staging`/`client`/`manual`）通过时才成立。

## 校验命令

```bash
.venv/bin/python qa/results/summarize.py
.venv/bin/python qa/results/summarize_catalog.py
.venv/bin/python qa/results/summarize_catalog.py --json
.venv/bin/python -m unittest discover -s qa/results -v
```
