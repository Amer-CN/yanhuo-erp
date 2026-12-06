---- MODULE ClearDrop ----
EXTENDS Naturals
CONSTANTS Fixed
VARIABLES queuedOld, sameMillisecond, mirrorApplied, cursor, failedOnce, published, dropped, phase
vars == <<queuedOld, sameMillisecond, mirrorApplied, cursor, failedOnce, published, dropped, phase>>
Init == /\ queuedOld = TRUE /\ sameMillisecond = TRUE /\ mirrorApplied = FALSE /\ cursor = "high"
        /\ failedOnce = FALSE /\ published = FALSE /\ dropped = FALSE /\ phase = "ready"
MarkFirst == /\ ~Fixed /\ phase = "ready" /\ mirrorApplied' = TRUE /\ cursor' = "zero"
             /\ published' = TRUE /\ phase' = "drop-pending"
             /\ UNCHANGED <<queuedOld, sameMillisecond, failedOnce, dropped>>
DropFail == /\ phase = "drop-pending" /\ ~failedOnce /\ failedOnce' = TRUE
            /\ phase' = "retry" /\ UNCHANGED <<queuedOld, sameMillisecond, mirrorApplied, cursor, published, dropped>>
RetryDrop == /\ phase = "retry" /\ queuedOld' = FALSE /\ dropped' = TRUE /\ phase' = "ready"
             /\ UNCHANGED <<sameMillisecond, mirrorApplied, cursor, failedOnce, published>>
DropFirst == /\ Fixed /\ phase = "ready" /\ queuedOld' = FALSE /\ dropped' = TRUE
             /\ phase' = "publish" /\ UNCHANGED <<sameMillisecond, mirrorApplied, cursor, failedOnce, published>>
Publish == /\ Fixed /\ phase = "publish" /\ cursor' = "zero" /\ mirrorApplied' = TRUE
           /\ published' = TRUE /\ phase' = "ready"
           /\ UNCHANGED <<queuedOld, sameMillisecond, failedOnce, dropped>>
PushOld == /\ published /\ queuedOld /\ queuedOld' = FALSE /\ phase' = "pushed"
           /\ UNCHANGED <<sameMillisecond, mirrorApplied, cursor, failedOnce, published, dropped>>
Next == MarkFirst \/ DropFail \/ RetryDrop \/ DropFirst \/ Publish \/ PushOld
Spec == Init /\ [][Next]_vars
InvNoPreclearPush == published /\ queuedOld => FALSE
InvSameMsProtected == sameMillisecond
====
