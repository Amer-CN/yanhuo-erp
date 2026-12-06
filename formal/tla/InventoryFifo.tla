------------------------- MODULE InventoryFifo -------------------------
EXTENDS Integers, Sequences, FiniteSets, TLC
\* Finite ledger replay, not a model of Date.parse, Dexie or summary durability.
\* Instants are explicit normalized abstract values. TS tests exercise real strings.
CONSTANTS FirstInstant, SecondInstant, SplitProducts, ReverseBatches
Batches == {1, 2}
Orders == {1, 2}
Products == {1, 2}
OTime(o) == IF o = 1 THEN FirstInstant ELSE SecondInstant
BCreated(b) == IF b = 1 THEN 2 ELSE 3
Product(i) == IF SplitProducts THEN i ELSE 1
BatchQueue == IF ReverseBatches THEN <<2, 1>> ELSE <<1, 2>>
\* This rank abstracts receivedAt -> normalized creation instant -> batch id.
OrderQueue == IF FirstInstant <= SecondInstant THEN <<1, 2>> ELSE <<2, 1>>
\* Order number also represents line-id tie order. One line per order/product.
VARIABLES bq, kind, oq, voided, closed, patchCount, stable, seenRestore, seenUndo
\* Monotone witness bits distinguish return-to-visited-state success for runner coverage.
vars == <<bq, kind, oq, voided, closed, patchCount, stable, seenRestore, seenUndo>>
Effective(b, o, kinds) == kinds[b] # "opening" \/ OTime(o) > BCreated(b)
UnitCost(b, kinds) == IF kinds[b] = "opening" THEN 0 ELSE 2 * b - 1
Units(i, q) == IF q = 0 THEN <<>> ELSE IF q = 1 THEN <<<<i, 1>>>> ELSE <<<<i, 1>>, <<i, 2>>>>
Stock(q) == Units(BatchQueue[1], q[BatchQueue[1]]) \o Units(BatchQueue[2], q[BatchQueue[2]])
Demand(q, v) == Units(OrderQueue[1], IF OrderQueue[1] \in v THEN 0 ELSE q[OrderQueue[1]])
                  \o Units(OrderQueue[2], IF OrderQueue[2] \in v THEN 0 ELSE q[OrderQueue[2]])
Eligible(stock, o, kinds) == {i \in 1..Len(stock) : Product(stock[i][1]) = Product(o) /\ Effective(stock[i][1], o, kinds)}
FirstIndex(s) == CHOOSE i \in s : \A j \in s : i <= j
DropAt(s, i) == SubSeq(s, 1, i-1) \o SubSeq(s, i+1, Len(s))
RECURSIVE Allocate(_, _, _)
Allocate(demand, stock, kinds) ==
  IF Len(demand) = 0 THEN <<>>
  ELSE LET o == Head(demand)[1]
           choices == Eligible(stock, o, kinds)
       IN IF choices = {} THEN <<<<0, 0>>>> \o Allocate(Tail(demand), stock, kinds)
          ELSE LET i == FirstIndex(choices)
               IN <<stock[i]>> \o Allocate(Tail(demand), DropAt(stock, i), kinds)
Used(a, b) == Cardinality({i \in 1..Len(a) : a[i][1] = b})
Sum2(f) == f[1] + f[2]
Average(o, q, kinds) ==
  LET eligible == {b \in Batches : Product(b) = Product(o) /\ Effective(b, o, kinds)}
      qty == Sum2([b \in Batches |-> IF b \in eligible THEN q[b] ELSE 0])
      value == Sum2([b \in Batches |-> IF b \in eligible THEN q[b] * UnitCost(b, kinds) ELSE 0])
  IN IF qty = 0 THEN 0 ELSE (2 * value + qty) \div (2 * qty)
RECURSIVE CostSum(_, _, _, _, _)
CostSum(d, a, o, q, kinds) ==
  IF Len(d) = 0 THEN 0
  ELSE (IF Head(d)[1] # o THEN 0
        ELSE IF Head(a)[1] = 0 THEN Average(o, q, kinds) ELSE UnitCost(Head(a)[1], kinds))
       + CostSum(Tail(d), Tail(a), o, q, kinds)
Cost(o, q, kinds, sales, v) == LET d == Demand(sales, v) IN CostSum(d, Allocate(d, Stock(q), kinds), o, q, kinds)
Allocation == Allocate(Demand(oq, voided), Stock(bq), kind)
remainingByBatch == [b \in Batches |-> bq[b] - Used(Allocation, b)]
uncoveredByOrder == [o \in Orders |-> Cardinality({i \in 1..Len(Allocation) : Demand(oq, voided)[i][1] = o /\ Allocation[i][1] = 0})]
costByOrder == [o \in Orders |-> Cost(o, bq, kind, oq, voided)]
Sold(p) == Sum2([o \in Orders |-> IF Product(o) = p /\ o \notin voided THEN oq[o] ELSE 0])
Stocked(p) == Sum2([b \in Batches |-> IF Product(b) = p THEN bq[b] ELSE 0])
Uncovered(p) == Sum2([o \in Orders |-> IF Product(o) = p THEN uncoveredByOrder[o] ELSE 0])
Remaining(p) == Sum2([b \in Batches |-> IF Product(b) = p THEN remainingByBatch[b] ELSE 0])
\* Signed adjustments deliberately excluded from allocation/conservation; inventory includes them.
Inventory(p, adjustment) == Stocked(p) - Sold(p) + adjustment
Init == /\ bq = [b \in Batches |-> 0] /\ kind = [b \in Batches |-> "legacy"]
        /\ oq = [o \in Orders |-> 0] /\ voided = {} /\ closed = {}
        /\ patchCount = [o \in Orders |-> 0] /\ stable = TRUE /\ seenRestore = FALSE /\ seenUndo = FALSE
