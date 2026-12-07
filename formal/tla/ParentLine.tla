---------------------- MODULE ParentLine ----------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Orders, Lines, LocalIds, RemoteIds

ParentStates == {"absent", "localQueued", "localDelete", "remoteComplete", "remoteIncomplete"}
VARIABLES parent, live, pending, queued, manifest, total, conflict, diagnostic, hasMore, drainFailed
vars == <<parent, live, pending, queued, manifest, total, conflict, diagnostic, hasMore, drainFailed>>

Init ==
  /\ parent = "absent"
  /\ live = {}
  /\ pending = {}
  /\ queued = {}
  /\ manifest = {}
  /\ total = 0
  /\ conflict = FALSE
  /\ diagnostic = FALSE
  /\ hasMore = FALSE
  /\ drainFailed = FALSE

StageOrphan ==
  /\ parent = "absent"
  /\ pending' = {"b"}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, parent, live, queued, manifest, total, conflict, diagnostic>>

CreateLocalQueued ==
  /\ parent = "absent"
  /\ parent' = "localQueued"
  /\ live' = LocalIds
  /\ manifest' = LocalIds
  /\ total' = 5
  /\ queued' = {"order"}
  /\ UNCHANGED <<drainFailed, pending, conflict, diagnostic, hasMore>>

MarkLocalDelete ==
  /\ parent = "localQueued"
  /\ parent' = "localDelete"
  /\ queued' = {"order"}
  /\ UNCHANGED <<drainFailed, live, pending, manifest, total, conflict, diagnostic, hasMore>>

FinishLocalDelete ==
  /\ parent = "localDelete"
  /\ parent' = "absent"
  /\ live' = {}
  /\ manifest' = {}
  /\ total' = 0
  /\ queued' = {}
  /\ UNCHANGED <<drainFailed, pending, conflict, diagnostic, hasMore>>

ReceiveForeignChild ==
  /\ parent = "localQueued"
  /\ "b" \notin manifest
  /\ pending' = pending \cup {"b"}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, parent, live, queued, manifest, total, conflict, diagnostic>>

StageLocalConflict ==
  /\ parent = "localQueued"
  /\ pending' = {"a"}
  /\ queued' = {}
  /\ UNCHANGED <<drainFailed, parent, live, manifest, total, conflict, diagnostic, hasMore>>

DrainEnqueueFail ==
  /\ "a" \in pending
  /\ "a" \in live
  /\ ~drainFailed
  /\ drainFailed' = TRUE
  /\ UNCHANGED <<parent, live, pending, queued, manifest, total, conflict, diagnostic, hasMore>>

DrainLocalWins ==
  /\ "a" \in pending
  /\ "a" \in live
  /\ queued' = queued \cup {"a"}
  /\ pending' = pending \ {"a"}
  /\ UNCHANGED <<drainFailed, parent, live, manifest, total, conflict, diagnostic, hasMore>>

\* One atomic page commit: the header's planned manifest is already consulted.
SamePageHeaderForeign ==
  /\ parent = "absent"
  /\ parent' = "remoteIncomplete"
  /\ manifest' = {"a"}
  /\ total' = 5
  /\ live' = {}
  /\ pending' = pending \cup {"b"}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, queued, conflict, diagnostic>>

SamePageHeaderMember ==
  /\ parent = "absent"
  /\ parent' = "remoteComplete"
  /\ manifest' = {"a"}
  /\ total' = 5
  /\ live' = {"a"}
  /\ hasMore' = (pending # {})
  /\ UNCHANGED <<drainFailed, pending, queued, conflict, diagnostic>>

BuggySamePageForeign ==
  /\ parent = "absent"
  /\ parent' = "remoteIncomplete"
  /\ manifest' = {"a"}
  /\ total' = 5
  /\ live' = {"b"}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, pending, queued, conflict, diagnostic>>

ArriveIncompleteHeader ==
  /\ parent \in {"absent", "remoteIncomplete"}
  /\ parent' = "remoteIncomplete"
  /\ manifest' = {"a", "b"}
  /\ total' = 12
  /\ live' = {"a"}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, pending, queued, conflict, diagnostic>>

