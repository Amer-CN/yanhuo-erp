---- MODULE Reconnect ----
\* Start at a confirmed baseline (generation normalized to zero). At most three
\* operation IDs, generations 0..4, one storage failure and one lost response.
\* History records retain values observed at read/commit/ack, not today's values.
\* Network acceptance before pause cannot be undone locally. No fairness claim.
EXTENDS Naturals, FiniteSets
CONSTANTS DiagnosticPause, SafePreview, SafeAck, SafeArchive
VARIABLE s
vars == <<s>>
Init == s=[g |-> 0, paused |-> FALSE, diagnostic |-> FALSE, baseline |-> TRUE,
  bg |-> 0, op |-> 1, sent |-> FALSE, frozen |-> 0, expected |-> 0,
  archive |-> {}, completed |-> {}, requests |-> [i \in 1..3 |-> [present |-> FALSE, value |-> 0, rev |-> 0]],
  qrev |-> 0, frozenRev |-> 0, remote |-> 0, local |-> 0, queue |-> TRUE,
  scan |-> TRUE, otherScan |-> TRUE, unknownClear |-> TRUE,
  phase |-> "idle", runG |-> 0, preview |-> FALSE, pg |-> 0, pr |-> 0, pl |-> 0,
  choice |-> "none", accepted |-> {}, losses |-> 0,
  storageFailed |-> FALSE, recoveryStage |-> 0, reconfirmedAfterStorageFailure |-> FALSE, storageRecoveryWitness |-> FALSE,
  readEvents |-> {}, commitEvents |-> {}, ackEvents |-> {},
  staleRefused |-> FALSE, seen |-> {}]
Pause == /\ ~s.paused /\ s.g<4
         /\ s'=[s EXCEPT !.g=@+1, !.paused=TRUE, !.seen=@ \cup {"pause"}]
Resume == /\ s.paused /\ ~s.diagnostic /\ s.phase="idle"
          /\ s'=[s EXCEPT !.paused=FALSE, !.seen=@ \cup {"resume"}]
Preview == /\ s.paused /\ s.phase="idle"
           /\ s'=[s EXCEPT !.preview=TRUE, !.pg=s.g, !.pr=s.remote, !.pl=s.local,
              !.choice="none", !.staleRefused=FALSE,
              !.recoveryStage=IF s.recoveryStage=1 THEN 2 ELSE @,
              !.seen=@ \cup {"preview"}]
RecoveryPreview == /\ s.recoveryStage=1 /\ Preview
PreparePreview == Preview
Choose(c) == /\ s.preview /\ s.choice="none"
             /\ s'=[s EXCEPT !.choice=c,
                !.recoveryStage=IF s.recoveryStage=2 THEN 3 ELSE @,
                !.seen=@ \cup {"choose"}]
RecoveryChoose == /\ s.recoveryStage=2 /\ (\E c \in {"local","remote"}: Choose(c))
ReadValid == s.pg=s.g /\ s.pr=s.remote /\ s.pl=s.local /\ s.choice#"none"
ConfirmRead == /\ s.preview /\ s.choice#"none" /\ s.phase="idle" /\ s.g<4 /\ s.op<3
               /\ (ReadValid \/ ~SafePreview)
               /\ s'=[s EXCEPT !.phase="apply", !.readEvents=@ \cup
                  {[g |-> s.g, pg |-> s.pg, remote |-> s.remote, pr |-> s.pr, local |-> s.local, pl |-> s.pl]},
                  !.seen=@ \cup {"confirm-read"}]
StalePreview == /\ s.preview /\ s.phase="idle" /\ ~ReadValid
                /\ s'=[s EXCEPT !.preview=FALSE, !.seen=@ \cup {"stale-preview"}]
