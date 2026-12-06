---- MODULE ExhaustedPatch ----
EXTENDS SessionClose
InitExhausted == /\ status = "closed" /\ orders = {} /\ summaryOrders = {} /\ snapshot = {} /\ patches = PatchIds /\ summaryPatches = PatchIds /\ patchSnapshot = {} /\ phase = "idle"
\* Regression reproducer: the old PatchRead entered patching with no ID left.
PatchReadLegacy == /\ phase = "idle" /\ status = "closed" /\ patchSnapshot' = patches /\ phase' = "patching" /\ UNCHANGED <<status, orders, summaryOrders, snapshot, patches, summaryPatches>>
Terminal == status = "closed" /\ patches = PatchIds /\ phase = "idle" /\ UNCHANGED vars
NextLegacy == PatchReadLegacy \/ (\E p \in PatchIds : PatchCommit(p)) \/ Terminal
NextGuarded == PatchRead \/ (\E p \in PatchIds : PatchCommit(p)) \/ Terminal
LegacySpec == InitExhausted /\ [][NextLegacy]_vars
GuardedSpec == InitExhausted /\ [][NextGuarded]_vars
====
