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

## Runner self-tests

Set `TLA_JAVA` and `TLA_JAR` to external tool paths and make the same JDK's `javac` and `jar` available on PATH, then run `tests/test-runner.ps1` in PowerShell 7. Each invocation keeps its generated evidence in a fresh UUID directory under results; it leaves older runs alone. Tests cover preflight rejection of disabled deadlock checks and constant-FALSE action constraints (with no Java metadata created), missing inputs, malformed TLA, wrong expected invariant, the existing but disabled DeleteCheck action, fixed exhaustive success, expected buggy counterexample, exhausted-patch deadlock/completion, and synthetic invariant-looking process output with runtime failure, truncation or the wrong exit code. The synthetic Java fixture is exclusively a runner boundary test and is never used as model evidence.
