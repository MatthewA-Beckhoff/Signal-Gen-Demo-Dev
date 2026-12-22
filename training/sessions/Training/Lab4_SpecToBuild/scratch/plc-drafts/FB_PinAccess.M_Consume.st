// POU: M_Consume  KIND: METHOD of FB_PinAccess  FOLDER: Access
// Uses up the authorisation of nPanel for one call; TRUE if there was one.
METHOD M_Consume : BOOL
VAR_INPUT
	nPanel : INT;
END_VAR
// ---- IMPLEMENTATION ----
IF NOT M_ValidPanel(nPanel := nPanel) THEN
	RETURN;
END_IF
M_Consume := aAuthorised[nPanel];
aAuthorised[nPanel] := FALSE;
aAge[nPanel] := 0;
M_Publish();
