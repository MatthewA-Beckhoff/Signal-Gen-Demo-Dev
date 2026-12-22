// POU: M_Targets  KIND: INTERFACE METHOD of I_ParkingStrategy  FOLDER: Interfaces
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
// ---- IMPLEMENTATION ----
