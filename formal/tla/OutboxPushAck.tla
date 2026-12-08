---- MODULE OutboxPushAck ----
\* One record, at most two atomic business writes, three HTTP attempts, one lost ACK.
\* Sequence number is never reused. Legacy identity is (absent revision, queuedAt, op).
EXTENDS Naturals, FiniteSets
CONSTANTS SafeAck, Legacy
VARIABLES business, queue, sent, accepted, phase, writes, attempts, losses, badRemoval, seen
vars == <<business, queue, sent, accepted, phase, writes, attempts, losses, badRemoval, seen>>
Empty == [present |-> FALSE, revision |-> 0, queuedAt |-> 0, op |-> "upsert", value |-> 0]
Row(n) == [present |-> TRUE, revision |-> IF Legacy THEN 0 ELSE n,
           queuedAt |-> 10+n, op |-> IF n=1 THEN "upsert" ELSE "delete", value |-> n]
Same(a,b) == IF b.revision # 0 THEN a.revision=b.revision
             ELSE a.revision=0 /\ a.queuedAt=b.queuedAt /\ a.op=b.op
Init == /\ business=0 /\ queue=Empty /\ sent=Empty /\ accepted={} /\ phase="idle"
        /\ writes=0 /\ attempts=0 /\ losses=0 /\ badRemoval=FALSE /\ seen={}
Enqueue == /\ writes=0 /\ business'=1 /\ queue'=Row(1) /\ writes'=1 /\ seen'=seen \cup {"enqueue"}
           /\ UNCHANGED <<sent,accepted,phase,attempts,losses,badRemoval>>
PushSnapshot == /\ phase="idle" /\ queue.present /\ attempts<3
                /\ sent'=queue /\ phase'="post" /\ attempts'=attempts+1 /\ seen'=seen \cup {"snapshot"}
                /\ UNCHANGED <<business,queue,accepted,writes,losses,badRemoval>>
PostSuccess == /\ phase="post" /\ accepted'=accepted \cup {sent.value} /\ phase'="ack"
               /\ seen'=seen \cup {"post"} /\ UNCHANGED <<business,queue,sent,writes,attempts,losses,badRemoval>>
LocalRewrite == /\ writes=1 /\ queue.present /\ phase \in {"post","ack"}
                /\ business'=2 /\ queue'=Row(2) /\ writes'=2 /\ seen'=seen \cup {"rewrite"}
                /\ UNCHANGED <<sent,accepted,phase,attempts,losses,badRemoval>>
LostAck == /\ phase="ack" /\ losses=0 /\ phase'="retry" /\ losses'=1 /\ seen'=seen \cup {"lost"}
           /\ UNCHANGED <<business,queue,sent,accepted,writes,attempts,badRemoval>>
Retry == /\ phase="retry" /\ phase'="idle" /\ seen'=seen \cup {"retry"}
         /\ UNCHANGED <<business,queue,sent,accepted,writes,attempts,losses,badRemoval>>
Ack == /\ phase="ack"
       /\ LET remove == queue.present /\ (IF SafeAck THEN Same(queue,sent) ELSE TRUE) IN
          /\ queue'=IF remove THEN [queue EXCEPT !.present=FALSE] ELSE queue
          /\ badRemoval'=(badRemoval \/ (remove /\ ~Same(queue,sent)))
       /\ phase'="idle" /\ seen'=seen \cup {IF Same(queue,sent) THEN "ack-delete" ELSE "ack-preserve"}
       /\ UNCHANGED <<business,sent,accepted,writes,attempts,losses>>
Done == /\ phase="idle" /\ (~queue.present \/ attempts=3) /\ UNCHANGED vars
Next == Enqueue \/ PushSnapshot \/ PostSuccess \/ LocalRewrite \/ LostAck \/ Retry \/ Ack \/ Done
Spec == Init /\ [][Next]_vars
InvAckRevisionSafe == ~badRemoval
InvAtomicBusinessQueue == queue.present => queue.value=business
InvSnapshotAccepted == phase="ack" => sent.value \in accepted
InvFiniteUniqueWrites == writes \in 0..2 /\ attempts \in 0..3 /\ losses \in 0..1
====
