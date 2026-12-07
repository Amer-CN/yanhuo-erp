---- MODULE ClearDrop ----
\* Marker probe after v1/same-epoch negotiation, without a reconnect baseline.
\* One mark, two tombstone pages, one page/round, bounded single failures per site.
\* DropCommit is one IDB transaction: queue deletion + replay obligation commit/rollback together.
EXTENDS Naturals, FiniteSets
CONSTANTS Strategy, ZeroStart
Rows == {"old", "late-old", "equal", "new"}
Old == {"old", "late-old"}
VARIABLES queue, business, applied, obligation, durableCursor, scan, localCursor, localId,
          mirror, runClear, phase, failures, attempts, accepted, notified, seen
vars == <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,
          mirror,runClear,phase,failures,attempts,accepted,notified,seen>>
Init == /\ queue=Rows /\ business=Rows /\ applied={} /\ obligation=FALSE /\ durableCursor=0 /\ scan=0
        /\ localCursor=IF ZeroStart THEN 0 ELSE 9
        /\ localId=9 /\ mirror=FALSE /\ runClear=FALSE /\ phase="probe"
        /\ failures={} /\ attempts={} /\ accepted={} /\ notified={} /\ seen={}
Probe == /\ phase="probe" /\ queue#{} /\ runClear'=TRUE
         /\ phase'=IF Strategy="publish-first" THEN "early" ELSE "drop"
         /\ seen'=seen \cup {"Probe"}
         /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,failures,attempts,accepted,notified>>
PublishEarly == /\ phase="early" /\ mirror'=TRUE /\ localCursor'=0 /\ phase'="drop"
                /\ seen'=seen \cup {"PublishEarly"}
                /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localId,runClear,failures,attempts,accepted,notified>>
DropFail == /\ phase="drop" /\ "drop" \notin failures /\ failures'=failures \cup {"drop"}
            /\ phase'="retry-drop" /\ seen'=seen \cup {"DropFail"}
            /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
RetryDrop == /\ phase="retry-drop" /\ phase'=IF mirror /\ ~obligation THEN "push" ELSE "drop"
             /\ seen'=seen \cup {"RetryDrop"}
             /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,failures,attempts,accepted,notified>>
DropCommit == /\ phase="drop" /\ queue'=queue \ Old /\ obligation'=(Strategy="durable")
              /\ durableCursor'=0 /\ scan'=0 /\ phase'="cursor" /\ seen'=seen \cup {"DropCommit"}
              /\ UNCHANGED <<business,applied,localCursor,localId,mirror,runClear,failures,attempts,accepted,notified>>
CursorWriteFail == /\ phase="cursor" /\ "cursor" \notin failures /\ failures'=failures \cup {"cursor"}
                   /\ phase'="restart" /\ seen'=seen \cup {"CursorWriteFail"}
                   /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
CursorResetSuccess == /\ phase="cursor" /\ localCursor'=durableCursor /\ phase'="id"
                      /\ seen'=seen \cup {"CursorResetSuccess"}
                      /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localId,mirror,runClear,failures,attempts,accepted,notified>>
IdWriteFail == /\ phase="id" /\ "id" \notin failures /\ failures'=failures \cup {"id"}
              /\ phase'="restart" /\ seen'=seen \cup {"IdWriteFail"}
              /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
IdResetSuccess == /\ phase="id" /\ localId'=durableCursor /\ phase'="mirror" /\ seen'=seen \cup {"IdResetSuccess"}
                  /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,mirror,runClear,failures,attempts,accepted,notified>>
MirrorWriteFail == /\ phase="mirror" /\ "mirror" \notin failures /\ failures'=failures \cup {"mirror"}
                   /\ phase'="restart" /\ seen'=seen \cup {"MirrorWriteFail"}
                   /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
MirrorWriteSuccess == /\ phase="mirror" /\ mirror'=TRUE /\ phase'="push" /\ seen'=seen \cup {"MirrorWriteSuccess"}
                      /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,runClear,failures,attempts,accepted,notified>>
