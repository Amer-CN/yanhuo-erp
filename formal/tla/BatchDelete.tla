---- MODULE BatchDelete ----
EXTENDS Naturals
CONSTANTS Qty, Atomic
ASSUME Qty > 0
VARIABLES sold, deleted, checkRemain, phase
vars == <<sold, deleted, checkRemain, phase>>
Init == /\ sold = 0 /\ deleted = FALSE /\ checkRemain = Qty /\ phase = "idle"
Sell == /\ deleted = FALSE /\ sold < Qty /\ sold' = sold + 1 /\ UNCHANGED <<deleted, checkRemain, phase>>
DeleteCheck == /\ Atomic = FALSE /\ phase = "idle" /\ deleted = FALSE /\ checkRemain' = Qty - sold /\ phase' = "checking" /\ UNCHANGED <<sold, deleted>>
DeleteCommit == /\ Atomic = FALSE /\ phase = "checking" /\ checkRemain = Qty /\ deleted' = TRUE /\ phase' = "idle" /\ UNCHANGED <<sold, checkRemain>>
DeleteAtomic == /\ Atomic = TRUE /\ phase = "idle" /\ deleted = FALSE /\ Qty - sold = Qty /\ deleted' = TRUE /\ phase' = "idle" /\ UNCHANGED <<sold, checkRemain>>
Next == Sell \/ DeleteCheck \/ DeleteCommit \/ DeleteAtomic \/ ((deleted \/ sold = Qty) /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
InvDeletedNeverSold == deleted => sold = 0
====
