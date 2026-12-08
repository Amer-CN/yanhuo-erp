---- MODULE SessionClosePatchConcurrency ----
\* Two accepted patch operations on one already-closed session; no undo, void,
\* reopening, remote merge or best-effort secondary snapshot refresh in this domain.
\* Each atomic action maps to addPatchedRecord's shared-store rw transaction.
EXTENDS Naturals, FiniteSets
CONSTANTS PatchIds, Atomic
ASSUME Cardinality(PatchIds) = 2
VARIABLES persisted, summary, patchedCount, phase, snapshotCount, snapshotPatches
vars == <<persisted, summary, patchedCount, phase, snapshotCount, snapshotPatches>>
Actors == {"a1", "a2"}
Init == /\ persisted = {} /\ summary = {} /\ patchedCount = 0
       /\ phase = [a \in Actors |-> "idle"]
       /\ snapshotCount = [a \in Actors |-> 0]
       /\ snapshotPatches = [a \in Actors |-> {}]
Read(a) == /\ ~Atomic /\ phase[a] = "idle" /\ persisted # PatchIds
        /\ phase' = [phase EXCEPT ![a] = "read"]
        /\ snapshotCount' = [snapshotCount EXCEPT ![a] = patchedCount]
        /\ snapshotPatches' = [snapshotPatches EXCEPT ![a] = persisted]
        /\ UNCHANGED <<persisted, summary, patchedCount>>
Commit(a,p) == /\ ~Atomic /\ phase[a] = "read" /\ p \in PatchIds \ persisted
           /\ persisted' = persisted \cup {p}
           /\ summary' = snapshotPatches[a] \cup {p}
           /\ patchedCount' = snapshotCount[a] + 1
           /\ phase' = [phase EXCEPT ![a] = "idle"]
           /\ UNCHANGED <<snapshotCount, snapshotPatches>>
AtomicPatch(a,p) == /\ Atomic /\ phase[a] = "idle" /\ p \in PatchIds \ persisted
                /\ persisted' = persisted \cup {p} /\ summary' = persisted \cup {p}
                /\ patchedCount' = patchedCount + 1 /\ phase' = phase
                /\ UNCHANGED <<snapshotCount, snapshotPatches>>
Next == (\E a \in Actors : Read(a)) \/ (\E a \in Actors, p \in PatchIds : Commit(a,p))
     \/ (\E a \in Actors, p \in PatchIds : AtomicPatch(a,p))
     \/ (persisted = PatchIds /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
InvPatchRowsRepresented == summary = persisted
InvLifetimeCount == patchedCount = Cardinality(persisted)
====
