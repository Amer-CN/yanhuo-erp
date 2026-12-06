---- MODULE PullReplay ----
EXTENDS Naturals, FiniteSets
CONSTANTS Fixed
Rows == 1..3
VARIABLES requestCursor, watermark, scanned, applied, pending, invalid, replayCursor, replayDate, phase
vars == <<requestCursor, watermark, scanned, applied, pending, invalid, replayCursor, replayDate, phase>>
Init == /\ requestCursor = 0 /\ watermark = 5 /\ scanned = {} /\ applied = {} /\ pending = {} /\ invalid = {}
        /\ replayCursor = 0 /\ replayDate = FALSE /\ phase = "incremental"
PullPage == /\ phase = "incremental" /\ (\E r \in Rows : r > requestCursor)
            /\ LET page == {r \in Rows : r > requestCursor /\ r <= requestCursor + 2} IN
               scanned' = scanned \cup page
            /\ requestCursor' = IF Fixed THEN requestCursor + 2 ELSE watermark
            /\ UNCHANGED <<watermark, applied, pending, invalid, replayCursor, replayDate, phase>>
Apply == /\ phase = "incremental" /\ (scanned \ applied) # {}
         /\ applied' = applied \cup (scanned \ (pending \cup invalid))
         /\ UNCHANGED <<requestCursor, watermark, scanned, pending, invalid, replayCursor, replayDate, phase>>
AdvanceCursor == /\ phase = "incremental" /\ watermark' = IF Cardinality(scanned) > watermark THEN Cardinality(scanned) ELSE watermark
                 /\ UNCHANGED <<requestCursor, scanned, applied, pending, invalid, replayCursor, replayDate, phase>>
ReplayStart == /\ phase = "incremental" /\ replayCursor = 0 /\ replayCursor' = 1 /\ phase' = "replay"
              /\ UNCHANGED <<requestCursor, watermark, scanned, applied, pending, invalid, replayDate>>
ReplayResume == /\ phase = "replay" /\ replayCursor < 3 /\ replayCursor' = replayCursor + 1
               /\ replayDate' = (replayCursor = 2)
               /\ UNCHANGED <<requestCursor, watermark, scanned, applied, pending, invalid, phase>>
Next == PullPage \/ Apply \/ AdvanceCursor \/ ReplayStart \/ ReplayResume \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
InvWatermarkMonotone == watermark >= 5
InvAppliedScanned == applied \subseteq scanned
InvNoSkippedUnobligated == (Rows \ scanned) = {} \/ requestCursor < 5 \/ Fixed
====
