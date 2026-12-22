// POU: M_Cost  KIND: INTERFACE METHOD of I_DispatchStrategy  FOLDER: Interfaces
// Estimated cost in seconds for stCar to serve a hall call, from the route the car side computed.
METHOD M_Cost : LREAL
VAR_INPUT
	stCar          : ST_CarView;
	nStops         : INT;     // stops the car makes before reaching the call
	fRouteDistance : LREAL;   // m along the car's route to the call, including any run to its farthest request and back
	bReverse       : BOOL;    // the car must reverse to serve the call
	nPriority      : INT;     // PRI-1 priority of the call
END_VAR
// ---- IMPLEMENTATION ----
