// POU: M_Publish  KIND: METHOD of FB_PinAccess  FOLDER: Access
// Copies the authorisation flags to the ADS state (stDiag.bHallAuthorised, aCar[n].bAuthorised).
METHOD PRIVATE M_Publish : BOOL
VAR
	nCar : INT;
END_VAR
// ---- IMPLEMENTATION ----
GVL_Api.stState.stDiag.bHallAuthorised := aAuthorised[GVL_Const.HALL_PANEL];
FOR nCar := 1 TO GVL_Const.NUM_CARS DO
	GVL_Api.stState.aCar[nCar].bAuthorised := aAuthorised[nCar];
END_FOR
M_Publish := TRUE;
