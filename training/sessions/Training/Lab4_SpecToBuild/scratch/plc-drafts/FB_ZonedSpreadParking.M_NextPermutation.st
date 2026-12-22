// POU: M_NextPermutation  KIND: METHOD of FB_ZonedSpreadParking  FOLDER: Group
// Rearranges aPerm[1..nCount] into its next lexicographic order (iterative); FALSE after the last one.
METHOD PRIVATE M_NextPermutation : BOOL
VAR_INPUT
	nCount : INT;
END_VAR
VAR_IN_OUT
	aPerm  : ARRAY[1..GVL_Const.NUM_CARS] OF INT;
END_VAR
VAR
	i      : INT;
	j      : INT;
	nTmp   : INT;
	bFound : BOOL;
END_VAR
// ---- IMPLEMENTATION ----
// Rightmost i with aPerm[i] < aPerm[i + 1]; none means the order is already the last one
i := nCount - 1;
WHILE i >= 1 AND NOT bFound DO
	IF aPerm[i] < aPerm[i + 1] THEN
		bFound := TRUE;
	ELSE
		i := i - 1;
	END_IF
END_WHILE
IF NOT bFound THEN
	RETURN;
END_IF

// Swap with the rightmost larger entry, then reverse the tail
j := nCount;
WHILE aPerm[j] <= aPerm[i] DO
	j := j - 1;
END_WHILE
nTmp := aPerm[i];
aPerm[i] := aPerm[j];
aPerm[j] := nTmp;

i := i + 1;
j := nCount;
WHILE i < j DO
	nTmp := aPerm[i];
	aPerm[i] := aPerm[j];
	aPerm[j] := nTmp;
	i := i + 1;
	j := j - 1;
END_WHILE
M_NextPermutation := TRUE;