ApplyValid == s.paused /\ s.pg=s.g /\ s.pl=s.local
Confirm == /\ s.phase="apply" /\ (ApplyValid \/ ~SafePreview) /\ s.g<4 /\ s.op<3
           /\ s'=[s EXCEPT !.g=@+1, !.bg=s.g+1, !.op=@+1,
              !.archive=IF s.sent /\ SafeArchive THEN @ \cup {<<s.op,s.frozen,s.frozenRev>>} ELSE @, !.qrev=@+1,
              !.baseline=s.choice="local", !.queue=s.choice="local", !.sent=FALSE,
              !.expected=s.pr, !.local=IF s.choice="remote" THEN s.pr ELSE @,
              !.scan=FALSE, !.phase="storage", !.preview=FALSE,
              !.commitEvents=@ \cup {[g |-> s.g, pg |-> s.pg, local |-> s.local, pl |-> s.pl, paused |-> s.paused]},
              !.recoveryStage=IF s.recoveryStage=3 THEN 4 ELSE @,
              !.diagnostic=TRUE, !.staleRefused=FALSE, !.seen=@ \cup {"confirm"}]
RecoveryConfirm == /\ s.recoveryStage=3 /\ Confirm
RejectApply == /\ s.phase="apply" /\ ~ApplyValid
               /\ s'=[s EXCEPT !.phase="idle", !.preview=FALSE, !.seen=@ \cup {"reject-apply"}]
StorageFailure == /\ s.phase="storage" /\ ~s.storageFailed
                  /\ s'=[s EXCEPT !.phase="idle", !.storageFailed=TRUE, !.recoveryStage=1,
                     !.seen=@ \cup {"storage-failure"}]
StorageSuccess == /\ s.phase="storage"
                  /\ s'=[s EXCEPT !.phase="idle", !.paused=FALSE, !.diagnostic=FALSE,
                     !.reconfirmedAfterStorageFailure=@ \/ (s.recoveryStage=4),
                     !.recoveryStage=IF s.recoveryStage=4 THEN 5 ELSE @,
                     !.seen=@ \cup {"storage-success"}]
RecoveryStorageSuccess == /\ s.recoveryStage=4 /\ StorageSuccess
RecoveryCheckpoint == /\ s.storageFailed /\ s.reconfirmedAfterStorageFailure /\ s.recoveryStage=5
                     /\ ~s.storageRecoveryWitness
                     /\ s'=[s EXCEPT !.storageRecoveryWitness=TRUE, !.seen=@ \cup {"storage-recovery-checkpoint"}]
LocalEdit == /\ s.local=0 /\ s.phase \in {"idle","read","http","ack","apply"}
             /\ s'=[s EXCEPT !.local=1, !.queue=TRUE, !.qrev=@+1, !.seen=@ \cup {"local-edit"}]
RemoteEdit == /\ s.remote=0
              /\ s'=[s EXCEPT !.remote=1, !.seen=@ \cup {"remote-edit"}]
ReadBaseline == /\ s.baseline /\ ~s.paused /\ s.phase="idle" /\ s.g<4
                /\ s'=[s EXCEPT !.phase="read", !.runG=s.g, !.seen=@ \cup {"baseline-read"}]
RejectRead == /\ s.phase="read" /\ (s.runG#s.g \/ s.paused)
              /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"reject-read"}]
StaleBaseline == /\ s.phase="read" /\ s.bg#s.g /\ s.runG=s.g /\ ~s.paused /\ s.g<4
                 /\ s'=[s EXCEPT !.phase="idle", !.staleRefused=TRUE,
                    !.g=IF DiagnosticPause THEN @+1 ELSE @,
                    !.paused=IF DiagnosticPause THEN TRUE ELSE @,
                    !.diagnostic=IF DiagnosticPause THEN TRUE ELSE @,
                    !.seen=@ \cup {"stale-baseline"}]
Freeze == /\ s.phase="read" /\ s.bg=s.g /\ s.runG=s.g /\ ~s.paused
          /\ s'=[s EXCEPT !.sent=TRUE, !.frozen=IF s.sent THEN @ ELSE s.local,
             !.frozenRev=IF s.sent THEN @ ELSE s.qrev,
             !.requests[s.op]=IF s.sent THEN @ ELSE [present |-> TRUE, value |-> s.local, rev |-> s.qrev],
             !.phase="http", !.seen=@ \cup {"freeze"}]
