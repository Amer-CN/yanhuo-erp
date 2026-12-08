---- MODULE PullReplay ----
\* Four composite ordered remote rows, page size 2, incremental quota 1 page.
\* Initial watermark is beyond the overlap's first page. Capped continuation scans exact tail.
\* Pending row may be pushed; invalid row remains diagnosed until externally repaired.
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT TailRequests
Rows == {<<2,1>>,<<2,2>>,<<3,1>>,<<7,1>>}
Zero == <<0,0>>
Before(a,b) == a[1]<b[1] \/ (a[1]=b[1] /\ a[2]<b[2])
MaxPair(a,b) == IF Before(a,b) THEN b ELSE a
Eligible(c) == {r \in Rows : Before(c,r)}
Page(c) == {r \in Eligible(c) : Cardinality({s \in Eligible(c) : Before(s,r)})<2}
PageTail(p,c) == IF p={} THEN c ELSE CHOOSE r \in p : \A s \in p : ~Before(r,s)
VARIABLES request, watermark, fetched, scanned, applied, pending, invalid, diagnostics, obligation, resume, phase, seen
vars == <<request,watermark,fetched,scanned,applied,pending,invalid,diagnostics,obligation,resume,phase,seen>>
Init == /\ request = <<1, 0>> /\ watermark = <<6, 1>> /\ fetched={} /\ scanned={} /\ applied={}
        /\ pending={<<2,2>>} /\ invalid={<<3,1>>} /\ diagnostics={} /\ obligation={}
        /\ resume=Zero /\ phase="fetch" /\ seen={}
PullPage == /\ phase="fetch" /\ fetched'=Page(request) /\ phase'="apply" /\ seen'=seen \cup {"fetch"}
            /\ UNCHANGED <<request,watermark,scanned,applied,pending,invalid,diagnostics,obligation,resume>>
Apply == /\ phase="apply" /\ scanned'=scanned \cup fetched
         /\ applied'=applied \cup (fetched \ (pending \cup invalid))
         /\ diagnostics'=diagnostics \cup (fetched \cap invalid)
         /\ obligation'=obligation \cup (fetched \cap (pending \cup invalid))
         /\ phase'="advance" /\ seen'=seen \cup {"apply"}
         /\ UNCHANGED <<request,watermark,fetched,pending,invalid,resume>>
AdvanceCursor == /\ phase="advance" /\ watermark'=MaxPair(watermark,PageTail(fetched,request))
                 /\ request'=IF TailRequests THEN PageTail(fetched,request) ELSE MaxPair(watermark,PageTail(fetched,request))
                 /\ phase'="probe" /\ seen'=seen \cup {"advance"}
                 /\ UNCHANGED <<fetched,scanned,applied,pending,invalid,diagnostics,obligation,resume>>
Probe == /\ phase="probe" /\ resume'=PageTail(fetched,request) /\ phase'="cap"
         /\ seen'=seen \cup {"probe"}
         /\ UNCHANGED <<request,watermark,fetched,scanned,applied,pending,invalid,diagnostics,obligation>>
ReplayResume == /\ phase="cap" /\ request'=resume /\ phase'="fetch-replay" /\ seen'=seen \cup {"resume"}
               /\ UNCHANGED <<watermark,fetched,scanned,applied,pending,invalid,diagnostics,obligation,resume>>
ReplayPage == /\ phase="fetch-replay" /\ fetched'=Page(request) /\ phase'="apply-replay"
             /\ seen'=seen \cup {"replay-page"}
             /\ UNCHANGED <<request,watermark,scanned,applied,pending,invalid,diagnostics,obligation,resume>>
ReplayApply == /\ phase="apply-replay" /\ scanned'=scanned \cup fetched
              /\ applied'=applied \cup (fetched \ (pending \cup invalid))
              /\ diagnostics'=diagnostics \cup (fetched \cap invalid)
              /\ obligation'=obligation \cup (fetched \cap (pending \cup invalid))
              /\ watermark'=MaxPair(watermark,PageTail(fetched,request))
              /\ request'=PageTail(fetched,request) /\ phase'="finish" /\ seen'=seen \cup {"replay-apply"}
              /\ UNCHANGED <<fetched,pending,invalid,resume>>
PendingPush == /\ pending#{} /\ applied'=applied \cup pending /\ obligation'=obligation \ pending
               /\ pending'={} /\ seen'=seen \cup {"pending-push"}
               /\ UNCHANGED <<request,watermark,fetched,scanned,invalid,diagnostics,resume,phase>>
RepairInvalid == /\ invalid#{} /\ applied'=applied \cup invalid /\ obligation'=obligation \ invalid
                 /\ invalid'={} /\ seen'=seen \cup {"invalid-repair"}
                 /\ UNCHANGED <<request,watermark,fetched,scanned,pending,diagnostics,resume,phase>>
Done == /\ phase="finish" /\ UNCHANGED vars
Next == PullPage \/ Apply \/ AdvanceCursor \/ Probe \/ ReplayResume \/ ReplayPage \/ ReplayApply \/ PendingPush \/ RepairInvalid \/ Done
Spec == Init /\ [][Next]_vars
InvWatermarkMonotone == ~Before(watermark,<<6,1>>)
InvNoSkippedUnobligated == phase \in {"probe","cap","fetch-replay","apply-replay","finish"} => \A r \in Rows : Before(r,request) => r \in scanned
InvCompletionScanned == phase="finish" => scanned=Rows
InvSkippedRetryOrDiagnostic == (scanned \ applied) \subseteq (obligation \cup diagnostics)
InvFetchBound == Cardinality(fetched)<=2
====
