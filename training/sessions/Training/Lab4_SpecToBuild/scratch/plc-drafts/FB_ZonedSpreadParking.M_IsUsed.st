// POU: M_IsUsed  KIND: METHOD of FB_ZonedSpreadParking  FOLDER: Group
// TRUE if any slot of aFloor is nFloor.
METHOD PRIVATE M_IsUsed : BOOL
VAR_INPUT
	nFloor : INT;
END_VAR
VAR_IN_OUT
	aFloor : ARRAY[1..GVL_Const.NUM_CARS] OF INT;
END_VAR
VAR
	i      : INT;
END_VAR
// ---- IMPLEMENTATION ----
FOR i := 1 TO GVL_Const.NUM_CARS DO
	IF aFloor[i] = nFloor THEN
		M_IsUsed := TRUE;
	END_IF
END_FOR
