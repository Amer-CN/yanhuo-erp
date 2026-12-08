---- MODULE ClearRecovery ----
\* Source transactions: replacement+marker+completion; cleanup read/check/delete;
\* confirmed binding+finish+completion deletion. Backup snapshot is a separate DB.
\* SplitCleanup is an explicitly REJECTED mutant, never a source-reachable schedule.
EXTENDS Naturals, FiniteSets
CONSTANT SplitCleanup
Scopes == {1,2}
VARIABLE s
vars == <<s>>
Init == s=[phase |-> "idle", op |-> 0, scope |-> 1, attempts |-> 0,
  accepted |-> {}, epochs |-> [q \in Scopes |-> 0], opEpoch |-> [i \in 1..2 |-> 0],
  binding |-> [q \in Scopes |-> 0], receipt |-> 0, completion |-> 0,
  rec |-> "idle", token |-> 0, marker |-> 0, revision |-> 0, queue |-> TRUE,
  paused |-> TRUE, cleanupRead |-> 0, badMarker |-> FALSE,
  lost |-> 0, snapshotFailures |-> 0, cleanupFailures |-> 0, seen |-> {}]
Begin(q) == /\ s.phase \in {"idle","done"} /\ s.op<2
            /\ s'=[s EXCEPT !.phase="pending", !.op=@+1, !.scope=q, !.attempts=0,
                 !.receipt=0, !.seen=@ \cup {"begin"}]
Send == /\ s.phase \in {"pending","unknown"} /\ s.attempts<3
        /\ s'=[s EXCEPT !.phase="http", !.attempts=@+1, !.seen=@ \cup {"send"}]
Accept == /\ s.phase="http"
          /\ s'=[s EXCEPT !.phase="response", !.accepted=@ \cup {s.op},
             !.epochs[s.scope]=IF s.op \in s.accepted THEN @ ELSE @+1,
             !.opEpoch[s.op]=IF s.op \in s.accepted THEN @ ELSE s.epochs[s.scope]+1,
             !.seen=@ \cup {"accept"}]
ClientRefusal == /\ s.phase="http" /\ s.attempts<3
                 /\ s'=[s EXCEPT !.phase="pending", !.seen=@ \cup {"refusal"}]
LoseResponse == /\ s.phase="response" /\ s.lost=0
                /\ s'=[s EXCEPT !.phase="unknown", !.lost=1, !.seen=@ \cup {"lost"}]
Receipt == /\ s.phase="response"
           /\ s'=[s EXCEPT !.phase="confirmed", !.receipt=s.opEpoch[s.op], !.seen=@ \cup {"receipt"}]
BeginRecovery == /\ s.rec \in {"idle","cleanup"} /\ s.token<2
                 /\ s'=[s EXCEPT !.rec="snapshot", !.seen=@ \cup {"snapshot-read"}]
BackupFailure == /\ s.rec="snapshot" /\ s.snapshotFailures=0
                 /\ s'=[s EXCEPT !.rec="idle", !.snapshotFailures=1, !.seen=@ \cup {"backup-failure"}]
BackupSaved == /\ s.rec="snapshot"
               /\ s'=[s EXCEPT !.rec="replace", !.seen=@ \cup {"backup-saved"}]
RecoverReplace == /\ s.rec="replace" /\ s.token<2
                  /\ s'=[s EXCEPT !.token=@+1, !.marker=s.token+1, !.revision=@+1,
                     !.queue=FALSE, !.rec="cleanup", !.seen=@ \cup {"replace"}]
\* A clear-local replacement has the same safety snapshot prerequisite and an
\* operation completion marker in the SAME replacement transaction.
ClearReplace == /\ s.phase="confirmed" /\ s.completion#s.op /\ s.rec="replace" /\ s.token<2
                /\ s'=[s EXCEPT !.token=@+1, !.marker=s.token+1, !.revision=@+1,
                   !.queue=FALSE, !.completion=s.op, !.rec="cleanup", !.seen=@ \cup {"clear-replace"}]
CleanupFailure == /\ s.marker#0 /\ s.cleanupFailures=0
                  /\ s'=[s EXCEPT !.cleanupFailures=1, !.seen=@ \cup {"cleanup-failure"}]
CleanupRecovery == /\ s.marker#0
                   /\ s'=[s EXCEPT !.marker=0, !.rec=IF s.rec="cleanup" THEN "idle" ELSE @,
                      !.seen=@ \cup {"cleanup"}]
ReadCleanupMutant == /\ SplitCleanup /\ s.marker#0 /\ s.cleanupRead=0
                     /\ s'=[s EXCEPT !.cleanupRead=s.marker, !.seen=@ \cup {"mutant-read"}]
DeleteCleanupMutant == /\ SplitCleanup /\ s.cleanupRead#0 /\ s.marker#0
                       /\ s'=[s EXCEPT !.badMarker=@ \/ (s.cleanupRead#s.marker),
                          !.marker=0, !.cleanupRead=0, !.seen=@ \cup {"mutant-delete"}]
FinalizeClear == /\ s.phase="confirmed" /\ s.completion=s.op
                 /\ s'=[s EXCEPT !.binding[s.scope]=s.receipt, !.phase="done", !.completion=0,
                    !.seen=@ \cup {"finalize"}]
\* Stutter only when neither network nor backup/replace work is in flight.
Done == /\ s.phase \in {"idle","done","confirmed","pending","unknown"}
        /\ s.rec \in {"idle","cleanup"} /\ UNCHANGED s
Next == (\E q \in Scopes: Begin(q)) \/ Send \/ Accept \/ ClientRefusal \/ LoseResponse \/ Receipt
        \/ BeginRecovery \/ BackupFailure \/ BackupSaved \/ RecoverReplace \/ ClearReplace
        \/ CleanupFailure \/ CleanupRecovery \/ ReadCleanupMutant \/ DeleteCleanupMutant \/ FinalizeClear \/ Done
Spec == Init /\ [][Next]_vars
InvMarkerOwnership == ~s.badMarker
InvRecoveryAtomic == s.revision=s.token /\ (s.marker#0 => s.marker=s.token) /\ s.paused
InvReceipt == s.phase="confirmed" => s.op \in s.accepted /\ s.receipt=s.opEpoch[s.op]
InvFinalAtomic == s.phase="done" => s.completion=0 /\ s.binding[s.scope]=s.receipt
InvBounded == s.op \in 0..2 /\ s.token \in 0..2 /\ s.revision \in 0..2 /\ s.marker \in 0..2
====
