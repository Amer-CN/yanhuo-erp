---- MODULE OutboxPushAck ----
EXTENDS Naturals
CONSTANTS Revisions, Payloads, Atomic
ASSUME Revisions # {} /\ Payloads # {}
VARIABLES queued, currentRevision, businessValue, sentRevision, sentValue, remoteValue, acked, rewrites
vars == <<queued, currentRevision, businessValue, sentRevision, sentValue, remoteValue, acked, rewrites>>
Init == /\ queued = TRUE /\ currentRevision = "r0" /\ businessValue = "v0"
        /\ sentRevision = "none" /\ sentValue = "none" /\ remoteValue = "none" /\ acked = FALSE /\ rewrites = 0
Enqueue == /\ ~queued /\ queued' = TRUE /\ currentRevision' = "r0" /\ businessValue' = "v0"
           /\ UNCHANGED <<sentRevision, sentValue, remoteValue, acked, rewrites>>
PushSnapshot == /\ queued /\ sentRevision = "none" /\ sentRevision' = currentRevision
                /\ sentValue' = businessValue /\ UNCHANGED <<queued, currentRevision, businessValue, remoteValue, acked, rewrites>>
PostSuccess == /\ sentRevision # "none" /\ remoteValue' = sentValue
               /\ UNCHANGED <<queued, currentRevision, businessValue, sentRevision, sentValue, acked, rewrites>>
LocalRewrite == /\ queued /\ rewrites = 0 /\ currentRevision = "r0" /\ rewrites' = 1
                /\ currentRevision' = "r1" /\ businessValue' = "v1"
                /\ UNCHANGED <<queued, sentRevision, sentValue, remoteValue, acked>>
Ack == /\ sentRevision # "none" /\ acked' = TRUE
      /\ ((currentRevision = sentRevision /\ queued' = FALSE) \/ (currentRevision # sentRevision /\ queued' = queued))
      /\ UNCHANGED <<currentRevision, businessValue, sentRevision, sentValue, remoteValue, rewrites>>
Next == Enqueue \/ PushSnapshot \/ PostSuccess \/ LocalRewrite \/ Ack
Spec == Init /\ [][Next]_vars
InvAckRevisionSafe == acked /\ currentRevision # sentRevision => queued
InvBusinessQueueAtomic == queued => currentRevision = "r0" \/ currentRevision = "r1"
InvOneRewrite == rewrites \in 0..1
====
