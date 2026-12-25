# 性能与负载测试（tests/load）

## 1. AF-056 持续负载测试（`tests/load/load.py`）

`tests/load/load.py` 用 Python 标准库实现。每个虚拟用户建立一份合成草稿，循环执行：读取单据（query）、按当前 version 保存地址（save）、无模型预检（precheck），并分别统计延迟。

- 目标：普通查询 P95 < 500 ms；保存与无模型预检 P95 < 1000 ms；任一请求出错即 FAIL。
- 默认 20 个用户、900 秒。缩短时长或减少用户的运行只能得到 `PARTIAL_NOT_AF056`（退出码 5），不能作为 AF-056 证据。
- 默认只允许向本机地址写入；隔离环境需显式加 `--allow-remote`，且须事先获准。
- 队列积压：设置 `LOAD_QUEUE_STATS_URL` 后每 30 秒采样一次；未设置时记为 NOT_RUN。
- 附件上传与模型耗时另行测量。

## 2. G08 目录规模、复杂规则与故障恢复本地基准（`tests/load/catalog_benchmark.mjs`）

在 20,000+ 合成目录与三实例夹具上实测以下 5 项本地指标（P50 / P95 / P99、错误率、堆内存变化与恢复耗时）：

1. `catalog_search_20k`：20,000+ 条合成记录的表号归一化检索（`DS160`、`W-4`）、多维筛选与游标分页。
2. `complex_rules_50_group_items`：50 项重复组 + 条件显隐 + 隐藏字段剥离 + 声明式校验规则。
3. `draft_save_and_conflict_recovery`：并发草稿保存、乐观锁冲突检测与重读重试恢复。
4. `signed_chunked_sync_with_resume`：Web Crypto ECDSA P-256 签名校验 + 分片中断续传。
5. `expired_cursor_fault_recovery`：游标过期（`410 CURSOR_EXPIRED`）后全量快照恢复耗时。

```bash
node tests/load/catalog_benchmark.mjs --out qa/results/perf-benchmark-baseline.json
```

> 注：当前 `perf-benchmark-baseline.json` 证据类型为 `mock`（三实例本地夹具）；G00-B 集成真实 D1/R2 路由后需在 `local-worker` 与 `staging` 复测。
