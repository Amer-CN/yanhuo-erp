-------------------- MODULE PendingLineReplay --------------------
\* One valid legacy parent without lineIds and one live local child.
\* A local void during GET races a remote line tombstone; a later live line has a newer
\* transport watermark but equal business time, so local wins. The page write and
\* pending-drain are one source RW transaction; post-commit repush is a separate action.
EXTENDS Naturals
VARIABLES phase, parentQueued, parentVoided, localLine, pendingRow, pendingWrite,
          remoteLine, remoteWrite, localBusiness, remoteBusiness, localWinner,
          needsRepush, lineQueueRevision, sentDeleted
vars == <<phase, parentQueued, parentVoided, localLine, pendingRow, pendingWrite,
          remoteLine, remoteWrite, localBusiness, remoteBusiness, localWinner,
          needsRepush, lineQueueRevision, sentDeleted>>

Init == /\ phase = "initial"
        /\ parentQueued = FALSE
        /\ parentVoided = FALSE
        /\ localLine = FALSE
        /\ pendingRow = "none"
        /\ pendingWrite = 0
        /\ remoteLine = "absent"
        /\ remoteWrite = 0
        /\ localBusiness = 1
        /\ remoteBusiness = 0
        /\ localWinner = FALSE
        /\ needsRepush = FALSE
        /\ lineQueueRevision = 0
        /\ sentDeleted = FALSE

\* importMerge of legal v1 backup: sessions omitted, order.lineIds omitted, line and outbox present.
ImportLegacy == /\ phase = "initial"
                /\ phase' = "imported"
                /\ parentQueued' = TRUE
                /\ localLine' = TRUE
                /\ lineQueueRevision' = 1
                /\ remoteLine' = "live"
                /\ remoteWrite' = 1
                /\ remoteBusiness' = 1
                /\ UNCHANGED <<parentVoided, pendingRow, pendingWrite, localBusiness,
                               localWinner, needsRepush, sentDeleted>>

AckImport == /\ phase = "imported"
            /\ phase' = "ready"
            /\ parentQueued' = FALSE
            /\ lineQueueRevision' = 0
            /\ UNCHANGED <<parentVoided, localLine, pendingRow, pendingWrite, remoteLine,
                           remoteWrite, localBusiness, remoteBusiness, localWinner,
                           needsRepush, sentDeleted>>

\* A GET is outstanding. Real voidOrder queues a parent upsert but leaves its line live locally;
\* the same page's remote tombstone is staged because the legacy parent has no manifest.
VoidDuringGet == /\ phase = "ready"
                 /\ parentQueued' = TRUE
                 /\ parentVoided' = TRUE
                 /\ pendingRow' = "tombstone"
                 /\ pendingWrite' = 2
                 /\ remoteLine' = "tombstone"
                 /\ remoteWrite' = 2
                 /\ phase' = "waiting"
                 /\ UNCHANGED <<localLine, remoteBusiness, localBusiness, localWinner,
                                needsRepush, lineQueueRevision, sentDeleted>>

AckParent == /\ phase = "waiting"
             /\ parentQueued' = FALSE
             /\ phase' = "acked"
             /\ UNCHANGED <<parentVoided, localLine, pendingRow, pendingWrite, remoteLine,
                            remoteWrite, localBusiness, remoteBusiness, localWinner,
                            needsRepush, lineQueueRevision, sentDeleted>>

\* The next GET returns a live line with a later transport write but equal business time.
ReceiveNewerLive == /\ phase = "acked"
                    /\ remoteLine = "tombstone"
                    /\ remoteWrite = 2
                    /\ remoteLine' = "live"
                    /\ remoteWrite' = 3
                    /\ remoteBusiness' = 1
                    /\ phase' = "live"
                    /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingRow,
                                   pendingWrite, localBusiness, localWinner, needsRepush,
                                   lineQueueRevision, sentDeleted>>

SelectLocalDifferentContent == /\ phase = "live"
                               /\ remoteBusiness <= localBusiness
                               /\ localWinner' = TRUE
                               /\ needsRepush' = TRUE
                               /\ phase' = "selected"
                               /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingRow,
                                              pendingWrite, remoteLine, remoteWrite, localBusiness,
                                              remoteBusiness, lineQueueRevision, sentDeleted>>

SelectLocalSameContent == /\ phase = "live"
                           /\ remoteBusiness <= localBusiness
                           /\ localWinner' = TRUE
                           /\ needsRepush' = FALSE
                           /\ phase' = "selected"
                           /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingRow,
                                          pendingWrite, remoteLine, remoteWrite, localBusiness,
                                          remoteBusiness, lineQueueRevision, sentDeleted>>

