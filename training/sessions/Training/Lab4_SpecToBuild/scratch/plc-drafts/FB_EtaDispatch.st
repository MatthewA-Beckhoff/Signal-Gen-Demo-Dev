// POU: FB_EtaDispatch  KIND: FB  FOLDER: Group
// ETA dispatch cost (DSP-2): travel time by the motion profile + tStopPenalty per planned stop + tReversePenalty
// + load penalty (0 at empty, tLoadPenaltyMax at fFullLoadPercent) - nPriority * fPriorityCostWeight. Seconds.
FUNCTION_BLOCK FB_EtaDispatch IMPLEMENTS I_DispatchStrategy
VAR
END_VAR
// ---- IMPLEMENTATION ----
