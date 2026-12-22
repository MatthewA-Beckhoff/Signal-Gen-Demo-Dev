// POU: M_Targets  KIND: METHOD of FB_ZonedSpreadParking  FOLDER: Group
// Parking floor for every candidate car in aTarget (0 for non-candidates). FALSE if nFloors is out of range.
METHOD M_Targets : BOOL
VAR_INPUT
	nFloors    : INT;                                       // active floor count
	nPenthouse : INT;                                       // active penthouse floor, 0 = none
	aCarFloor  : ARRAY[1..GVL_Const.NUM_CARS] OF INT;       // current floor of each car
	aCandidate : ARRAY[1..GVL_Const.NUM_CARS] OF BOOL;      // car is a parking candidate (PARK-1)
END_VAR
VAR_IN_OUT
	aTarget    : ARRAY[1..GVL_Const.NUM_CARS] OF INT;
END_VAR
VAR
	aPark      : ARRAY[1..GVL_Const.NUM_CARS] OF INT;       // parking floor of each slot
	aSlotUsed  : ARRAY[1..GVL_Const.NUM_CARS] OF BOOL;
	aCar       : ARRAY[1..GVL_Const.NUM_CARS] OF INT;       // candidates still to be matched (car index)
	aSlot      : ARRAY[1..GVL_Const.NUM_CARS] OF INT;       // free slots (slot index)
	aPerm      : ARRAY[1..GVL_Const.NUM_CARS] OF INT;       // order of the free slots under test
	aBest      : ARRAY[1..GVL_Const.NUM_CARS] OF INT;
	nCars      : INT;
	nSlots     : INT;
	nCost      : INT;                                       // total travel, floors
	nBestCost  : INT;
	bHaveBest  : BOOL;
	bFound     : BOOL;
	bMore      : BOOL;
	i          : INT;
	j          : INT;
	k          : INT;
END_VAR
// ---- IMPLEMENTATION ----
FOR i := 1 TO GVL_Const.NUM_CARS DO
	aTarget[i] := GVL_Const.NO_FLOOR;
END_FOR
IF NOT M_ParkingFloors(nFloors := nFloors, nPenthouse := nPenthouse, aFloor := aPark) THEN
	RETURN;
END_IF

// PARK-3: a candidate standing on a free parking floor keeps it (never worse for the total travel)
FOR i := 1 TO GVL_Const.NUM_CARS DO
	IF aCandidate[i] THEN
		bFound := FALSE;
		FOR j := 1 TO GVL_Const.NUM_CARS DO
			IF NOT bFound AND NOT aSlotUsed[j] AND aPark[j] = aCarFloor[i] THEN
				aSlotUsed[j] := TRUE;
				aTarget[i] := aPark[j];
				bFound := TRUE;
			END_IF
		END_FOR
		IF NOT bFound THEN
			nCars := nCars + 1;
			aCar[nCars] := i;
		END_IF
	END_IF
END_FOR

FOR j := 1 TO GVL_Const.NUM_CARS DO
	IF NOT aSlotUsed[j] THEN
		nSlots := nSlots + 1;
		aSlot[nSlots] := j;
		aPerm[nSlots] := nSlots;
	END_IF
END_FOR

// nCars <= nSlots always holds: every kept car used one slot and there are NUM_CARS of each.
// Each order of the free slots assigns its first nCars entries to the remaining candidates.
IF nCars > 0 THEN
	bMore := TRUE;
	WHILE bMore DO
		nCost := 0;
		FOR k := 1 TO nCars DO
			nCost := nCost + ABS(aCarFloor[aCar[k]] - aPark[aSlot[aPerm[k]]]);
		END_FOR
		IF NOT bHaveBest OR nCost < nBestCost THEN
			nBestCost := nCost;
			aBest := aPerm;
			bHaveBest := TRUE;
		END_IF
		bMore := M_NextPermutation(nCount := nSlots, aPerm := aPerm);
	END_WHILE
	FOR k := 1 TO nCars DO
		aTarget[aCar[k]] := aPark[aSlot[aBest[k]]];
	END_FOR
END_IF
M_Targets := TRUE;