AddOpening == \E b \in Batches, q \in 1..2 :
  /\ bq[b] = 0
  /\ bq' = [bq EXCEPT ![b] = q] /\ kind' = [kind EXCEPT ![b] = "opening"]
  /\ stable' = (stable /\ \A o \in Orders : OTime(o) <= BCreated(b) =>
       Cost(o, bq', kind', oq, voided) = costByOrder[o])
  /\ UNCHANGED <<seenRestore, seenUndo, oq, voided, closed, patchCount>>
AddPurchase == \E b \in Batches, q \in 1..2, origin \in {"purchase", "legacy"} :
  /\ bq[b] = 0 /\ bq' = [bq EXCEPT ![b] = q] /\ kind' = [kind EXCEPT ![b] = origin]
  /\ UNCHANGED <<seenRestore, seenUndo, oq, voided, closed, patchCount, stable>>
Sell == \E o \in Orders, q \in 1..2 :
  /\ oq[o] = 0 /\ o \notin closed /\ oq' = [oq EXCEPT ![o] = q]
  /\ voided' = voided \ {o} /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, closed, patchCount, stable>>
Void == \E o \in Orders :
  /\ oq[o] > 0 /\ o \notin voided /\ voided' = voided \cup {o}
  /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, oq, closed, patchCount, stable>>
Restore == \E o \in Orders :
  /\ o \in voided /\ voided' = voided \ {o} /\ seenRestore' = TRUE
  /\ UNCHANGED <<seenUndo, bq, kind, oq, closed, patchCount, stable>>
DeleteBatch == \E b \in Batches :
  /\ bq[b] > 0 /\ remainingByBatch[b] = bq[b] /\ bq' = [bq EXCEPT ![b] = 0]
  /\ UNCHANGED <<seenRestore, seenUndo, kind, oq, voided, closed, patchCount, stable>>
DeleteOrder == \E o \in Orders :
  /\ oq[o] > 0 /\ o \notin closed /\ oq' = [oq EXCEPT ![o] = 0] /\ voided' = voided \ {o}
  /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, closed, patchCount, stable>>
Close == \E o \in Orders : /\ o \notin closed /\ closed' = closed \cup {o}
  /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, oq, voided, patchCount, stable>>
Reopen == \E o \in Orders : /\ o \in closed /\ closed' = closed \ {o}
  /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, oq, voided, patchCount, stable>>
\* Patch/Undo abstract caller capability, not inferred createdAt/closedAt identity.
\* Counts are lifetime operations minus explicit undo, unaffected by void/reclose.
Patch == \E o \in Orders, q \in 1..2 :
  /\ o \in closed /\ oq[o] = 0 /\ patchCount[o] < 2
  /\ oq' = [oq EXCEPT ![o] = q] /\ patchCount' = [patchCount EXCEPT ![o] = @ + 1]
  /\ voided' = voided \ {o} /\ UNCHANGED <<seenRestore, seenUndo, bq, kind, closed, stable>>
UndoPatch == \E o \in Orders :
  /\ o \in closed /\ oq[o] > 0 /\ patchCount[o] > 0
  /\ seenUndo' = TRUE /\ oq' = [oq EXCEPT ![o] = 0] /\ patchCount' = [patchCount EXCEPT ![o] = @ - 1]
  /\ voided' = voided \ {o} /\ UNCHANGED <<seenRestore, bq, kind, closed, stable>>
Next == AddOpening \/ AddPurchase \/ Sell \/ Void \/ Restore \/ DeleteBatch \/ DeleteOrder \/ Close \/ Reopen \/ Patch \/ UndoPatch
Spec == Init /\ [][Next]_vars
TypeOK == /\ bq \in [Batches -> 0..2] /\ oq \in [Orders -> 0..2]
          /\ kind \in [Batches -> {"opening", "purchase", "legacy"}]
          /\ voided \subseteq Orders /\ closed \subseteq Orders /\ patchCount \in [Orders -> 0..2]
InvRemainder == \A b \in Batches : remainingByBatch[b] \in 0..bq[b]
InvUncovered == \A o \in Orders : uncoveredByOrder[o] \in 0..oq[o] /\ (o \in voided => uncoveredByOrder[o] = 0 /\ costByOrder[o] = 0)
InvConservation == \A p \in Products : Remaining(p) = Stocked(p) - (Sold(p) - Uncovered(p))
InvSignedInventory == \A p \in Products, a \in -2..2 : Inventory(p, a) = Remaining(p) - Uncovered(p) + a
InvOpeningStable == stable
InvZeroOpening == \A i \in 1..Len(Allocation) : Allocation[i][1] # 0 =>
  (kind[Allocation[i][1]] = "opening" => UnitCost(Allocation[i][1], kind) = 0)
\* Independent observational checks on the allocation trace: no duplicated stock token,
\* no ineffective assignment, and no earlier eligible unconsumed token skipped at any step.
InvFifo == \A i \in 1..Len(Allocation) :
  LET usedBefore == {Allocation[j] : j \in 1..(i-1)}
      available == {j \in 1..Len(Stock(bq)) : Stock(bq)[j] \notin usedBefore /\
        Product(Stock(bq)[j][1]) = Product(Demand(oq, voided)[i][1]) /\ Effective(Stock(bq)[j][1], Demand(oq, voided)[i][1], kind)}
  IN IF Allocation[i][1] = 0 THEN available = {}
     ELSE /\ Allocation[i] \notin usedBefore
          /\ \E j \in available : Stock(bq)[j] = Allocation[i] /\ \A k \in available : j <= k
=============================================================================
