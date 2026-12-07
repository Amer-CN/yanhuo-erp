---- MODULE Reconnect ----
\* Start at a confirmed baseline (generation normalized to zero). One later
\* pause/reconfirm fits 0..2. Remote/local versions represent snapshot fingerprints.
\* Network can accept before pause; local fencing cannot undo that acceptance.
EXTENDS Naturals, FiniteSets
CONSTANT DiagnosticPause
VARIABLE s
vars == <<s>>
Init == s=[g |-> 0, paused |-> FALSE, diagnostic |-> FALSE, baseline |-> TRUE,
  bg |-> 0, op |-> 1, sent |-> FALSE, frozen |-> 0, expected |-> 0,
  archive |-> {}, remote |-> 0, local |-> 0, queue |-> TRUE,
  scan |-> TRUE, otherScan |-> TRUE, unknownClear |-> TRUE,
  phase |-> "idle", preview |-> FALSE, pg |-> 0, pr |-> 0, pl |-> 0,
  choice |-> "none", accepted |-> {}, completed |-> {}, requests |-> [i \in 1..2 |-> 2], losses |-> 0,
  badPreview |-> FALSE, badAck |-> FALSE,
  staleRefused |-> FALSE, seen |-> {}]
Pause == /\ ~s.paused /\ s.g<2
         /\ s'=[s EXCEPT !.g=@+1, !.paused=TRUE, !.seen=@ \cup {"pause"}]
Resume == /\ s.paused /\ ~s.diagnostic /\ s.phase="idle"
          /\ s'=[s EXCEPT !.paused=FALSE, !.seen=@ \cup {"resume"}]
PreparePreview == /\ s.paused /\ s.phase="idle" /\ s.g<2
                  /\ s'=[s EXCEPT !.preview=TRUE, !.pg=s.g, !.pr=s.remote, !.pl=s.local,
                     !.choice="none", !.staleRefused=FALSE, !.seen=@ \cup {"preview"}]
Choose(c) == /\ s.preview /\ s.choice="none"
             /\ s'=[s EXCEPT !.choice=c, !.seen=@ \cup {"choose"}]
ConfirmRead == /\ s.preview /\ s.choice#"none" /\ s.phase="idle"
               /\ s.pg=s.g /\ s.pr=s.remote /\ s.pl=s.local
               /\ s'=[s EXCEPT !.phase="apply", !.seen=@ \cup {"confirm-read"}]
StalePreview == /\ s.preview /\ s.phase="idle" /\ (s.pg#s.g \/ s.pr#s.remote \/ s.pl#s.local)
                /\ s'=[s EXCEPT !.preview=FALSE, !.seen=@ \cup {"stale-preview"}]
Confirm == /\ s.phase="apply" /\ s.paused /\ s.pg=s.g /\ s.pl=s.local /\ s.g<2 /\ s.op<2
           /\ s'=[s EXCEPT !.g=@+1, !.bg=s.g+1, !.op=@+1,
              !.archive=IF s.sent THEN @ \cup {<<s.op,s.frozen>>} ELSE @,
              !.completed=IF s.sent /\ s.op \notin s.accepted THEN @ ELSE @ \cup {s.op}, !.baseline=s.choice="local", !.queue=s.choice="local", !.sent=FALSE,
              !.expected=s.pr, !.local=IF s.choice="remote" THEN s.pr ELSE @,
              !.scan=FALSE, !.phase="storage", !.preview=FALSE,
              !.diagnostic=TRUE, !.staleRefused=FALSE, !.seen=@ \cup {"confirm"}]
RejectApply == /\ s.phase="apply" /\ (s.pg#s.g \/ s.pl#s.local)
               /\ s'=[s EXCEPT !.phase="idle", !.preview=FALSE, !.seen=@ \cup {"reject-apply"}]
StorageFailure == /\ s.phase="storage"
                  /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"storage-failure"}]