Restart == /\ phase="restart" /\ runClear'=(obligation \/ ~mirror)
           /\ phase'=(IF obligation THEN "cursor" ELSE IF mirror THEN "push" ELSE "drop")
           /\ scan'=(IF obligation THEN durableCursor ELSE scan) /\ seen'=seen \cup {"Restart"}
           /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,localCursor,localId,mirror,failures,attempts,accepted,notified>>
Push == /\ phase="push" /\ attempts'=attempts \cup queue /\ accepted'=accepted \cup queue /\ queue'={}
        /\ phase'="scan" /\ seen'=seen \cup {"Push"}
        /\ UNCHANGED <<business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,failures,notified>>
ReplayPage == /\ phase="scan" /\ scan=0 /\ business'=business \ {"old"} /\ applied'=applied \cup {"old"}
              /\ notified'=IF runClear THEN notified ELSE notified \cup {"old"}
              /\ scan'=1 /\ phase'="checkpoint" /\ seen'=seen \cup {"ReplayPage"}
              /\ UNCHANGED <<queue,obligation,durableCursor,localCursor,localId,mirror,runClear,failures,attempts,accepted>>
CheckpointFail == /\ phase="checkpoint" /\ "checkpoint" \notin failures
                  /\ failures'=failures \cup {"checkpoint"} /\ phase'="restart" /\ seen'=seen \cup {"CheckpointFail"}
                  /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
ReplayContinue == /\ phase="checkpoint" /\ durableCursor'=scan /\ phase'="restart"
                  /\ seen'=seen \cup {"ReplayContinue"}
                  /\ UNCHANGED <<queue,business,applied,obligation,scan,localCursor,localId,mirror,runClear,failures,attempts,accepted,notified>>
ReplayComplete == /\ phase="scan" /\ scan=1 /\ business'=business \ {"late-old"} /\ applied'=applied \cup {"late-old"}
                  /\ notified'=IF runClear THEN notified ELSE notified \cup {"late-old"}
                  /\ scan'=2 /\ phase'="complete" /\ seen'=seen \cup {"ReplayComplete"}
                  /\ UNCHANGED <<queue,obligation,durableCursor,localCursor,localId,mirror,runClear,failures,attempts,accepted>>
CompletionFail == /\ phase="complete" /\ "complete" \notin failures
                  /\ failures'=failures \cup {"complete"} /\ phase'="restart" /\ seen'=seen \cup {"CompletionFail"}
                  /\ UNCHANGED <<queue,business,applied,obligation,durableCursor,scan,localCursor,localId,mirror,runClear,attempts,accepted,notified>>
Finish == /\ phase="complete" /\ obligation'=FALSE /\ phase'="done" /\ seen'=seen \cup {"Finish"}
          /\ UNCHANGED <<queue,business,applied,durableCursor,scan,localCursor,localId,mirror,runClear,failures,attempts,accepted,notified>>
CompleteStutter == /\ phase="done" /\ UNCHANGED vars
Next == Probe \/ PublishEarly \/ DropFail \/ RetryDrop \/ DropCommit \/ CursorWriteFail \/ CursorResetSuccess
        \/ IdWriteFail \/ IdResetSuccess \/ MirrorWriteFail \/ MirrorWriteSuccess \/ Restart \/ Push \/ ReplayPage
        \/ CheckpointFail \/ ReplayContinue \/ ReplayComplete \/ CompletionFail \/ Finish \/ CompleteStutter
Spec == Init /\ [][Next]_vars
InvNoPreclearPush == attempts \cap Old = {}
InvClearProvenance == notified={}
InvSameMsProtected == {"equal","new"} \subseteq (queue \cup accepted)
InvBusinessNotDropped == business = Rows \ applied
InvObligationUntilComplete == phase="done" => applied=Old
====
