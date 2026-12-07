---------------- MODULE DraftLifecycle ----------------
EXTENDS Naturals, TLC
\* Two mounted lifetimes, one captured asynchronous repository request.
\* CASClear abstracts the actual mounted && ownsDraft continuation guard.
CONSTANT CASClear
Keys == {"new", "edit:A", "edit:B", "patch:A", "patch:B"}
Target(k) == CASE k="edit:A" \/ k="patch:A" -> "A"
                 [] k="edit:B" \/ k="patch:B" -> "B"
                 [] OTHER -> "none"
Empty == [value |-> 0, target |-> "none", author |-> "none"]
Row(k,v,o) == [value |-> v, target |-> Target(k), author |-> o]
Baseline == [k \in Keys |-> Row(k,1,"seed")]
NoRequest == [state |-> "idle", key |-> "new", value |-> 0, origin |-> "none", afterB |-> FALSE]
VARIABLES phase, keyA, keyB, valueA, valueB, pendingA, pendingB, rows,
 owners, request, durable, bFlushed, bLive, unmountValue, lastFlush,
 beforeWrite, intendedKey, evidence
vars == <<phase,keyA,keyB,valueA,valueB,pendingA,pendingB,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
Init ==
 /\ phase="choose" /\ keyA="new" /\ keyB="new" /\ valueA=1 /\ valueB=0
 /\ pendingA=[key |-> "new", value |-> 0]
 /\ pendingB=[key |-> "new", value |-> 0]
 /\ rows=Baseline /\ owners=[k \in Keys |-> "none"] /\ request=NoRequest
 /\ durable=0 /\ bFlushed=FALSE /\ bLive=FALSE /\ unmountValue=0
 /\ lastFlush=[key |-> "new", value |-> 0, author |-> "none"]
 /\ beforeWrite=Baseline /\ intendedKey="new" /\ evidence={}
MountA(k) ==
 /\ phase="choose" /\ k \in {"new","edit:A","patch:A"}
 /\ phase'="A" /\ keyA'=k /\ pendingA'=[key |-> k, value |-> 0]
 /\ owners'=[owners EXCEPT ![k]="A"]
 /\ UNCHANGED <<keyB,valueA,valueB,pendingB,rows,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
BeginSubmit ==
 /\ phase="A" /\ request.state="idle" /\ valueA>0
 /\ request'=[state |-> "pending", key |-> keyA, value |-> valueA, origin |-> "A"]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,pendingB,rows,owners,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
EditDuringSaving ==
 /\ phase="A" /\ request.state="pending" /\ valueA=1 /\ valueA'=2
 /\ UNCHANGED <<phase,keyA,keyB,valueB,pendingA,pendingB,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
\* Effect captures an independent key+snapshot, without a saving guard.
QueueA ==
 /\ phase="A" /\ valueA>0 /\ pendingA.value#valueA
 /\ pendingA'=[key |-> keyA, value |-> valueA]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingB,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
FlushA ==
 /\ phase="A" /\ pendingA.value>0 /\ owners[pendingA.key]="A"
 /\ rows'=[rows EXCEPT ![pendingA.key]=Row(pendingA.key,pendingA.value,"A")]
 /\ lastFlush'=[key |-> pendingA.key, value |-> pendingA.value, author |-> "A"]
 /\ beforeWrite'=rows /\ intendedKey'=pendingA.key
 /\ pendingA'=[pendingA EXCEPT !.value=0]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingB,owners,request,durable,bFlushed,bLive,unmountValue,evidence>>
\* Empty input/effect can clear while saving; explicit discard has the same
\* storage/pending effect. No native input/back fence is invented.
ClearDuringSaving ==
 /\ phase="A" /\ request.state="pending" /\ valueA>0
 /\ valueA'=0 /\ pendingA'=[pendingA EXCEPT !.value=0]
 /\ rows'=[rows EXCEPT ![keyA]=Empty] /\ beforeWrite'=rows /\ intendedKey'=keyA
 /\ lastFlush'=[key |-> keyA, value |-> 0, author |-> "none"]
 /\ UNCHANGED <<phase,keyA,keyB,valueB,pendingB,owners,request,durable,bFlushed,bLive,unmountValue,evidence>>
\* Cleanup flushes the captured effect snapshot, then releases A's owner.
\* An edit before its effect has run is deliberately NOT promoted to pending.
UnmountWhileSaving ==
 /\ phase="A" /\ request.state="pending"
 /\ phase'="retired" /\ unmountValue'=pendingA.value
 /\ rows'=[rows EXCEPT ![pendingA.key]=IF pendingA.value>0 THEN Row(pendingA.key,pendingA.value,"A") ELSE @]
 /\ beforeWrite'=rows /\ intendedKey'=pendingA.key
 /\ pendingA'=[pendingA EXCEPT !.value=0]
 /\ owners'=[owners EXCEPT ![keyA]="none"]
 /\ lastFlush'=[key |-> pendingA.key, value |-> pendingA.value, author |-> "A"]
 /\ UNCHANGED <<keyA,keyB,valueA,valueB,pendingB,request,durable,bFlushed,bLive,evidence>>
MountB(k) ==
 /\ phase="retired" /\ k \in {"new","edit:B","patch:B"}
 /\ phase'="B" /\ keyB'=k /\ bLive'=TRUE /\ valueB'=0
 /\ pendingB'=[key |-> k, value |-> 0] /\ owners'=[owners EXCEPT ![k]="B"]
 /\ UNCHANGED <<keyA,valueA,pendingA,rows,request,durable,bFlushed,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
