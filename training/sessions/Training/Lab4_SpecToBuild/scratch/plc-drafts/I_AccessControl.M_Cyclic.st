// POU: M_Cyclic  KIND: INTERFACE METHOD of I_AccessControl  FOLDER: Interfaces
// Call once per cycle: expires authorisations after tAuthTimeout and publishes the authorisation flags.
METHOD M_Cyclic : BOOL
VAR_INPUT
	fDt : LREAL;   // task cycle time, s
END_VAR
// ---- IMPLEMENTATION ----
