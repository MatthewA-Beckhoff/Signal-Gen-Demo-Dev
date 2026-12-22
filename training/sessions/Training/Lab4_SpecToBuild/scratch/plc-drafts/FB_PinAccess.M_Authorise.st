// POU: M_Authorise  KIND: METHOD of FB_PinAccess  FOLDER: Access
// Checks sPin and authorises nPanel if it is right; a wrong PIN returns FALSE and counts in stDiag.nWrongPinCount.
METHOD M_Authorise : BOOL
VAR_INPUT
	nPanel : INT;
	sPin   : STRING(GVL_Const.PIN_LEN);
END_VAR
// ---- IMPLEMENTATION ----
IF NOT M_ValidPanel(nPanel := nPanel) THEN
	RETURN;
END_IF
IF sPin = GVL_Param.stParam.sPenthousePin THEN
	aAuthorised[nPanel] := TRUE;
	aAge[nPanel] := 0;
	M_Authorise := TRUE;
ELSE
	GVL_Api.stState.stDiag.nWrongPinCount := GVL_Api.stState.stDiag.nWrongPinCount + 1;
END_IF
M_Publish();
