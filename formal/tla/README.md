# 有限 TLA+/TLC 检查

这些有限模型覆盖会话/补记、批次删除、FIFO、同步 ACK/分页/清空、租约/恢复/重连，以及 UI 草稿与提交的关键转移。模型范围、固定实现、真实回归和残余假设逐项记录在审计报告与追踪表中；穷举只适用于配置中的有限状态域，不能解释成整个 TypeScript/浏览器/云端系统无漏洞。

## 运行

```powershell
$java = 'C:\path\to\java.exe'
$jar = 'C:\path\to\tla2tools.jar'
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_buggy.cfg -Java $java -TlaJar $jar -ExpectViolation InvSummaryCoversOrders
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_fixed.cfg -Java $java -TlaJar $jar -Coverage -RequireActions CloseAtomic,PatchAtomic,AddOrder
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_buggy.cfg -Java $java -TlaJar $jar -ExpectViolation InvDeletedNeverSold
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_fixed.cfg -Java $java -TlaJar $jar -Coverage -RequireActions DeleteAtomic,Sell
```

The runner rejects literal constant-FALSE state/action constraints and `CHECK_DEADLOCK FALSE` before launching Java; those switches previously concealed unfinished operations. This syntactic guard is deliberately narrow: semantic vacuity still needs named action coverage and source/model review. Each run writes an untouched combined stdout/stderr log and JSON metadata under a unique run location. `rawExitCode`, state counts, TLC version, and classification are retained. Parser/runtime/timeout/mismatched expected-invariant/action-coverage failures are nonzero. `-ExpectViolation` accepts only the exact named invariant with TLC 2.19 raw exit 12, a trace, final state counts and the Finished marker; parse/fatal/exception/interruption or incomplete output is rejected. `-Coverage` enables TLC's transition coverage report; `-RequireActions` additionally gates named transitions on nonzero reported counts.

`*_buggy_coverage.cfg` files omit the deliberately false invariant and are coverage-only exploratory runs, never proofs of that invariant. Buggy invariant configurations should stop at their counterexample. No global deadlock switch or unbounded counter is used. `PatchIds` is finite; batch quantity is finite. Each fixed config's source-refinement status belongs to its task report; an abstract proposal alone is not product verification.

`PendingLineReplay.tla` is a bounded follow-up model for one legal legacy parent without `lineIds`, one local line, a tombstone waiting during a parent upsert, and a later live row with newer transport time but **equal business time**. It distinguishes same-content and different-content local-wins branches and models the page RW transaction separately from post-commit repush. Fixed action coverage and the explicitly named old-behavior mutant are registered in `matrix.json`. The actual source defect was confirmed by the public fake-IDB/http regression, not by the model mutant. This does not prove strict-older business time, crashes, arbitrary parent/line schedules, external protocol behavior or whole-sync safety.

## Full frozen matrix

```powershell
.\formal\tla\run-matrix.ps1 -Java $java -TlaJar $jar -ValidateOnly
.\formal\tla\run-matrix.ps1 -Java $java -TlaJar $jar
.\formal\tla\tests\test-matrix.ps1 -Java $java -TlaJar $jar
```

`matrix.json` registers every top-level config by model, purpose, expected invariant and required action coverage. The matrix refuses an empty, duplicate, missing/unregistered or unclassified case set, safety rows without invariant declarations, and exhaustive rows without required actions. It delegates each case to the runner, preserves each raw log/JSON, writes an aggregate summary and verifies SHA-256 of every declared model/config, single-config runner, matrix runner and manifest input before and after the run. A concurrent input change invalidates the matrix. Generated per-case metadata directories are not source artifacts. Six preflight self-tests cover both the complete inventory and injected registration defects.

## Runner self-tests

Set `TLA_JAVA` and `TLA_JAR` to external tool paths and make the same JDK's `javac` and `jar` available on PATH, then run `tests/test-runner.ps1` in PowerShell 7. Each invocation keeps its generated evidence in a fresh UUID directory under results; it leaves older runs alone. Tests cover preflight rejection of disabled deadlock checks and constant-FALSE action constraints (with no Java metadata created), missing inputs, malformed TLA, wrong expected invariant, the existing but disabled DeleteCheck action, fixed exhaustive success, expected buggy counterexample, exhausted-patch deadlock/completion, and synthetic invariant-looking process output with runtime failure, truncation or the wrong exit code. The synthetic Java fixture is exclusively a runner boundary test and is never used as model evidence.