Accept == /\ s.phase="http" /\ (s.op \in s.accepted \/ s.expected=s.remote)
          /\ s'=[s EXCEPT !.accepted=@ \cup {s.op}, !.phase="ack", !.seen=@ \cup {"accept"}]
Refuse == /\ s.phase="http" /\ s.op \notin s.accepted /\ s.expected#s.remote
          /\ s.bg=s.g /\ ~s.paused /\ s.g<4
          /\ s'=[s EXCEPT !.phase="idle", !.paused=TRUE, !.diagnostic=TRUE,
             !.g=@+1, !.seen=@ \cup {"remote-refusal"}]
RejectResponse == /\ s.phase="http" /\ (s.bg#s.g \/ s.paused)
                  /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"reject-response"}]
Lose == /\ s.phase="ack" /\ s.losses=0
        /\ s'=[s EXCEPT !.phase="idle", !.losses=1, !.seen=@ \cup {"lost"}]
AckValid == s.bg=s.g /\ ~s.paused
Ack == /\ s.phase="ack" /\ (AckValid \/ ~SafeAck)
       /\ s'=[s EXCEPT !.baseline=FALSE, !.queue=IF ~SafeAck \/ s.qrev=s.frozenRev THEN FALSE ELSE @,
          !.completed=@ \cup {s.op}, !.sent=FALSE,
          !.ackEvents=@ \cup {[g |-> s.g, bg |-> s.bg, paused |-> s.paused, accepted |-> s.op \in s.accepted,
            removed |-> s.queue /\ (~SafeAck \/ s.qrev=s.frozenRev), qrev |-> s.qrev, sentRev |-> s.frozenRev]},
          !.phase="idle", !.seen=@ \cup {"ack"}]
RejectAck == /\ s.phase="ack" /\ ~AckValid
             /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"reject-ack"}]
Done == /\ s.phase="idle" /\ UNCHANGED s
Next == Pause \/ Resume \/ PreparePreview \/ RecoveryPreview
        \/ (\E c \in {"local","remote"}: Choose(c)) \/ RecoveryChoose
        \/ ConfirmRead \/ StalePreview \/ Confirm \/ RecoveryConfirm \/ RejectApply
        \/ StorageFailure \/ StorageSuccess \/ RecoveryStorageSuccess \/ RecoveryCheckpoint
        \/ LocalEdit \/ RemoteEdit \/ ReadBaseline \/ RejectRead \/ StaleBaseline \/ Freeze
        \/ Accept \/ Refuse \/ RejectResponse \/ Lose \/ Ack \/ RejectAck \/ Done
Spec == Init /\ [][Next]_vars
InvRecoverableRefusal == s.staleRefused => s.paused /\ s.diagnostic
InvUnrelatedObligations == s.otherScan /\ s.unknownClear
InvPreviewSafety == /\ \A e \in s.readEvents: e.g=e.pg /\ e.remote=e.pr /\ e.local=e.pl
                    /\ \A e \in s.commitEvents: e.g=e.pg /\ e.local=e.pl /\ e.paused
InvAckSafety == \A e \in s.ackEvents: e.g=e.bg /\ ~e.paused /\ e.accepted /\ (e.removed => e.qrev=e.sentRev)
InvFrozenRequest == s.sent => s.requests[s.op]=[present |-> TRUE, value |-> s.frozen, rev |-> s.frozenRev]
InvRequestEvidence == \A i \in 1..3: s.requests[i].present =>
  i \in s.completed \/ (s.op=i /\ s.sent) \/ <<i,s.requests[i].value,s.requests[i].rev>> \in s.archive
InvArchiveOnReplacement == \A i \in 1..3: i \in s.completed /\ i \notin s.accepted =>
  \E value \in {0,1}: \E rev \in 0..5: <<i,value,rev>> \in s.archive
InvStorageRecoveryWitness == s.storageRecoveryWitness => s.reconfirmedAfterStorageFailure /\ s.storageFailed /\ s.recoveryStage=5
InvBounded == s.g \in 0..4 /\ s.bg \in 0..4 /\ s.op \in 1..3
====
