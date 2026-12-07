---------------- MODULE UiSubmit ----------------
EXTENDS Naturals, FiniteSets, TLC
CONSTANT RefFence, LocalOnly, MountedFence
VARIABLES reactBusy, pendingRender, gate, clicks, requests, records, failed,
 device, active, newerB, acceptedB, retired, settled
vars == <<reactBusy,pendingRender,gate,clicks,requests,records,failed,device,active,newerB,acceptedB,retired,settled>>
Ids == {1,2}
Init == /\ reactBusy=FALSE /\ pendingRender=FALSE /\ gate=FALSE
 /\ clicks=0 /\ requests={} /\ records={} /\ failed={} /\ device="none"
 /\ active="A" /\ newerB=FALSE /\ acceptedB=FALSE /\ retired=FALSE /\ settled=FALSE
\* The two Click steps execute in one synchronous callback. Neither a React
\* render nor a promise continuation can run between them in this scenario.
Click ==
 /\ clicks<2 /\ active="A" /\ clicks'=clicks+1
 /\ IF reactBusy \/ (RefFence /\ gate)
       THEN UNCHANGED <<requests,gate,pendingRender>>
       ELSE /\ requests'=requests \cup {clicks+1} /\ gate'=TRUE /\ pendingRender'=TRUE
 /\ UNCHANGED <<reactBusy,records,failed,device,active,newerB,acceptedB,retired,settled>>
ReactCommit ==
 /\ clicks=2 /\ pendingRender /\ reactBusy'=TRUE /\ pendingRender'=FALSE
 /\ UNCHANGED <<gate,clicks,requests,records,failed,device,active,newerB,acceptedB,retired,settled>>
IDBCommit(i) ==
 /\ clicks=2 /\ i \in requests \ (records \cup failed) /\ records'=records \cup {i}
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,failed,device,active,newerB,acceptedB,retired,settled>>
IDBError(i) ==
 /\ clicks=2 /\ i \in requests \ (records \cup failed) /\ failed'=failed \cup {i}
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,records,device,active,newerB,acceptedB,retired,settled>>
BackUnmount ==
 /\ clicks=2 /\ active="A" /\ gate /\ ~settled /\ active'="none" /\ retired'=TRUE
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,records,failed,device,newerB,acceptedB,settled>>
MountNewEditor ==
 /\ active="none" /\ retired /\ ~settled /\ active'="B"
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,records,failed,device,newerB,acceptedB,retired,settled>>
EditNewEditor ==
 /\ active="B" /\ ~acceptedB /\ newerB'=TRUE /\ acceptedB'=TRUE
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,records,failed,device,active,retired,settled>>
\* Promise completion/finally belongs to originating A, independently of the
\* currently mounted editor. Success effects run only on live owned A.
Release ==
 /\ gate /\ clicks=2 /\ requests=records \cup failed /\ ~settled
 /\ gate'=FALSE /\ reactBusy'=FALSE /\ pendingRender'=FALSE /\ settled'=TRUE
 /\ newerB'=IF ~MountedFence /\ active="B" /\ records#{} THEN FALSE ELSE newerB
 /\ active'=IF records#{} /\ (active="A" \/ ~MountedFence) THEN "none" ELSE active
 /\ UNCHANGED <<clicks,requests,records,failed,device,acceptedB,retired>>
\* Bounded current-device selector: a newer foreign row and an optional local
\* row share today's qualifying closed status. No sort/date/reopen proof.
SelectPrevious ==
 /\ device="none"
 /\ device' \in (IF LocalOnly THEN {"absent","local"} ELSE {"foreign","local"})
 /\ UNCHANGED <<reactBusy,pendingRender,gate,clicks,requests,records,failed,active,newerB,acceptedB,retired,settled>>
Done == clicks=2 /\ settled /\ device#"none"
Next == Click \/ ReactCommit \/ (\E i \in Ids: IDBCommit(i) \/ IDBError(i))
 \/ BackUnmount \/ MountNewEditor \/ EditNewEditor \/ Release \/ SelectPrevious
 \/ (Done /\ UNCHANGED vars)
TypeOK == /\ requests \subseteq Ids /\ records \subseteq Ids /\ failed \subseteq Ids
 /\ clicks \in 0..2 /\ reactBusy \in BOOLEAN /\ pendingRender \in BOOLEAN /\ gate \in BOOLEAN
 /\ device \in {"none","absent","foreign","local"} /\ active \in {"A","B","none"}
 /\ newerB \in BOOLEAN /\ acceptedB \in BOOLEAN /\ retired \in BOOLEAN /\ settled \in BOOLEAN
OneWritePerIntent == Cardinality(records)<=1
CommitHasRequest == records \subseteq requests
LocalTarget == device#"foreign"
NewEditorPreserved == acceptedB => (newerB /\ active="B")
Spec == Init /\ [][Next]_vars
=================================================