StorageSuccess == /\ s.phase="storage"
                  /\ s'=[s EXCEPT !.phase="idle", !.paused=FALSE, !.diagnostic=FALSE,
                     !.seen=@ \cup {"storage-success"}]
LocalEdit == /\ s.local=0 /\ s.phase \in {"idle","read","http","ack","apply"}
             /\ s'=[s EXCEPT !.local=1, !.queue=TRUE, !.seen=@ \cup {"local-edit"}]
RemoteEdit == /\ s.remote=0
              /\ s'=[s EXCEPT !.remote=1, !.seen=@ \cup {"remote-edit"}]
ReadBaseline == /\ s.baseline /\ ~s.paused /\ s.phase="idle"
                /\ s'=[s EXCEPT !.phase="read", !.seen=@ \cup {"baseline-read"}]
StaleBaseline == /\ s.phase="read" /\ s.bg#s.g
                 /\ s'=[s EXCEPT !.phase="idle", !.staleRefused=TRUE,
                    !.paused=IF DiagnosticPause THEN TRUE ELSE @,
                    !.diagnostic=IF DiagnosticPause THEN TRUE ELSE @,
                    !.seen=@ \cup {"stale-baseline"}]
Freeze == /\ s.phase="read" /\ s.bg=s.g /\ ~s.paused
          /\ s'=[s EXCEPT !.sent=TRUE, !.frozen=IF s.sent THEN @ ELSE s.local,
             !.phase="http", !.seen=@ \cup {"freeze"}]
InvalidatedRead == /\ s.phase="read" /\ s.bg=s.g /\ s.paused
                   /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"reject-read"}]
Accept == /\ s.phase="http" /\ (s.op \in s.accepted \/ s.expected=s.remote)
          /\ s'=[s EXCEPT !.accepted=@ \cup {s.op}, !.phase="ack", !.seen=@ \cup {"accept"}]
Refuse == /\ s.phase="http" /\ s.op \notin s.accepted /\ s.expected#s.remote
          /\ s'=[s EXCEPT !.phase="idle", !.paused=TRUE, !.diagnostic=TRUE,
             !.g=IF s.g<2 THEN @+1 ELSE @, !.seen=@ \cup {"remote-refusal"}]
Lose == /\ s.phase="ack" /\ s.losses=0
        /\ s'=[s EXCEPT !.phase="idle", !.losses=1, !.seen=@ \cup {"lost"}]
Ack == /\ s.phase="ack" /\ s.bg=s.g /\ ~s.paused
       /\ s'=[s EXCEPT !.baseline=FALSE, !.queue=IF s.local=s.frozen THEN FALSE ELSE @,
          !.phase="idle", !.seen=@ \cup {"ack"}]
RejectAck == /\ s.phase="ack" /\ (s.bg#s.g \/ s.paused)
             /\ s'=[s EXCEPT !.phase="idle", !.seen=@ \cup {"reject-ack"}]
Done == /\ s.phase="idle" /\ UNCHANGED s
Next == Pause \/ Resume \/ PreparePreview \/ (\E c \in {"local","remote"}: Choose(c))
        \/ ConfirmRead \/ StalePreview \/ Confirm \/ RejectApply \/ StorageFailure \/ StorageSuccess
        \/ LocalEdit \/ RemoteEdit \/ ReadBaseline \/ StaleBaseline \/ Freeze \/ InvalidatedRead
        \/ Accept \/ Refuse \/ Lose \/ Ack \/ RejectAck \/ Done
Spec == Init /\ [][Next]_vars
InvRecoverableRefusal == s.staleRefused => s.paused /\ s.diagnostic
InvUnrelatedObligations == s.otherScan /\ s.unknownClear
InvPreviewSafety == ~s.badPreview /\ ~s.badAck
InvBounded == s.g \in 0..2 /\ s.bg \in 0..2 /\ s.op \in 1..2
====
