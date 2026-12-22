// POU: M_TripTime  KIND: METHOD of FB_EtaDispatch  FOLDER: Group
// Time in s of a jerk-limited trip over fDistance from standstill to standstill, with the current motion parameters.
// Closed form of the fastest symmetric S-curve; continuous and rising in fDistance. 0 for no distance.
METHOD M_TripTime : LREAL
VAR_INPUT
	fDistance   : LREAL;   // m, sign ignored
END_VAR
VAR
	fD          : LREAL;   // m
	fV          : LREAL;   // rated speed, m/s
	fA          : LREAL;   // peak acceleration actually reachable, m/s²
	fJ          : LREAL;   // jerk, m/s³
	fAccelTime  : LREAL;   // s from standstill to fV
	fDFull      : LREAL;   // shortest trip that reaches fV, m
	fDJerkOnly  : LREAL;   // longest trip that never reaches fA, m
	fVPeak      : LREAL;   // m/s
	fTj         : LREAL;   // s
END_VAR
// ---- IMPLEMENTATION ----
fD := ABS(fDistance);
fV := GVL_Param.stParam.fRatedSpeed;
fJ := GVL_Param.stParam.fJerk;
IF fD <= GVL_Const.POSITION_EPSILON OR fV <= 0 OR fJ <= 0 THEN
	RETURN;
END_IF
// Same limit as MAIN (MOT-4); with a low rated speed the ramp to fV peaks at SQRT(fV * fJ) instead.
fA := MIN(MIN(GVL_Param.stParam.fAccel, GVL_Param.stParam.fGLimit * GVL_Const.G_STANDARD), SQRT(fV * fJ));
IF fA <= GVL_Const.ACCEL_EPSILON THEN
	RETURN;
END_IF

fAccelTime := fV / fA + fA / fJ;
fDFull := fV * fAccelTime;
fDJerkOnly := 2 * fA * fA * fA / (fJ * fJ);

IF fD >= fDFull THEN
	// accelerate to fV, cruise, brake
	M_TripTime := fD / fV + fAccelTime;
ELSIF fD >= fDJerkOnly THEN
	// peak speed below fV, constant acceleration still reached: fVPeak² + fVPeak * fA² / fJ - fA * fD = 0
	fVPeak := (SQRT(fA * fA * fA * fA / (fJ * fJ) + 4 * fA * fD) - fA * fA / fJ) / 2;
	M_TripTime := fD / fVPeak + fVPeak / fA + fA / fJ;
ELSE
	// four jerk ramps of fTj each: fD = 2 * fJ * fTj³
	fTj := EXPT(fD / (2 * fJ), 1.0 / 3.0);
	M_TripTime := 4 * fTj;
END_IF
