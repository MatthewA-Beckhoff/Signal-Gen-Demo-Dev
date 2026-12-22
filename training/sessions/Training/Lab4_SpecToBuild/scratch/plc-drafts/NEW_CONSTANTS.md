# Constants to add to GVL_Const

None required. The drafts use only existing constants:
NUM_CARS, MIN_FLOORS, MAX_FLOORS, LOBBY_FLOOR, NO_FLOOR, HALL_PANEL, PIN_LEN,
G_STANDARD, PERCENT_FULL_SCALE, POSITION_EPSILON, ACCEL_EPSILON.

Remaining numeric literals are formula coefficients (same style as FB_MotionProfile's /2, /6):
- FB_ZonedSpreadParking.M_ParkingFloors: zone-centre formula `2 + ((2k - 1) * nRest) / (2 * nZones)`
  (written as `LOBBY_FLOOR + 1 + ...`).
- FB_EtaDispatch.M_TripTime: S-curve closed form (2, 4, 1.0/3.0 cube root).
