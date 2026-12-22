// POU: FB_ZonedSpreadParking  KIND: FB  FOLDER: Group
// Zoned-spread parking (PARK-2/3): one car at the lobby, the others at the middle floor of NUM_CARS - 1 equal zones
// over floors 2..nFloors, never at the penthouse. Candidates are matched to the free parking floors with minimal
// total travel by trying every order of the free floors (nSlots! cases, 24 for 4 cars; fine up to about 6 cars).
// Only candidates are considered: busy or not-yet-idle cars neither occupy nor get a parking floor.
FUNCTION_BLOCK FB_ZonedSpreadParking IMPLEMENTS I_ParkingStrategy
VAR
END_VAR
// ---- IMPLEMENTATION ----
