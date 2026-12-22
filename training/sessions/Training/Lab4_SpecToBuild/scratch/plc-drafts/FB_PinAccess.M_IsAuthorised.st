// POU: M_IsAuthorised  KIND: METHOD of FB_PinAccess  FOLDER: Access
// TRUE while nPanel holds an unused, unexpired authorisation.
METHOD M_IsAuthorised : BOOL
VAR_INPUT
	nPanel : INT;
END_VAR
// ---- IMPLEMENTATION ----
IF M_ValidPanel(nPanel := nPanel) THEN
	M_IsAuthorised := aAuthorised[nPanel];
END_IF
