// POU: FB_PinAccess  KIND: FB  FOLDER: Access
// PIN authorisation (PH-3): the PIN is compared with GVL_Param.stParam.sPenthousePin. An authorisation is valid for
// one call (M_Consume) or until tAuthTimeout. Simulates a key switch; not real security (SPEC §15.7).
// Panel ids: GVL_Const.HALL_PANEL (0) and car panels 1..NUM_CARS, so one array covers both.
FUNCTION_BLOCK FB_PinAccess IMPLEMENTS I_AccessControl
VAR
	aAuthorised : ARRAY[GVL_Const.HALL_PANEL..GVL_Const.NUM_CARS] OF BOOL;
	aAge        : ARRAY[GVL_Const.HALL_PANEL..GVL_Const.NUM_CARS] OF LREAL;   // s since authorisation
END_VAR
// ---- IMPLEMENTATION ----
