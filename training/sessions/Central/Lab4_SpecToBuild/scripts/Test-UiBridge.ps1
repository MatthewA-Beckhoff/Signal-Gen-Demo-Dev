<#
.SYNOPSIS
  Tests the elevator UI bridge (ui/server.js) over HTTP: config, status rate, every whitelisted input,
  rejection of everything else, and the hold watchdog.

.DESCRIPTION
  Works against the real PLC and against `node server.js --mock`. Start the bridge first.
  Inputs are written through POST /api/input only and observed through GET /api/status, within
  -SettleMs (default 500 ms) where the effect is observable. Everything the test changes (time scale,
  obstruction, out of service, scenario number, holds) is restored in a finally block.
  Exit code 0 = no FAIL (SKIP is allowed), 1 = at least one FAIL.

  PowerShell 5.1 and 7.

.PARAMETER BaseUrl
  Bridge address, default http://127.0.0.1:8080.

.EXAMPLE
  .\Test-UiBridge.ps1
  .\Test-UiBridge.ps1 -BaseUrl http://127.0.0.1:8080 -SettleMs 500
#>
[CmdletBinding()]
param(
    [string]$BaseUrl = 'http://127.0.0.1:8080',
    [int]$SettleMs = 500,
    [int]$IdleWaitSec = 90
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Add-Type -AssemblyName System.Net.Http

$BaseUrl = $BaseUrl.TrimEnd('/')
$script:Http = New-Object System.Net.Http.HttpClient
$script:Http.Timeout = [TimeSpan]::FromSeconds(5)
$script:Results = New-Object System.Collections.ArrayList
$Inv = [System.Globalization.CultureInfo]::InvariantCulture

# ---------------------------------------------------------------------------------------------- helpers

function Add-Result {
    param([string]$Name, [ValidateSet('PASS', 'FAIL', 'SKIP')][string]$Status, [string]$Detail = '')
    [void]$script:Results.Add([pscustomobject]@{ Test = $Name; Result = $Status; Detail = $Detail })
    $color = 'Green'
    if ($Status -eq 'FAIL') { $color = 'Red' } elseif ($Status -eq 'SKIP') { $color = 'Yellow' }
    Write-Host ('{0,-4} {1}  {2}' -f $Status, $Name, $Detail) -ForegroundColor $color
}

function Assert-Result {
    param([string]$Name, [bool]$Ok, [string]$Detail = '')
    if ($Ok) { Add-Result $Name 'PASS' $Detail } else { Add-Result $Name 'FAIL' $Detail }
}

function Invoke-Api {
    # Returns @{ Code; Text; Json }. Never throws on HTTP error codes.
    param([string]$Method = 'GET', [string]$Path, [string]$Body = $null, [string]$ContentType = 'application/json')
    $uri = $BaseUrl + $Path
    try {
        if ($Method -eq 'GET') {
            $resp = $script:Http.GetAsync($uri).GetAwaiter().GetResult()
        } else {
            $content = New-Object System.Net.Http.StringContent($Body, [System.Text.Encoding]::UTF8, $ContentType)
            $resp = $script:Http.PostAsync($uri, $content).GetAwaiter().GetResult()
        }
        $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        $json = $null
        if ($text -and $text.TrimStart().StartsWith('{')) { try { $json = $text | ConvertFrom-Json } catch { $json = $null } }
        return [pscustomobject]@{ Code = [int]$resp.StatusCode; Text = $text; Json = $json }
    } catch {
        return [pscustomobject]@{ Code = 0; Text = $_.Exception.Message; Json = $null }
    }
}

function ConvertTo-JsonValue {
    param($Value)
    if ($null -eq $Value) { return 'null' }
    if ($Value -is [bool]) { if ($Value) { return 'true' } else { return 'false' } }
    if ($Value -is [string]) { return ($Value | ConvertTo-Json -Compress) }
    if ($Value -is [ValueType]) { return [string]::Format($Inv, '{0}', $Value) }
    throw "unsupported value type $($Value.GetType().Name)"
}

function Set-Input {
    # POST /api/input. Returns the Invoke-Api result.
    param([string]$Name, $Value)
    $body = '{"name":' + (ConvertTo-JsonValue $Name) + ',"value":' + (ConvertTo-JsonValue $Value) + '}'
    return Invoke-Api -Method POST -Path '/api/input' -Body $body
}

function Get-Snapshot {
    # One GET /api/status. Returns the parsed response, or $null when unreachable.
    $r = Invoke-Api -Path '/api/status'
    if ($r.Code -ne 200 -or $null -eq $r.Json) { return $null }
    return $r.Json
}

function Wait-Until {
    # Polls /api/status every 40 ms until the condition returns $true. Returns @{ Ok; Ms; Snap }.
    param([scriptblock]$Condition, [int]$TimeoutMs = 500)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $snap = $null
    do {
        $snap = Get-Snapshot
        if ($null -ne $snap) {
            $ok = $false
            try { $ok = [bool](& $Condition $snap) } catch { $ok = $false }
            if ($ok) { return [pscustomobject]@{ Ok = $true; Ms = [int]$sw.ElapsedMilliseconds; Snap = $snap } }
        }
        Start-Sleep -Milliseconds 40
    } while ($sw.ElapsedMilliseconds -lt $TimeoutMs)
    return [pscustomobject]@{ Ok = $false; Ms = [int]$sw.ElapsedMilliseconds; Snap = $snap }
}

function Test-Written {
    param([string]$Name, $Value)
    $r = Set-Input $Name $Value
    if ($r.Code -ne 200) { Add-Result "write $Name" 'FAIL' "HTTP $($r.Code): $($r.Text)"; return $false }
    return $true
}

function Get-ArrayItem { param($Array, [int]$PlcIndex) return @($Array)[$PlcIndex - 1] }

function Find-FarFloor {
    # Floor from $Candidates (PLC indexes) that is furthest from every car and whose lamp is not lit.
    param($Status, [int[]]$Candidates, [string]$LampArray)
    $best = 0; $bestDist = -1
    foreach ($f in $Candidates) {
        if (Get-ArrayItem $Status.stGroup.$LampArray $f) { continue }
        $d = 1000
        foreach ($c in @($Status.aCar)) { $d = [Math]::Min($d, [Math]::Abs([int]$c.nFloor - $f)) }
        if ($d -gt $bestDist) { $bestDist = $d; $best = $f }
    }
    return $best
}

function Wait-IdleCar {
    # A car standing still with closed doors, in service. Returns its 1-based number or 0.
    param([int]$TimeoutSec)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
        $snap = Get-Snapshot
        if ($null -ne $snap) {
            $cars = @($snap.status.aCar)
            for ($i = 0; $i -lt $cars.Count; $i++) {
                $c = $cars[$i]
                if ($c.eDoorState.name -eq 'Closed' -and [Math]::Abs([double]$c.fVelocity) -lt 0.001 -and -not $c.bOutOfService -and $c.bDoorsClosedLocked) { return ($i + 1) }
            }
        }
        Start-Sleep -Milliseconds 250
    }
    return 0
}

