# 有限 TLA+/TLC 检查

这些模型用于核对两个并发风险的抽象转移，不代表当前 `src/` 已符合 fixed 原子方案；Task 2 仍需实现并用产品测试验证原子事务。

## 运行

```powershell
$java = 'C:\path\to\java.exe'
$jar = 'C:\path\to\tla2tools.jar'
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_buggy.cfg -Java $java -TlaJar $jar -ExpectViolation InvSummaryCoversOrders
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_fixed.cfg -Java $java -TlaJar $jar -Coverage -RequireActions CloseAtomic,PatchAtomic,AddOrder
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_buggy.cfg -Java $java -TlaJar $jar -ExpectViolation InvDeletedNeverSold
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_fixed.cfg -Java $java -TlaJar $jar -Coverage -RequireActions DeleteAtomic,Sell
```

Each run writes an untouched combined stdout/stderr log and JSON metadata under a unique run location. `rawExitCode`, state counts, TLC version, and classification are retained. Parser/runtime/timeout/mismatched expected-invariant/action-coverage failures are nonzero. `-ExpectViolation` accepts only the named invariant counterexample. `-Coverage` enables TLC's transition coverage report; `-RequireActions` additionally gates named transitions on nonzero reported counts.

`*_buggy_coverage.cfg` files omit the deliberately false invariant and are coverage-only exploratory runs, never proofs of that invariant. Buggy invariant configurations should stop at their counterexample. No global deadlock switch or unbounded counter is used. `PatchIds` is finite; batch quantity is finite. Fixed configurations are proposed atomic designs only.

## Runner self-tests

Set the Java/JAR variables at the top of `tests/test-runner.ps1` for your machine, then run it in PowerShell. Tests cover missing inputs, malformed TLA, wrong expected invariant, unreachable required action, fixed exhaustive success and expected buggy counterexample.