DrainRemoteChild ==
  /\ parent = "remoteIncomplete"
  /\ manifest = {"a", "b"}
  /\ "b" \in pending
  /\ live' = live \cup {"b"}
  /\ pending' = pending \ {"b"}
  /\ parent' = "remoteComplete"
  /\ hasMore' = FALSE
  /\ UNCHANGED <<drainFailed, queued, manifest, total, conflict, diagnostic>>

FinishRemoteTransfer ==
  /\ parent = "remoteIncomplete"
  /\ parent' = "remoteComplete"
  /\ live' = manifest
  /\ hasMore' = FALSE
  /\ UNCHANGED <<drainFailed, pending, queued, manifest, total, conflict, diagnostic>>

RecordConflict ==
  /\ parent = "localQueued"
  /\ conflict = FALSE
  /\ conflict' = TRUE
  /\ UNCHANGED <<drainFailed, parent, live, pending, queued, manifest, total, diagnostic, hasMore>>

RefuseIncompatibleAdoption ==
  /\ conflict = TRUE
  /\ manifest # {"b"}
  /\ diagnostic' = TRUE
  /\ UNCHANGED <<drainFailed, parent, live, pending, queued, manifest, total, conflict, hasMore>>

AdoptCompatibleHeader ==
  /\ conflict = TRUE
  /\ manifest = live
  /\ total = 5
  /\ parent' = "remoteComplete"
  /\ conflict' = FALSE
  /\ diagnostic' = FALSE
  /\ UNCHANGED <<drainFailed, live, pending, queued, manifest, total, hasMore>>

BuggyHeaderOnlyAdoption ==
  /\ conflict = TRUE
  /\ parent' = "remoteComplete"
  /\ manifest' = RemoteIds
  /\ total' = 7
  /\ conflict' = FALSE
  /\ UNCHANGED <<drainFailed, live, pending, queued, diagnostic, hasMore>>

FinishRound ==
  /\ parent = "remoteComplete"
  /\ pending = {}
  /\ hasMore = TRUE
  /\ hasMore' = FALSE
  /\ UNCHANGED <<drainFailed, parent, live, pending, queued, manifest, total, conflict, diagnostic>>

KeepUnresolvedVisible ==
  /\ parent = "remoteComplete"
  /\ pending # {}
  /\ hasMore' = TRUE
  /\ UNCHANGED <<drainFailed, parent, live, pending, queued, manifest, total, conflict, diagnostic>>

Settled ==
  /\ parent = "remoteComplete"
  /\ pending = {}
  /\ hasMore = FALSE
  /\ UNCHANGED vars

Next == SamePageHeaderForeign \/ SamePageHeaderMember \/ StageOrphan \/ CreateLocalQueued \/ MarkLocalDelete \/ FinishLocalDelete \/ ReceiveForeignChild \/
        StageLocalConflict \/ DrainEnqueueFail \/ DrainLocalWins \/ ArriveIncompleteHeader \/ DrainRemoteChild \/ FinishRemoteTransfer \/
        RecordConflict \/ RefuseIncompatibleAdoption \/ AdoptCompatibleHeader \/ FinishRound \/ KeepUnresolvedVisible \/ Settled
BuggyNext == Next \/ BuggyHeaderOnlyAdoption
Spec == Init /\ [][Next]_vars
BuggySpec == Init /\ [][BuggyNext]_vars
SamePageBuggySpec == Init /\ [][Next \/ BuggySamePageForeign]_vars

InvParentDomain == parent \in ParentStates
InvBoundedRows == live \subseteq Lines /\ pending \subseteq Lines /\ queued \subseteq Lines \cup {"order"}
AmountTotal(ids) == (IF "a" \in ids THEN 5 ELSE 0) + (IF "b" \in ids THEN 7 ELSE 0)
InvCompleteAggregate == parent = "remoteComplete" =>
  /\ live = manifest
  /\ Cardinality(live) = Cardinality(manifest)
  /\ total = AmountTotal(live)
InvQueuedParentManifest == parent = "localQueued" => live \subseteq manifest
InvMissingChildVisible == parent = "remoteIncomplete" => hasMore
InvConflictEvidence == conflict \in BOOLEAN /\ (diagnostic => conflict)
InvNoSilentForeignGraft == parent \in {"localQueued", "remoteIncomplete"} => live \subseteq manifest

===============================================================
