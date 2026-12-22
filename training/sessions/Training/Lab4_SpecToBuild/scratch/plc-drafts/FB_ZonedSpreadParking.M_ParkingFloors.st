// POU: M_ParkingFloors  KIND: METHOD of FB_ZonedSpreadParking  FOLDER: Group
// The NUM_CARS parking floors for this building (PARK-2/PH-6); floors repeat when nFloors < NUM_CARS. FALSE if nFloors is out of range.
METHOD M_ParkingFloors : BOOL
VAR_INPUT
	nFloors    : INT;
	nPenthouse : INT;                                       // 0 or > nFloors: no penthouse
END_VAR
VAR_IN_OUT
	aFloor     : ARRAY[1..GVL_Const.NUM_CARS] OF INT;
END_VAR
VAR
	nZones     : INT;
	nRest      : INT;                                       // floors above the lobby
	nTry       : INT;
	nDist      : INT;
	bFound     : BOOL;
	i          : INT;
	k          : INT;
END_VAR
// ---- IMPLEMENTATION ----
IF nFloors < GVL_Const.MIN_FLOORS OR nFloors > GVL_Const.MAX_FLOORS THEN
	RETURN;
END_IF

// Slot 1 is the lobby; slot k + 1 is the middle floor of zone k when floors 2..nFloors are cut into nZones equal zones:
// floor = 2 + TRUNC((2k - 1) * nRest / (2 * nZones)), integer division (zone centre rounded half up).
aFloor[1] := GVL_Const.LOBBY_FLOOR;
nZones := GVL_Const.NUM_CARS - 1;
nRest := nFloors - GVL_Const.LOBBY_FLOOR;
FOR k := 1 TO nZones DO
	aFloor[k + 1] := GVL_Const.LOBBY_FLOOR + 1 + ((2 * k - 1) * nRest) / (2 * nZones);
END_FOR

// PH-6: a slot on the penthouse moves to the nearest floor that is not the penthouse and not in use, preferring below;
// if every other floor is in use, it shares the nearest one.
IF nPenthouse >= GVL_Const.LOBBY_FLOOR AND nPenthouse <= nFloors THEN
	FOR i := 1 TO GVL_Const.NUM_CARS DO
		IF aFloor[i] = nPenthouse THEN
			bFound := FALSE;
			FOR nDist := 1 TO nFloors DO
				IF NOT bFound THEN
					nTry := nPenthouse - nDist;
					IF nTry >= GVL_Const.LOBBY_FLOOR AND NOT M_IsUsed(nFloor := nTry, aFloor := aFloor) THEN
						bFound := TRUE;
					ELSE
						nTry := nPenthouse + nDist;
						bFound := nTry <= nFloors AND NOT M_IsUsed(nFloor := nTry, aFloor := aFloor);
					END_IF
				END_IF
			END_FOR
			IF NOT bFound THEN
				IF nPenthouse > GVL_Const.LOBBY_FLOOR THEN
					nTry := nPenthouse - 1;
				ELSE
					nTry := nPenthouse + 1;
				END_IF
			END_IF
			aFloor[i] := nTry;
		END_IF
	END_FOR
END_IF
M_ParkingFloors := TRUE;
