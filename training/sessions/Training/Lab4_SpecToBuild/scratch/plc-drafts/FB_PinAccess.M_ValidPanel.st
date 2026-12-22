// POU: M_ValidPanel  KIND: METHOD of FB_PinAccess  FOLDER: Access
// TRUE if nPanel is the penthouse hall panel or a car panel.
METHOD PRIVATE M_ValidPanel : BOOL
VAR_INPUT
	nPanel : INT;
END_VAR
// ---- IMPLEMENTATION ----
M_ValidPanel := nPanel >= GVL_Const.HALL_PANEL AND nPanel <= GVL_Const.NUM_CARS;
