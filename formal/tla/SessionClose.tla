---- MODULE SessionClose ----
\* Domain: one session, ordinary insert-only sales and close, followed by patches.
\* CloseAtomic/AddOrder map to overlapping repo rw transactions after Task 2a.
\* Patch actions here are sequential abstractions only: independent stale readers
\* and no-lost-increment claims are checked by SessionClosePatchConcurrency.
\* Secondary best-effort summary repairs, void, undo, merge and reopen are excluded.
EXTENDS Naturals, FiniteSets
CONSTANTS Orders, PatchIds, Atomic
ASSUME Orders # {} /\ PatchIds # {}
VARIABLES status, orders, summaryOrders, snapshot, patches, summaryPatches, patchSnapshot, phase
vars == <<status, orders, summaryOrders, snapshot, patches, summaryPatches, patchSnapshot, phase>>
Init == /\ status = "open" /\ orders = {} /\ summaryOrders = {} /\ snapshot = {} /\ patches = {} /\ summaryPatches = {} /\ patchSnapshot = {} /\ phase = "idle"
AddOrder(o) == /\ status = "open" /\ o \in Orders \ orders /\ orders' = orders \cup {o} /\ UNCHANGED <<status, summaryOrders, snapshot, patches, summaryPatches, patchSnapshot, phase>>
CloseRead == /\ Atomic = FALSE /\ phase = "idle" /\ status = "open" /\ snapshot' = orders /\ phase' = "closing" /\ UNCHANGED <<status, orders, summaryOrders, patches, summaryPatches, patchSnapshot>>
CloseCommit == /\ Atomic = FALSE /\ phase = "closing" /\ status' = "closed" /\ summaryOrders' = snapshot /\ phase' = "idle" /\ UNCHANGED <<orders, snapshot, patches, summaryPatches, patchSnapshot>>
CloseAtomic == /\ Atomic = TRUE /\ phase = "idle" /\ status = "open" /\ status' = "closed" /\ summaryOrders' = orders /\ snapshot' = orders /\ phase' = "idle" /\ UNCHANGED <<orders, patches, summaryPatches, patchSnapshot>>
PatchRead == /\ Atomic = FALSE /\ phase = "idle" /\ status = "closed" /\ patches # PatchIds /\ patchSnapshot' = patches /\ phase' = "patching" /\ UNCHANGED <<status, orders, summaryOrders, snapshot, patches, summaryPatches>>
PatchCommit(p) == /\ Atomic = FALSE /\ phase = "patching" /\ p \in PatchIds \ patches /\ patches' = patches \cup {p} /\ summaryPatches' = patchSnapshot \cup {p} /\ phase' = "idle" /\ UNCHANGED <<status, orders, summaryOrders, snapshot, patchSnapshot>>
PatchAtomic(p) == /\ Atomic = TRUE /\ phase = "idle" /\ status = "closed" /\ p \in PatchIds \ patches /\ patches' = patches \cup {p} /\ summaryPatches' = patches \cup {p} /\ phase' = "idle" /\ UNCHANGED <<status, orders, summaryOrders, snapshot, patchSnapshot>>
Next == (\E o \in Orders : AddOrder(o)) \/ CloseRead \/ CloseCommit \/ CloseAtomic \/ PatchRead \/ (\E p \in PatchIds : PatchCommit(p)) \/ (\E p \in PatchIds : PatchAtomic(p)) \/ (status = "closed" /\ patches = PatchIds /\ phase = "idle" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
InvSummaryCoversOrders == status = "closed" => summaryOrders = orders
InvPatchedSane == summaryPatches \subseteq patches
====
