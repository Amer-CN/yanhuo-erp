# Task 4b review — `0b6afbf..2f6f933`

## Verdict

**Specification: Meets the required product behavior by source inspection and the reported focused evidence.** The three-line production change imports the canonical `assertWritable`, calls it before the RW transaction, then calls it again as the transaction’s first operation. That transaction contains `products`, `settings`, `outbox`, and `syncMeta`. The existing seeded-marker and nonempty-product branches, fixed sample IDs, enqueue transaction, and post-commit `syncWanted()` condition are unchanged.

**Task quality: Needs fixes.** The new inside-transaction race test has a failure path that can leave its read hook installed and its maintenance callback unreleased if its “maintenance entered” handshake never resolves. This makes the test less reliable precisely when a regression prevents the expected hook/schedule. The implementation itself has no identified scoped defect. Once the test has bounded handshake/cleanup behavior, the reviewed task can be approved; no broader change is indicated.

## Findings

### Important — race test can strand its hook and maintenance lease on handshake failure

[`tests/seed.test.ts:71–82`](../../../../tests/seed.test.ts#L71) installs a persistent `syncMeta` reading hook, then waits at line 74 on `active` before entering the assertions and `finally` cleanup. If the read hook stops firing (for example, a future refactor changes the precheck path), `active` never resolves, so this `finally` does not run: the hook is not unsubscribed and any queued maintenance callback is not released. Vitest’s test timeout may report a failure, but it does not make this test body’s pending `await active` execute its cleanup.

**Effect:** a failure can leak test state or leave an asynchronous maintenance operation pending, obscuring subsequent failures or making the focused run unstable. The currently reported GREEN run demonstrates the intended schedule, but does not cover this failure path.

**Fix:** bound the handshake with a timeout or race it against settlement of `seeding`, and put hook removal/release in cleanup that is guaranteed to run even when entry is never observed. Ensure cleanup awaits a maintenance promise only when it exists, while still releasing its held callback first.

No Critical or other Important findings.

## Strengths and scope checks

- The independent browser record documents the original live `runMaintenance` bypass: seed returned success during `maintenance=true`, adding eight products, the `seeded=yes` setting, and eight outbox rows; canonical `assertWritable()` threw in the same callback. The change directly addresses that observed defect.
- The maintenance regression uses real `runMaintenance`, `seedIfEmpty`, and `assertWritable`; it does not replace a maintenance boolean. Its callback checks the live maintenance state, snapshots all tables, and asserts no rows changed while the lease is active. After release, it checks the expected paused/non-maintenance control state.
- `allRows()` captures complete rows for every main Dexie table, including the outbox and sync control state. The test separately accounts for the legitimate sync-control acquire/release lifecycle.
- The interleaving case schedules a real maintenance RW operation from the actual precheck read hook and holds the real maintenance callback while seeding attempts its transaction. It does not fabricate an intra-transaction interleaving or mock the maintenance state. Its release is in a `finally` for the normal handshake/assertion path; the finding above is specifically the pre-handshake path.
- Existing seed semantics are preserved: already-seeded returns without changes; nonempty products only mark seeded; successful empty seed writes the eight fixed sample IDs and queues their upserts atomically; the outbox failure test checks rollback and retry. `syncWanted()` remains after transaction completion and is called only when `planted` is true (source line 73).
- No duplicate-seed defect is inferred, and no model/TLC proof is requested or claimed for this three-line change.

## Evidence and limits

The review read the task brief, implementation report, independent native-browser proof, and the exact-base diff package. The implementation report records the seed-only TDD RED/GREEN runs and the combined focused result of 5 files / 126 tests passing; these commands were not rerun as part of this read-only review. The report also explicitly defers full-suite and build verification to the lead’s coordinated run, so neither is considered passed here.

The interleaving test is a controlled fake-indexeddb/Dexie schedule, not proof of browser multi-connection behavior. The independent browser proof established the pre-fix maintenance bypass; it is not post-fix browser acceptance. No claim is made for production data, external database/network behavior, deployment, or a formal state-machine model.
