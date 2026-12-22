// POU: M_Cyclic  KIND: METHOD of FB_PinAccess  FOLDER: Access
// Call once per cycle: expires authorisations after tAuthTimeout and publishes the authorisation flags.
METHOD M_Cyclic : BOOL
VAR_INPUT
	fDt      : LREAL;   // task cycle time, s
END_VAR
VAR
	fTimeout : LREAL;   // s
	nPanel   : INT;
END_VAR
// ---- IMPLEMENTATION ----
fTimeout := F_TimeToSeconds(GVL_Param.stParam.tAuthTimeout);
FOR nPanel := GVL_Const.HALL_PANEL TO GVL_Const.NUM_CARS DO
	IF aAuthorised[nPanel] THEN
		aAge[nPanel] := aAge[nPanel] + fDt;
		IF aAge[nPanel] >= fTimeout THEN
			aAuthorised[nPanel] := FALSE;
			aAge[nPanel] := 0;
			GVL_Api.stState.stDiag.nAuthTimeouts := GVL_Api.stState.stDiag.nAuthTimeouts + 1;
		END_IF
	END_IF
END_FOR
M_Publish();
M_Cyclic := TRUE;