\* Fixed source action: because the live row is selected to retain local state, replace only an
\* older pending version before the same transaction drains it. Drain then evaluates the live row.
AdvancePendingToLive == /\ phase = "selected"
                        /\ localWinner
                        /\ pendingRow = "tombstone"
                        /\ remoteLine = "live"
                        /\ remoteWrite > pendingWrite
                        /\ pendingRow' = "live"
                        /\ pendingWrite' = remoteWrite
                        /\ phase' = "pending-live"
                        /\ UNCHANGED <<parentQueued, parentVoided, localLine, remoteLine,
                                       remoteWrite, localBusiness, remoteBusiness, localWinner,
                                       needsRepush, lineQueueRevision, sentDeleted>>

DrainFixedLocalWinner == /\ phase = "pending-live"
                         /\ localWinner
                         /\ pendingRow = "live"
                         /\ localLine
                         /\ pendingRow' = "none"
                         /\ lineQueueRevision' = IF needsRepush THEN 1 ELSE 0
                         /\ phase' = IF needsRepush THEN "drained" ELSE "done"
                         /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingWrite,
                                        remoteLine, remoteWrite, localBusiness, remoteBusiness,
                                        localWinner, needsRepush, sentDeleted>>

\* Historical buggy source drained the older tombstone without reconciling this newer live page.
BuggyDrainOldTombstone == /\ phase = "selected"
                          /\ localWinner
                          /\ pendingRow = "tombstone"
                          /\ remoteLine = "live"
                          /\ remoteWrite > pendingWrite
                          /\ localLine
                          /\ pendingRow' = "none"
                          /\ localLine' = FALSE
                          /\ lineQueueRevision' = 0
                          /\ phase' = IF needsRepush THEN "drained" ELSE "done"
                          /\ UNCHANGED <<parentQueued, parentVoided, pendingWrite, remoteLine,
                                         remoteWrite, localBusiness, remoteBusiness, localWinner,
                                         needsRepush, sentDeleted>>

\* Existing post-transaction plan.repush can refresh the revision written by drainPendingLines.
PostCommitRepush == /\ phase = "drained"
                    /\ needsRepush
                    /\ lineQueueRevision \in {0, 1}
                    /\ lineQueueRevision' = lineQueueRevision + 1
                    /\ phase' = "pushing"
                    /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingRow,
                                   pendingWrite, remoteLine, remoteWrite, localBusiness,
                                   remoteBusiness, localWinner, needsRepush, sentDeleted>>

PushLine == /\ phase = "pushing"
            /\ lineQueueRevision \in {1, 2}
            /\ sentDeleted' = ~localLine
            /\ remoteLine' = IF localLine THEN "live" ELSE "tombstone"
            /\ lineQueueRevision' = 0
            /\ phase' = "done"
            /\ UNCHANGED <<parentQueued, parentVoided, localLine, pendingRow, pendingWrite,
                           remoteWrite, localBusiness, remoteBusiness, localWinner, needsRepush>>

Done == /\ phase = "done" /\ UNCHANGED vars

FixedNext == ImportLegacy \/ AckImport \/ VoidDuringGet \/ AckParent \/ ReceiveNewerLive \/
              SelectLocalDifferentContent \/ SelectLocalSameContent \/ AdvancePendingToLive \/
              DrainFixedLocalWinner \/ PostCommitRepush \/ PushLine \/ Done
BuggyNext == ImportLegacy \/ AckImport \/ VoidDuringGet \/ AckParent \/ ReceiveNewerLive \/
              SelectLocalDifferentContent \/ SelectLocalSameContent \/ BuggyDrainOldTombstone \/
              PostCommitRepush \/ PushLine \/ Done
FixedSpec == Init /\ [][FixedNext]_vars
BuggySpec == Init /\ [][BuggyNext]_vars

InvDomain == /\ phase \in {"initial", "imported", "ready", "waiting", "acked", "live", "selected", "pending-live", "drained", "pushing", "done"}
             /\ parentQueued \in BOOLEAN /\ parentVoided \in BOOLEAN /\ localLine \in BOOLEAN
             /\ pendingRow \in {"none", "tombstone", "live"} /\ pendingWrite \in 0..3
             /\ remoteLine \in {"absent", "live", "tombstone"} /\ remoteWrite \in 0..3
             /\ localBusiness \in 0..1 /\ remoteBusiness \in 0..1
             /\ localWinner \in BOOLEAN /\ needsRepush \in BOOLEAN
             /\ lineQueueRevision \in 0..2 /\ sentDeleted \in BOOLEAN
InvLocalWinnerPreserved == localWinner => localLine
InvNoUnintendedTombstone == phase = "done" /\ localWinner => ~sentDeleted
====================================================================
