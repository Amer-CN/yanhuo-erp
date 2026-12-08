------------------ MODULE InventoryFifoUndoConcurrency ------------------
EXTENDS Integers, FiniteSets
\* Transaction abstraction only: actual source interposition/rollback tests link
\* atomic actions to repo undo. Patch authorization remains a caller capability.
VARIABLES persisted, count, done
vars == <<persisted, count, done>>
Init == /\ persisted = {1,2} /\ count = 2 /\ done = {}
AddPatch == /\ "add" \notin done
            /\ persisted' = persisted \cup {3} /\ count' = count + 1
            /\ done' = done \cup {"add"}
UndoFirst == /\ "undo1" \notin done /\ 1 \in persisted
             /\ persisted' = persisted \ {1} /\ count' = count - 1
             /\ done' = done \cup {"undo1"}
UndoSecond == /\ "undo2" \notin done /\ 2 \in persisted
              /\ persisted' = persisted \ {2} /\ count' = count - 1
              /\ done' = done \cup {"undo2"}
Complete == /\ done = {"add", "undo1", "undo2"} /\ UNCHANGED vars
Next == AddPatch \/ UndoFirst \/ UndoSecond \/ Complete
Spec == Init /\ [][Next]_vars
InvCount == count = Cardinality(persisted)
InvRetained == ("add" \in done => 3 \in persisted)
              /\ ("undo1" \in done => 1 \notin persisted)
              /\ ("undo2" \in done => 2 \notin persisted)
TypeOK == /\ persisted \subseteq {1,2,3} /\ count \in 0..3
          /\ done \subseteq {"add", "undo1", "undo2"}
=============================================================================
