---------------- MODULE DraftLifecycleIdentity ----------------
EXTENDS Naturals, TLC
\* Storage slot, requested mount and payload identities are independent.
\* A recovery envelope is validated before onReviewRecovery mounts its target.
CONSTANTS TargetGuard, SafeRecovery
Keys == {"new","edit:A","edit:B","patch:A","patch:B"}
Target(k) == CASE k="edit:A" \/ k="patch:A" -> "A"
                 [] k="edit:B" \/ k="patch:B" -> "B"
                 [] OTHER -> "none"
Mode(k) == CASE k="edit:A" \/ k="edit:B" -> "edit"
               [] k="patch:A" \/ k="patch:B" -> "patch"
               [] OTHER -> "none"
VARIABLES phase, slot, mountKey, payload, value, envelope, recoveryPayload,
 recoveryMode, accepted, rejected, loadedTarget, recoveryAccepted,
 recoveryRejected, reviewTarget, blocked, submitted, observed
vars == <<phase,slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted,observed>>
Init ==
 /\ phase="fixture" /\ slot="new" /\ mountKey="new" /\ payload="none" /\ value=0
 /\ envelope="none" /\ recoveryPayload="none" /\ recoveryMode="edit"
 /\ accepted=FALSE /\ rejected=FALSE /\ loadedTarget="none"
 /\ recoveryAccepted=FALSE /\ recoveryRejected=FALSE /\ reviewTarget="none"
 /\ blocked=FALSE /\ submitted=FALSE /\ observed=FALSE
StoreRow(s,k,p,v,e,r,m) ==
 /\ phase="fixture" /\ phase'="read" /\ slot'=s /\ mountKey'=k /\ payload'=p /\ value'=v
 /\ envelope'=e /\ recoveryPayload'=r /\ recoveryMode'=m
 /\ UNCHANGED <<accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted,observed>>
CanLoad == slot=mountKey /\ value>0 /\ (mountKey="new" \/ ~TargetGuard \/ payload=Target(mountKey))
LoadMatch ==
 /\ phase="read" /\ CanLoad /\ phase'="recovery" /\ accepted'=TRUE /\ loadedTarget'=payload
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,rejected,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted,observed>>
LoadMismatch ==
 /\ phase="read" /\ ~CanLoad /\ phase'="recovery" /\ rejected'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted,observed>>
RecoveryIdentityOK == mountKey#"new" /\ envelope#"none"
 /\ recoveryMode=Mode(mountKey) /\ envelope=Target(mountKey)
 /\ recoveryPayload=envelope /\ recoveryPayload=Target(mountKey)
RecoveryValid == ~SafeRecovery \/ RecoveryIdentityOK
NoRecovery ==
 /\ phase="recovery" /\ envelope="none" /\ phase'="submit"
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted,observed>>
RecoveryAccept ==
 /\ phase="recovery" /\ envelope#"none"
 /\ RecoveryValid
 /\ phase'="review" /\ recoveryAccepted'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryRejected,reviewTarget,blocked,submitted,observed>>
RecoveryMismatch ==
 /\ phase="recovery" /\ envelope#"none" /\ ~RecoveryValid
 /\ phase'="submit" /\ recoveryRejected'=TRUE /\ blocked'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,reviewTarget,submitted,observed>>
ReviewRecovery ==
 /\ phase="review" /\ recoveryAccepted /\ phase'="submit" /\ reviewTarget'=envelope /\ blocked'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,submitted,observed>>
Submit ==
 /\ phase="submit" /\ ~blocked /\ accepted /\ phase'="done" /\ submitted'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,observed>>
BlockedSubmit ==
 /\ phase="submit" /\ (blocked \/ ~accepted) /\ phase'="done" /\ observed'=TRUE
 /\ UNCHANGED <<slot,mountKey,payload,value,envelope,recoveryPayload,recoveryMode,accepted,rejected,loadedTarget,recoveryAccepted,recoveryRejected,reviewTarget,blocked,submitted>>
Next ==
 \/ (\E s,k \in Keys,p,e,r \in {"none","A","B"},v \in 0..2,m \in {"edit","patch"}: StoreRow(s,k,p,v,e,r,m))
 \/ LoadMatch \/ LoadMismatch \/ NoRecovery \/ RecoveryAccept \/ RecoveryMismatch \/ ReviewRecovery \/ Submit \/ BlockedSubmit
 \/ (phase="done" /\ UNCHANGED vars)
TypeOK == /\ slot \in Keys /\ mountKey \in Keys /\ value \in 0..2
 /\ payload \in {"none","A","B"} /\ envelope \in {"none","A","B"}
 /\ recoveryPayload \in {"none","A","B"} /\ accepted \in BOOLEAN /\ submitted \in BOOLEAN
LoadedIdentity == accepted => (slot=mountKey /\ (mountKey="new" \/ loadedTarget=Target(mountKey)))
RecoveryIdentity == recoveryAccepted => RecoveryIdentityOK
RecoveryCannotSubmit == (blocked \/ recoveryAccepted) => ~submitted
Spec == Init /\ [][Next]_vars
=================================================
