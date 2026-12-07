---- MODULE SyncLease ----
\* Two distinct owner UUIDs; at most two acquisitions. Time is a bounded tick,
\* not an atomic acquire/heartbeat. Read is outside the final syncMeta transaction.
EXTENDS Naturals, FiniteSets
CONSTANT SafeCommit
Owners == {"a", "b"}
VARIABLES row, leases, phase, used, tick, badCommit, badWrite, seen
vars == <<row, leases, phase, used, tick, badCommit, badWrite, seen>>
Empty == [g |-> 0, f |-> 0, owner |-> "none", maint |-> FALSE, paused |-> FALSE, expiry |-> 0]
Init == /\ row=Empty /\ leases=[o \in Owners |-> Empty]
        /\ phase=[o \in Owners |-> "idle"] /\ used={} /\ tick=0
        /\ badCommit=FALSE /\ badWrite=FALSE /\ seen={}
Current(o) == /\ row.g=leases[o].g /\ row.f=leases[o].f /\ row.owner=o
              /\ row.expiry>tick /\ row.maint=leases[o].maint
              /\ (leases[o].maint \/ ~row.paused)
Acquire(o,m) == /\ o \notin used /\ Cardinality(used)<2
                /\ IF m THEN row.g<2 /\ ~(row.maint /\ row.owner#"none" /\ row.expiry>tick)
                   ELSE ~row.paused /\ ~row.maint /\ ~(row.owner#"none" /\ row.expiry>tick)
                /\ LET next == [g |-> row.g+IF m THEN 1 ELSE 0, f |-> row.f+1,
                     owner |-> o, maint |-> m, paused |-> IF m THEN TRUE ELSE row.paused, expiry |-> tick+1] IN
                   /\ row'=next /\ leases'=[leases EXCEPT ![o]=next]
                /\ phase'=[phase EXCEPT ![o]="read"] /\ used'=used \cup {o}
                /\ seen'=seen \cup {IF m THEN "maintenance" ELSE "acquire"}
                /\ UNCHANGED <<tick,badCommit,badWrite>>
Read(o) == /\ phase[o]="read" /\ phase'=[phase EXCEPT ![o]="commit"]
           /\ seen'=seen \cup {"read"} /\ UNCHANGED <<row,leases,used,tick,badCommit,badWrite>>
Commit(o) == /\ phase[o]="commit" /\ (Current(o) \/ ~SafeCommit)
             /\ badCommit'=(badCommit \/ ~Current(o)) /\ phase'=[phase EXCEPT ![o]="release"]
             /\ seen'=seen \cup {"commit"} /\ UNCHANGED <<row,leases,used,tick,badWrite>>
Reject(o) == /\ phase[o]="commit" /\ ~Current(o) /\ phase'=[phase EXCEPT ![o]="release"]
             /\ seen'=seen \cup {"reject"} /\ UNCHANGED <<row,leases,used,tick,badCommit,badWrite>>
Release(o) == /\ phase[o]="release"
              /\ row'=IF row.owner=o /\ row.f=leases[o].f
                       THEN [row EXCEPT !.owner="none", !.expiry=0, !.maint=FALSE,
                            !.paused=IF leases[o].maint THEN TRUE ELSE @] ELSE row
              /\ phase'=[phase EXCEPT ![o]="done"] /\ seen'=seen \cup {"release"}
              /\ UNCHANGED <<leases,used,tick,badCommit,badWrite>>
Heartbeat(o) == /\ phase[o] \in {"read","commit"} /\ Current(o) /\ row.expiry<tick+2
                /\ row'=[row EXCEPT !.expiry=tick+2] /\ seen'=seen \cup {"heartbeat"}
                /\ UNCHANGED <<leases,phase,used,tick,badCommit,badWrite>>
Expire == /\ tick<2 /\ tick'=tick+1 /\ seen'=seen \cup {"expire"}
          /\ UNCHANGED <<row,leases,phase,used,badCommit,badWrite>>
Pause == /\ ~row.maint /\ row.g<2
         /\ row'=[row EXCEPT !.g=@+1, !.paused=TRUE, !.owner="none", !.expiry=0]
         /\ seen'=seen \cup {"pause"} /\ UNCHANGED <<leases,phase,used,tick,badCommit,badWrite>>
Resume == /\ row.paused /\ ~row.maint /\ row'=[row EXCEPT !.paused=FALSE]
          /\ seen'=seen \cup {"resume"} /\ UNCHANGED <<leases,phase,used,tick,badCommit,badWrite>>
LocalWrite == /\ ~row.maint /\ "local-write" \notin seen
              /\ badWrite'=(badWrite \/ row.maint) /\ seen'=seen \cup {"local-write"}
              /\ UNCHANGED <<row,leases,phase,used,tick,badCommit>>
RefuseWrite == /\ row.maint /\ "refuse-write" \notin seen /\ seen'=seen \cup {"refuse-write"}
               /\ UNCHANGED <<row,leases,phase,used,tick,badCommit,badWrite>>
Done == /\ \A o \in Owners: phase[o] \in {"idle","done"} /\ UNCHANGED vars
Next == (\E o \in Owners: Acquire(o,FALSE) \/ Acquire(o,TRUE) \/ Read(o) \/ Commit(o) \/ Reject(o) \/ Release(o) \/ Heartbeat(o))
        \/ Expire \/ Pause \/ Resume \/ LocalWrite \/ RefuseWrite \/ Done
Spec == Init /\ [][Next]_vars
InvLeaseCommit == ~badCommit
InvMaintenanceWrites == ~badWrite /\ (row.maint => row.paused)
InvBounded == row.g \in 0..2 /\ row.f \in 0..2 /\ tick \in 0..2
====