function Get-Car { param($Snap, [int]$Car) return @($Snap.status.aCar)[$Car - 1] }

# ---------------------------------------------------------------------------------------------- start

Write-Host "Test-UiBridge against $BaseUrl" -ForegroundColor Cyan

$cfgResp = Invoke-Api -Path '/api/config'
if ($cfgResp.Code -ne 200 -or $null -eq $cfgResp.Json) {
    Add-Result 'GET /api/config reachable' 'FAIL' "HTTP $($cfgResp.Code): $($cfgResp.Text)"
    Write-Host 'Cannot continue without a config.' -ForegroundColor Red
    $script:Results | Format-Table -AutoSize -Wrap
    exit 1
}
$cfg = $cfgResp.Json.config
$nF = [int]$cfg.nFloors
$nC = [int]$cfg.nCars
$nS = [int]$cfg.nScenarios

# remember values to restore
$origSnap = Get-Snapshot
$origScale = 1.0
$origScenario = 0
if ($null -ne $origSnap) {
    $origScale = [double]$origSnap.status.fTimeScale
    $origScenario = [int]$origSnap.status.stScenario.nScenario
}
$touchedHolds = New-Object System.Collections.ArrayList

try {

# ---------------------------------------------------------------------------------------------- 1 config
$labels = @($cfg.aFloorLabel); $themes = @($cfg.aFloorTheme); $scn = @($cfg.aScenarioName)
Assert-Result 'config: floors, cars' (($nF -ge 2) -and ($nC -ge 1)) "nFloors=$nF nCars=$nC nLobby=$($cfg.nLobby) floorHeight=$($cfg.fFloorHeight)"
Assert-Result 'config: floor labels' ($labels.Count -eq $nF) "$($labels.Count) labels: $($labels -join ',')"
$themeNames = @($themes | ForEach-Object { if ($_ -is [string]) { $_ } else { $_.name } })
$evil = @(); for ($i = 0; $i -lt $themeNames.Count; $i++) { if ($themeNames[$i] -eq 'Evil') { $evil += $labels[$i] } }
Assert-Result 'config: floor themes' (($themeNames.Count -eq $nF) -and ($themeNames -contains 'Normal')) "$($themeNames.Count) themes, Evil floors: $($evil -join ',')"
Assert-Result 'config: time scale range, scenarios' (([double]$cfg.fTimeScaleMin -lt [double]$cfg.fTimeScaleMax) -and ($scn.Count -eq $nS) -and ($nS -ge 1)) "scale $($cfg.fTimeScaleMin)..$($cfg.fTimeScaleMax), $nS scenarios"

# ---------------------------------------------------------------------------------------------- 2 status shape and rate
$snap = Get-Snapshot
if ($null -eq $snap) { Add-Result 'status: reachable' 'FAIL' 'no /api/status' ; throw 'no status' }
$st = $snap.status
$shapeOk = ($snap.connected -eq $true) -and (@($st.aCar).Count -eq $nC) -and (@($st.aCar[0].aCarCallLamp).Count -eq $nF) -and
    (@($st.stGroup.aHallUpLamp).Count -eq $nF) -and (@($st.stGroup.aHallDownCar).Count -eq $nF) -and (@($st.stScenario.aResult).Count -eq $nS) -and
    ($null -ne $st.stTask) -and ($null -ne $snap.epoch)
Assert-Result 'status: shape (cars, floors, scenarios, task)' $shapeOk "epoch=$($snap.epoch) simTime=$($st.fSimTime) cars=$(@($st.aCar).Count)"

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$bad = 0
for ($i = 0; $i -lt 20; $i++) { $r = Invoke-Api -Path '/api/status'; if ($r.Code -ne 200) { $bad++ } }
$avg = $sw.Elapsed.TotalMilliseconds / 20.0
$hz = 1000.0 / [Math]::Max($avg, 0.001)
Assert-Result 'status: rate >= 5 Hz (20 sequential requests)' (($bad -eq 0) -and ($avg -le 200)) ('avg {0:N1} ms per request = {1:N0} Hz, {2} failed' -f $avg, $hz, $bad)

# ---------------------------------------------------------------------------------------------- 3 time scale
$ok = Test-Written 'GVL_Sim.fTimeScale' 2.5
if ($ok) {
    $w = Wait-Until { param($s) [Math]::Abs([double]$s.status.fTimeScale - 2.5) -lt 1e-6 } $SettleMs
    Assert-Result 'input: time scale 2.5 -> fTimeScale' $w.Ok "$($w.Ms) ms"
}
$fast = [double]$cfg.fTimeScaleMax
$ok = Test-Written 'GVL_Sim.fTimeScale' $fast
if ($ok) {
    $w = Wait-Until { param($s) [Math]::Abs([double]$s.status.fTimeScale - $fast) -lt 1e-6 } $SettleMs
    Assert-Result "input: time scale max ($fast) -> fTimeScale (used for the rest)" $w.Ok "$($w.Ms) ms"
}

# ---------------------------------------------------------------------------------------------- 4 hall calls
$snap = Get-Snapshot
$f = Find-FarFloor $snap.status (1..($nF - 1)) 'aHallUpLamp'
$hallUpFloor = $f
if ($f -eq 0) { Add-Result 'input: hall Up tap' 'SKIP' 'every Up lamp already lit' } else {
    $served0 = [double]$snap.status.stGroup.nCallsServed
    if (Test-Written "GVL_Sim.aHallUp[$f].bTap" $true) {
        $w = Wait-Until { param($s) (Get-ArrayItem $s.status.stGroup.aHallUpLamp $f) -or ([double]$s.status.stGroup.nCallsServed -gt $served0) } $SettleMs
        $car = 0; if ($w.Ok) { $car = [int](Get-ArrayItem $w.Snap.status.stGroup.aHallUpCar $f) }
        Assert-Result "input: hall Up tap floor $($labels[$f-1]) -> lamp lit" $w.Ok "$($w.Ms) ms, assigned car $car"
    }
}
$f = Find-FarFloor $snap.status (2..$nF) 'aHallDownLamp'
$hallDownFloor = $f
if ($f -eq 0) { Add-Result 'input: hall Down tap' 'SKIP' 'every Down lamp already lit' } else {
    $served0 = [double]$snap.status.stGroup.nCallsServed
    if (Test-Written "GVL_Sim.aHallDown[$f].bTap" $true) {
        $w = Wait-Until { param($s) (Get-ArrayItem $s.status.stGroup.aHallDownLamp $f) -or ([double]$s.status.stGroup.nCallsServed -gt $served0) } $SettleMs
        $car = 0; if ($w.Ok) { $car = [int](Get-ArrayItem $w.Snap.status.stGroup.aHallDownCar $f) }
        Assert-Result "input: hall Down tap floor $($labels[$f-1]) -> lamp lit" $w.Ok "$($w.Ms) ms, assigned car $car"
    }
}

# hold inputs are accepted for hall buttons (written TRUE then FALSE at once; the floors are already called)
if ($hallUpFloor -gt 0) {
    $n1 = "GVL_Sim.aHallUp[$hallUpFloor].bHold"
    $a = Test-Written $n1 $true; $b = Test-Written $n1 $false
    Assert-Result 'input: hall Up bHold TRUE then FALSE accepted' ($a -and $b) $n1
}
if ($hallDownFloor -gt 0) {
    $n1 = "GVL_Sim.aHallDown[$hallDownFloor].bHold"
    $a = Test-Written $n1 $true; $b = Test-Written $n1 $false
    Assert-Result 'input: hall Down bHold TRUE then FALSE accepted' ($a -and $b) $n1
}

# ---------------------------------------------------------------------------------------------- 5 car floor buttons
for ($c = 1; $c -le $nC; $c++) {
    $snap = Get-Snapshot
    $car = Get-Car $snap $c
    if ($car.bOutOfService) { Add-Result "input: car $c floor tap" 'SKIP' 'car out of service'; continue }
    $best = 0; $bestD = -1
    for ($f = 1; $f -le $nF; $f++) {
        if (Get-ArrayItem $car.aCarCallLamp $f) { continue }
        $d = [Math]::Abs([int]$car.nFloor - $f)
        if ($d -gt $bestD) { $bestD = $d; $best = $f }
    }
    if ($best -eq 0) { Add-Result "input: car $c floor tap" 'SKIP' 'all car call lamps lit'; continue }
    $f = $best
    if (Test-Written "GVL_Sim.aCar[$c].aFloor[$f].bTap" $true) {
        $cc = $c
        $w = Wait-Until { param($s) (Get-ArrayItem (Get-Car $s $cc).aCarCallLamp $f) } $SettleMs
        Assert-Result "input: car $c floor $($labels[$f-1]) tap -> car call lamp lit" $w.Ok "$($w.Ms) ms (car was at floor $($car.nFloor))"
    }
    if ($c -eq 1) {
        $n1 = "GVL_Sim.aCar[1].aFloor[$f].bHold"
        $a = Test-Written $n1 $true; $b = Test-Written $n1 $false
        Assert-Result 'input: car floor bHold TRUE then FALSE accepted' ($a -and $b) $n1
    }
}

# ---------------------------------------------------------------------------------------------- 6 door open hold (time scale max)
$car = Wait-IdleCar $IdleWaitSec
if ($car -eq 0) {
    Add-Result 'input: Door Open bHold -> doors open and stay open' 'SKIP' "no car with closed doors within $IdleWaitSec s"
} else {
    $name = "GVL_Sim.aCar[$car].stDoorOpen.bHold"
    [void]$touchedHolds.Add($name)
    $cc = $car
    if (Test-Written $name $true) {
        $w = Wait-Until { param($s) @('Opening', 'Open') -contains (Get-Car $s $cc).eDoorState.name } $SettleMs
        Assert-Result "input: car $car Door Open bHold -> door Opening/Open" $w.Ok "$($w.Ms) ms"
        # keep refreshing for 1.5 s: at max time scale the dwell is far shorter, so doors must stay open only because of the hold
        $sw = [System.Diagnostics.Stopwatch]::StartNew(); $stayed = $true; $lastState = ''
        while ($sw.ElapsedMilliseconds -lt 1500) {
            [void](Set-Input $name $true)
            $s = Get-Snapshot
            if ($null -ne $s) { $lastState = (Get-Car $s $cc).eDoorState.name; if (@('Opening', 'Open') -notcontains $lastState) { $stayed = $false } }
            Start-Sleep -Milliseconds 200
        }
        Assert-Result "input: car $car doors stay open while Door Open is held (1.5 s)" $stayed "last state $lastState"
    }
    [void](Set-Input $name $false)
    $w = Wait-Until { param($s) @($s.bridge.activeHolds) -notcontains $name } $SettleMs
    Assert-Result 'hold: FALSE cancels the watch' $w.Ok "activeHolds: $(@($w.Snap.bridge.activeHolds) -join ',')"
}

# ---------------------------------------------------------------------------------------------- 7 door close (time scale 1)
[void](Set-Input 'GVL_Sim.fTimeScale' 1.0)
Start-Sleep -Milliseconds 300
$car = Wait-IdleCar $IdleWaitSec
if ($car -eq 0) {
    Add-Result 'input: Door Close tap -> doors start closing' 'SKIP' "no car with closed doors within $IdleWaitSec s"
} else {
    $cc = $car
    if (Test-Written "GVL_Sim.aCar[$car].stDoorOpen.bTap" $true) {
        $w = Wait-Until { param($s) @('Opening', 'Open') -contains (Get-Car $s $cc).eDoorState.name } $SettleMs
        Assert-Result "input: car $car Door Open tap -> door Opening/Open" $w.Ok "$($w.Ms) ms"
        $w = Wait-Until { param($s) (Get-Car $s $cc).eDoorState.name -eq 'Open' } 6000
        if (-not $w.Ok) { Add-Result "input: car $car Door Close tap" 'SKIP' 'doors did not reach Open' } else {
            [void](Set-Input "GVL_Sim.aCar[$car].stDoorClose.bTap" $true)
            # the PLC starts closing 1.0 s after fully open when Door Close is pressed; the normal dwell is 3.0 s
            $w = Wait-Until { param($s) @('Closing', 'Closed') -contains (Get-Car $s $cc).eDoorState.name } 1800
            Assert-Result "input: car $car Door Close tap -> doors Closing within 1.8 s (dwell is 3 s)" $w.Ok "$($w.Ms) ms"
        }
    }
}
[void](Set-Input 'GVL_Sim.fTimeScale' $fast)

# ---------------------------------------------------------------------------------------------- 8 obstruction, out of service
$oosCar = $nC
for ($c = 1; $c -le $nC; $c++) {
    $name = "GVL_Sim.aCar[$c].bObstruction"
    $cc = $c
    if (Test-Written $name $true) {
        $w = Wait-Until { param($s) (Get-Car $s $cc).bObstructed -eq $true } $SettleMs
        Assert-Result "input: car $c obstruction TRUE -> bObstructed" $w.Ok "$($w.Ms) ms"
    }
    if (Test-Written $name $false) {
        $w = Wait-Until { param($s) (Get-Car $s $cc).bObstructed -eq $false } $SettleMs
        Assert-Result "input: car $c obstruction FALSE -> not bObstructed" $w.Ok "$($w.Ms) ms"
    }
}
$c = $oosCar
$name = "GVL_Sim.aCar[$c].bOutOfService"
if (Test-Written $name $true) {
    $w = Wait-Until { param($s) ((Get-Car $s $c).bOutOfService -eq $true) -and ((Get-Car $s $c).bAvailable -eq $false) } $SettleMs
    $stateName = ''; if ($null -ne $w.Snap) { $stateName = (Get-Car $w.Snap $c).eState.name }
    Assert-Result "input: car $c out of service TRUE -> bOutOfService, not available" $w.Ok "$($w.Ms) ms, state $stateName"
}
if (Test-Written $name $false) {
    $w = Wait-Until { param($s) (Get-Car $s $c).bOutOfService -eq $false } $SettleMs
    Assert-Result "input: car $c out of service FALSE -> in service" $w.Ok "$($w.Ms) ms"
}

# ---------------------------------------------------------------------------------------------- 9 scenario and commands
$target = 1; if ($origScenario -eq 1) { $target = [Math]::Min(2, $nS) }
if (Test-Written 'GVL_Test.nScenario' $target) {
    $w = Wait-Until { param($s) [int]$s.status.stScenario.nScenario -eq $target } $SettleMs
    Assert-Result "input: GVL_Test.nScenario $target -> stScenario.nScenario" $w.Ok "$($w.Ms) ms"
}
Assert-Result 'input: GVL_Test.nSeed 12345 accepted' (Test-Written 'GVL_Test.nSeed' 12345) ''
Assert-Result 'input: GVL_Test.bResetViolations accepted' (Test-Written 'GVL_Test.bResetViolations' $true) 'command, the PLC clears it'
Assert-Result 'input: GVL_Test.bResetStats accepted' (Test-Written 'GVL_Test.bResetStats' $true) 'command, the PLC clears it'
# bStart with scenario 0 selected (nothing to run), then bAbort
if (Test-Written 'GVL_Test.nScenario' 0) {
    Assert-Result 'input: GVL_Test.bStart accepted (scenario 0 selected)' (Test-Written 'GVL_Test.bStart' $true) 'command, nothing selected so nothing runs'
    Assert-Result 'input: GVL_Test.bAbort accepted' (Test-Written 'GVL_Test.bAbort' $true) 'command'
}
# bStartAll starts the sequence (scenario 1 homes the cars first); bAbort stops it at once. Scenario 1 is then
# recorded as aborted until the next run.
if (Test-Written 'GVL_Test.bStartAll' $true) {
    $w = Wait-Until { param($s) [bool]$s.status.stScenario.bRunning -and [int]$s.status.stScenario.nScenario -eq 1 } $SettleMs
    Assert-Result 'input: GVL_Test.bStartAll -> stScenario.bRunning' $w.Ok "$($w.Ms) ms"
    [void](Set-Input 'GVL_Test.bAbort' $true)
}
Start-Sleep -Milliseconds 200
$w = Wait-Until { param($s) -not [bool]$s.status.stScenario.bRunning } 1500
Assert-Result 'scenario: not running after bStart(0)/bAbort' $w.Ok ''

# ---------------------------------------------------------------------------------------------- 10 rejection
$rej403 = @(
    @('GVL_Param.nFLOORS', 'true'),
    @('MAIN.fbSystem', 'true'),
    @('GVL_Status.stStatus.fSimTime', '1.0'),
    @('GVL_Sim', 'true'),
    @("GVL_Sim.aCar[$($nC + 1)].bObstruction", 'true'),
    @('GVL_Sim.aCar[0].bObstruction', 'true'),
    @("GVL_Sim.aCar[$($nC + 1)].stDoorOpen.bTap", 'true'),
    @("GVL_Sim.aHallUp[$nF].bTap", 'true'),
    @('GVL_Sim.aHallUp[0].bTap', 'true'),
    @('GVL_Sim.aHallDown[1].bTap', 'true'),
    @("GVL_Sim.aHallDown[$($nF + 1)].bHold", 'true'),
    @("GVL_Sim.aCar[1].aFloor[$($nF + 1)].bTap", 'true'),
    @('GVL_Sim.aCar[1].aFloor[0].bTap', 'true'),
    @('GVL_Sim.aCar[1].bObstruction.x', 'true'),
    @('GVL_Sim.aCar[1].stDoorOpen', 'true'),
    @('GVL_Sim.aCar[1].stDoorOpen.bTap2', 'true'),
    @('GVL_Sim.aCar[01].bObstruction', 'true'),
    @('GVL_Sim.aCar[1]..bObstruction', 'true'),
    @('GVL_Sim..fTimeScale', '2'),
    @('gvl_sim.ftimescale', '2'),
    @('GVL_Test.nScenario ', '1'),
    @("GVL_Test.bStart`n", 'true'),
    @('GVL_Test.bStart;MAIN.x', 'true'),
    @('GVL_Test.nSeedX', '1'),
    @('', 'true')
)
$fails = @()
foreach ($r in $rej403) {
    $body = '{"name":' + (ConvertTo-JsonValue $r[0]) + ',"value":' + $r[1] + '}'
    $resp = Invoke-Api -Method POST -Path '/api/input' -Body $body
    if ($resp.Code -ne 403) { $fails += ("'{0}' -> {1}" -f ($r[0] -replace "`n", '\n'), $resp.Code) }
}
Assert-Result "reject: $($rej403.Count) non-whitelisted names -> 403" ($fails.Count -eq 0) ($fails -join '; ')

$rej400 = @(
    @('GVL_Sim.fTimeScale', '"5"', 'string for LREAL'),
    @('GVL_Sim.fTimeScale', 'true', 'bool for LREAL'),
    @('GVL_Sim.fTimeScale', 'null', 'null'),
    @('GVL_Sim.fTimeScale', '0.5', 'below min'),
    @('GVL_Sim.fTimeScale', '11', 'above max'),
    @('GVL_Sim.aCar[1].bObstruction', '1', 'number for BOOL'),
    @('GVL_Sim.aCar[1].bObstruction', '"true"', 'string for BOOL'),
    @('GVL_Sim.aCar[1].aFloor[1].bTap', '0', 'number for BOOL'),
    @('GVL_Test.nSeed', '1.5', 'non-integer INT'),
    @('GVL_Test.nSeed', '-1', 'INT below range'),
    @('GVL_Test.nSeed', '40000', 'INT above range'),
    @('GVL_Test.nScenario', "$($nS + 1)", 'scenario above nScenarios'),
    @('GVL_Test.nScenario', '-1', 'scenario below 0'),
    @('GVL_Test.bStart', '"yes"', 'string for BOOL')
)
$fails = @()
foreach ($r in $rej400) {
    $body = '{"name":' + (ConvertTo-JsonValue $r[0]) + ',"value":' + $r[1] + '}'
    $resp = Invoke-Api -Method POST -Path '/api/input' -Body $body
    if ($resp.Code -ne 400) { $fails += ("{0} {1} -> {2}" -f $r[0], $r[2], $resp.Code) }
}
$rawBad = @(
    @('{"name":"GVL_Sim.fTimeScale"}', 'missing value'),
    @('{"value":true}', 'missing name'),
    @('{"name":5,"value":true}', 'name not a string'),
    @('not json', 'not JSON'),
    @('[1,2]', 'array body')
)
foreach ($r in $rawBad) {
    $resp = Invoke-Api -Method POST -Path '/api/input' -Body $r[0]
    if ($resp.Code -ne 400) { $fails += ("body '{0}' -> {1}" -f $r[1], $resp.Code) }
}
Assert-Result "reject: $($rej400.Count + $rawBad.Count) bad values or bodies -> 400" ($fails.Count -eq 0) ($fails -join '; ')

$resp = Invoke-Api -Method POST -Path '/api/input' -Body '{"name":"GVL_Sim.fTimeScale","value":2}' -ContentType 'text/plain'
Assert-Result 'reject: POST without application/json -> 415' ($resp.Code -eq 415) "HTTP $($resp.Code)"

$codes = @{}
foreach ($p in @('/index.html', '/server.js', '/package.json', '/api', '/api/nothing', '/node_modules/ads-client/package.json')) { $codes[$p] = (Invoke-Api -Path $p).Code }
$bad = @($codes.Keys | Where-Object { $codes[$_] -ne 404 })
$resp = Invoke-Api -Path '/api/input'
$root = Invoke-Api -Path '/'
Assert-Result 'serving: only / is a file, other paths 404, GET /api/input 405' (($bad.Count -eq 0) -and ($resp.Code -eq 405) -and ($root.Code -eq 200) -and ($root.Text -match '<html')) "root $($root.Code), not-404: $($bad -join ',')"

# the state must be unchanged by all the rejected writes
$w = Wait-Until { param($s) [Math]::Abs([double]$s.status.fTimeScale - $fast) -lt 1e-6 } 300
Assert-Result 'reject: rejected writes changed nothing (time scale still max)' $w.Ok ''

# ---------------------------------------------------------------------------------------------- 11 hold watchdog
$car = Wait-IdleCar $IdleWaitSec
if ($car -eq 0) {
    Add-Result 'watchdog: unrefreshed bHold is released within 1.5 s' 'SKIP' "no car with closed doors within $IdleWaitSec s"
} else {
    $name = "GVL_Sim.aCar[$car].stDoorOpen.bHold"
    $cc = $car
    [void]$touchedHolds.Add($name)

    # a) refreshed hold stays registered
    [void](Set-Input $name $true)
    $sw = [System.Diagnostics.Stopwatch]::StartNew(); $alive = $true
    while ($sw.ElapsedMilliseconds -lt 2200) {
        Start-Sleep -Milliseconds 300
        [void](Set-Input $name $true)
        $s = Get-Snapshot
        if ($null -eq $s -or @($s.bridge.activeHolds) -notcontains $name) { $alive = $false }
    }
    Assert-Result 'watchdog: a hold refreshed every 300 ms stays active (2.2 s)' $alive ''

    # b) unrefreshed hold is released
    $s0 = Get-Snapshot
    $rel0 = [int]$s0.bridge.watchdogReleases
    $held = @($s0.bridge.activeHolds) -contains $name
    $doorHeld = @('Opening', 'Open') -contains (Get-Car $s0 $cc).eDoorState.name
    Assert-Result 'watchdog: hold is registered right after the write' $held "activeHolds: $(@($s0.bridge.activeHolds) -join ',')"
    Start-Sleep -Milliseconds 1500
    $s1 = Get-Snapshot
    $released = ($null -ne $s1) -and (@($s1.bridge.activeHolds) -notcontains $name) -and ([int]$s1.bridge.watchdogReleases -gt $rel0)
    Assert-Result 'watchdog: unrefreshed bHold released by the bridge after 1.5 s' $released "activeHolds: $(@($s1.bridge.activeHolds) -join ','), releases $rel0 -> $($s1.bridge.watchdogReleases)"
    # the door controller sees FALSE again: the dwell resumes and the doors close (time scale max)
    $w = Wait-Until { param($s) @('Closing', 'Closed') -contains (Get-Car $s $cc).eDoorState.name } 6000
    Assert-Result 'watchdog: door controller resumes (doors Closing/Closed after release)' $w.Ok "after $($w.Ms) ms, door was open/opening when held: $doorHeld"

    # c) FALSE written explicitly cancels the watch
    [void](Set-Input $name $true)
    [void](Set-Input $name $false)
    $s2 = Get-Snapshot
    Assert-Result 'watchdog: writing FALSE cancels the watch' ($null -ne $s2 -and @($s2.bridge.activeHolds) -notcontains $name) ''
}

}
catch {
    Add-Result 'test run' 'FAIL' $_.Exception.Message
}
finally {
    # restore everything the test touched
    foreach ($n in $touchedHolds) { try { [void](Set-Input $n $false) } catch { } }
    for ($c = 1; $c -le $nC; $c++) {
        try { [void](Set-Input "GVL_Sim.aCar[$c].bObstruction" $false) } catch { }
        try { [void](Set-Input "GVL_Sim.aCar[$c].bOutOfService" $false) } catch { }
    }
    try { [void](Set-Input 'GVL_Sim.fTimeScale' $origScale) } catch { }
    try { [void](Set-Input 'GVL_Test.nScenario' $origScenario) } catch { }
    $w = Wait-Until { param($s) [Math]::Abs([double]$s.status.fTimeScale - $origScale) -lt 1e-6 } 1000
    Assert-Result "restore: time scale back to $origScale, obstruction and out-of-service off" $w.Ok ''
}

# ---------------------------------------------------------------------------------------------- summary
Write-Host ''
$script:Results | Format-Table -AutoSize -Wrap
$nPass = @($script:Results | Where-Object { $_.Result -eq 'PASS' }).Count
$nFail = @($script:Results | Where-Object { $_.Result -eq 'FAIL' }).Count
$nSkip = @($script:Results | Where-Object { $_.Result -eq 'SKIP' }).Count
$summaryColor = 'Green'; if ($nFail -gt 0) { $summaryColor = 'Red' }
Write-Host ("{0} PASS, {1} FAIL, {2} SKIP" -f $nPass, $nFail, $nSkip) -ForegroundColor $summaryColor
$script:Http.Dispose()
if ($nFail -gt 0) { exit 1 }
exit 0