EditB ==
 /\ phase="B" /\ bLive /\ valueB=0 /\ valueB'=2
 /\ UNCHANGED <<phase,keyA,keyB,valueA,pendingA,pendingB,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
QueueB ==
 /\ phase="B" /\ bLive /\ valueB=2 /\ pendingB.value=0 /\ ~bFlushed
 /\ pendingB'=[key |-> keyB, value |-> valueB]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
FlushB ==
 /\ phase="B" /\ bLive /\ pendingB.value=2 /\ owners[pendingB.key]="B"
 /\ rows'=[rows EXCEPT ![pendingB.key]=Row(pendingB.key,pendingB.value,"B")]
 /\ pendingB'=[pendingB EXCEPT !.value=0] /\ bFlushed'=TRUE
 /\ beforeWrite'=rows /\ intendedKey'=pendingB.key
 /\ lastFlush'=[key |-> pendingB.key, value |-> pendingB.value, author |-> "B"]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,owners,request,durable,bLive,unmountValue,evidence>>
SaveSuccessCurrent ==
 /\ phase="A" /\ request.state="pending" /\ owners[request.key]=request.origin
 /\ request'=[request EXCEPT !.state="success"] /\ durable'=request.value
 /\ phase'="done" /\ rows'=[rows EXCEPT ![request.key]=Empty]
 /\ pendingA'=[pendingA EXCEPT !.value=0] /\ valueA'=0
 /\ beforeWrite'=rows /\ intendedKey'=request.key
 /\ lastFlush'=[key |-> request.key, value |-> 0, author |-> "none"]
 /\ UNCHANGED <<keyA,keyB,valueB,pendingB,owners,bFlushed,bLive,unmountValue,evidence>>
SaveSuccessOld ==
 /\ phase \in {"retired","B"} /\ request.state="pending"
 /\ request'=[request EXCEPT !.state="success"] /\ durable'=request.value
 /\ rows'=IF CASClear THEN rows ELSE [rows EXCEPT ![request.key]=Empty]
 /\ bLive'=IF CASClear THEN bLive ELSE FALSE
 /\ beforeWrite'=rows /\ intendedKey'=request.key
 /\ lastFlush'=[key |-> request.key, value |-> 0, author |-> "none"]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,pendingB,owners,bFlushed,unmountValue,evidence>>
SaveFailure ==
 /\ request.state="pending"
 /\ request'=[request EXCEPT !.state="error"]
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,pendingB,rows,owners,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey,evidence>>
Done == request.state \in {"success","error"}
\* Reachability observers start empty and are enabled by compound schedules.
\* They do not affect safety guards or storage. RequireActions checks their
\* genuinely novel successors, rather than inferring interleavings from totals.
Witness(kind) ==
 /\ kind \notin evidence /\ evidence'=evidence \cup {kind}
 /\ UNCHANGED <<phase,keyA,keyB,valueA,valueB,pendingA,pendingB,rows,owners,request,durable,bFlushed,bLive,unmountValue,lastFlush,beforeWrite,intendedKey>>
WitnessLateSuccess == bFlushed /\ request.state="success" /\ Witness("late-success-B")
WitnessLateFailure == bFlushed /\ request.state="error" /\ Witness("late-error-B")
WitnessSavingEditFlush == phase="A" /\ request.state="pending" /\ request.value=1
 /\ rows[keyA]=Row(keyA,2,"A") /\ Witness("saving-edited-flushed")
Next == (\E k \in {"new","edit:A","patch:A"}: MountA(k))
 \/ BeginSubmit \/ EditDuringSaving \/ QueueA \/ FlushA \/ ClearDuringSaving
 \/ UnmountWhileSaving \/ (\E k \in {"new","edit:B","patch:B"}: MountB(k))
 \/ EditB \/ QueueB \/ FlushB \/ SaveSuccessCurrent \/ SaveSuccessOld \/ SaveFailure
 \/ WitnessLateSuccess \/ WitnessLateFailure \/ WitnessSavingEditFlush
 \/ (Done /\ UNCHANGED vars)
TypeOK ==
 /\ phase \in {"choose","A","retired","B","done"} /\ keyA \in Keys /\ keyB \in Keys
 /\ valueA \in 0..2 /\ valueB \in {0,2} /\ durable \in 0..2
 /\ rows \in [Keys -> [value:0..2,target:{"none","A","B"},author:{"none","seed","A","B"}]]
 /\ owners \in [Keys -> {"none","A","B"}]
 /\ request.state \in {"idle","pending","success","error"}
 /\ request.key \in Keys /\ request.value \in 0..2 /\ request.origin \in {"none","A"}
 /\ bFlushed \in BOOLEAN /\ bLive \in BOOLEAN
LaterDraftPreserved == bFlushed => (rows[keyB]=Row(keyB,2,"B") /\ bLive)
CapturedSubmitStable == request.state="success" => durable=request.value
CapturedFlush == lastFlush.value>0 /\ phase="retired" => rows[keyA].value=unmountValue
OtherKeyPreserved == \A k \in Keys \ {intendedKey}: rows[k]=beforeWrite[k]
PayloadDestination == \A k \in Keys: rows[k].value>0 => rows[k].target=Target(k)
Spec == Init /\ [][Next]_vars
=================================================
