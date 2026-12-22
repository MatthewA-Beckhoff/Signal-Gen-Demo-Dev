// POU: M_Cost  KIND: METHOD of FB_EtaDispatch  FOLDER: Group
// Estimated cost in seconds for stCar to serve a hall call, from the route the car side computed.
METHOD M_Cost : LREAL
VAR_INPUT
	stCar          : ST_CarView;
	nStops         : INT;     // stops the car makes before reaching the call
	fRouteDistance : LREAL;   // m along the car's route to the call, including any run to its farthest request and back
	bReverse       : BOOL;    // the car must reverse to serve the call
	nPriority      : INT;     // PRI-1 priority of the call
END_VAR
VAR
	fCost          : LREAL;   // s
	fLoadFraction  : LREAL;   // 0 at empty .. 1 at full load
END_VAR
// ---- IMPLEMENTATION ----
// The route is costed as one continuous trip; the stop penalty covers the extra braking, doors and dwell of each stop.
fCost := M_TripTime(fDistance := fRouteDistance)
	+ INT_TO_LREAL(MAX(0, nStops)) * F_TimeToSeconds(GVL_Param.stParam.tStopPenalty);

IF bReverse THEN
	fCost := fCost + F_TimeToSeconds(GVL_Param.stParam.tReversePenalty);
END_IF

IF GVL_Param.stParam.fFullLoadPercent > 0 THEN
	fLoadFraction := LIMIT(0.0, stCar.fLoadRatio * GVL_Const.PERCENT_FULL_SCALE / GVL_Param.stParam.fFullLoadPercent, 1.0);
ELSIF stCar.fLoadRatio > 0 THEN
	fLoadFraction := 1.0;
END_IF
fCost := fCost + fLoadFraction * F_TimeToSeconds(GVL_Param.stParam.tLoadPenaltyMax);

fCost := fCost - INT_TO_LREAL(MAX(0, nPriority)) * GVL_Param.stParam.fPriorityCostWeight;
M_Cost := fCost;
