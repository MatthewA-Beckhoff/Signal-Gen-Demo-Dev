// POU: M_Authorise  KIND: INTERFACE METHOD of I_AccessControl  FOLDER: Interfaces
// Checks sPin and authorises nPanel if it is right; a wrong PIN returns FALSE and counts in stDiag.nWrongPinCount.
METHOD M_Authorise : BOOL
VAR_INPUT
	nPanel : INT;
	sPin   : STRING(GVL_Const.PIN_LEN);
END_VAR
// ---- IMPLEMENTATION ----
