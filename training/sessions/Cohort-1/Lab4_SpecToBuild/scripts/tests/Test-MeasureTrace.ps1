<#
.SYNOPSIS
  Offline self-test for scripts\Measure-Trace.ps1. Builds synthetic traces (10 ms real steps,
  blinking at 1 Hz real time like the PLC), runs the tool and asserts the results.
  Exits 1 on any failure.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$toolPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'Measure-Trace.ps1'
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ('mt_test_' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmpDir | Out-Null
$inv = [System.Globalization.CultureInfo]::InvariantCulture

$script:Passed = 0
$script:Failed = 0

function Check {
    param([string]$Name, [bool]$Cond, [string]$Detail = '')
    if ($Cond) { $script:Passed++; Write-Output ("  ok    " + $Name) }
    else { $script:Failed++; Write-Output ("  FAIL  " + $Name + $(if ($Detail) { '  -> ' + $Detail } else { '' })) }
}

function Near {
    param($a, $b, [double]$tol = 0.0011)
    if ($null -eq $a) { return $false }
    return ([Math]::Abs([double]$a - [double]$b) -le $tol)
}

# ------------------------------------------------------------ trace builder
# Group keys: G1..G8 (odd = left head, even = through), P2 P4 P6 P8 (ped).
$groupInfo = @{
    'G1' = @('L', 0); 'G2' = @('T', 4); 'G3' = @('L', 8); 'G4' = @('T', 12)
    'G5' = @('L', 16); 'G6' = @('T', 20); 'G7' = @('L', 24); 'G8' = @('T', 28)
    'P2' = @('P', 32); 'P4' = @('P', 34); 'P6' = @('P', 36); 'P8' = @('P', 38)
}
# token -> lamp mask, flashing?
$tokens = @{
    'T' = @{ 'R' = @(1, $false); 'Y' = @(2, $false); 'G' = @(8, $false); 'FR' = @(1, $true); 'FY' = @(2, $true); 'dark' = @(0, $false) }
    'L' = @{ '<R' = @(1, $false); '<Y' = @(2, $false); 'FYA' = @(4, $true); '<G' = @(8, $false); 'F<R' = @(1, $true); 'dark' = @(0, $false) }
    'P' = @{ 'DW' = @(1, $false); 'W' = @(2, $false); 'FDW' = @(1, $true); 'dark' = @(0, $false) }
}

function New-State {
    # Full state: every group red / red arrow / DON'T WALK unless overridden.
    param([hashtable]$Over = @{})
    $s = @{}
    foreach ($k in $groupInfo.Keys) {
        $kind = $groupInfo[$k][0]
        if ($kind -eq 'T') { $s[$k] = 'R' } elseif ($kind -eq 'L') { $s[$k] = '<R' } else { $s[$k] = 'DW' }
    }
    foreach ($k in $Over.Keys) { $s[$k] = $Over[$k] }
    return $s
}

function New-Phase {
    param([double]$Sim, [int]$Mode, [int]$Stage, [hashtable]$Over = @{})
    return @{ Sim = $Sim; Mode = $Mode; Stage = $Stage; State = (New-State $Over) }
}

function Get-StateLamps {
    # Returns the lamp word for a state at a given blink phase (on = $true).
    param($State, [bool]$BlinkOn)
    [UInt64]$w = 0
    foreach ($k in $State.Keys) {
        $kind = $groupInfo[$k][0]; $bit = $groupInfo[$k][1]
        $mask = 0
        foreach ($part in ([string]$State[$k]).Split('+')) {
            $t = $tokens[$kind][$part]
            if ($null -eq $t) { throw "unknown token $part for $k" }
            if ((-not $t[1]) -or $BlinkOn) { $mask = $mask -bor $t[0] }
        }
        $w = $w -bor ([UInt64]$mask -shl $bit)
    }
    return $w
}

function New-Trace {
    # Phases are sequential; durations in simulated seconds; real = sim / speed in 10 ms steps.
    # BlinkOffset shifts the blink raster against the trace clock (in 10 ms cycles).
    param([double]$Speed, $Phases, [int]$BlinkOffset = 0)
    $entries = New-Object System.Collections.Generic.List[object]
    $k = 0
    [UInt64]$prev = [UInt64]::MaxValue
    foreach ($ph in $Phases) {
        $steps = [int][Math]::Round($ph.Sim / $Speed * 100.0)
        for ($i = 0; $i -lt $steps; $i++) {
            $blinkOn = ((([int][Math]::Floor(($k + $BlinkOffset) / 50)) % 2) -eq 0)
            $lamps = Get-StateLamps $ph.State $blinkOn
            $first = ($entries.Count -eq 0)
            if ($first -or $lamps -ne $prev) {
                $real = $k / 100.0
                [void]$entries.Add([pscustomobject][ordered]@{ fSimTime = [Math]::Round($real * $Speed, 6); fRealTime = $real; nLamps = $lamps; nMode = $ph.Mode; nStage = $ph.Stage })
                $prev = $lamps
            }
            $k++
        }
    }
    return , $entries.ToArray()
}

function Invoke-Tool {
    # Runs the tool in-process; returns text lines and the parsed JSON.
    param($Entries, [hashtable]$Extra = @{}, [switch]$StringLamps)
    $in = Join-Path $tmpDir ([guid]::NewGuid().ToString('N') + '.json')
    $out = Join-Path $tmpDir ([guid]::NewGuid().ToString('N') + '.out.json')
    $e = $Entries
    if ($StringLamps) {
        $e = @()
        foreach ($x in $Entries) { $e += [pscustomobject][ordered]@{ fSimTime = $x.fSimTime; fRealTime = $x.fRealTime; nLamps = ([string]$x.nLamps); nMode = $x.nMode; nStage = $x.nStage } }
    }
    [System.IO.File]::WriteAllText($in, (ConvertTo-Json -InputObject $e -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
    $text = @(& $toolPath -InputFile $in -AsJson $out @Extra 2>&1 | ForEach-Object { [string]$_ })
    $json = $null
    if (Test-Path $out) { $json = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($out)) }
    return [pscustomobject]@{ Text = $text; Json = $json; InFile = $in }
}

function Get-Iv {
    param($R, [string]$Group, [string]$Ind)
    foreach ($x in @($R.Json.Intervals)) { if ($x.Group -like "$Group*" -and $x.Ind -eq $Ind) { return $x } }
    return $null
}

function Get-Assertion {
    param($R, [string]$Id)
    foreach ($a in @($R.Json.Assertions)) { if ($a.Id -eq $Id) { return $a } }
    return $null
}

function Test-AllPass {
    param($R)
    foreach ($a in @($R.Json.Assertions)) { if ($a.Status -ne 'PASS') { return $false } }
    return $true
}

function Get-FailedIds {
    param($R)
    $ids = @()
    foreach ($a in @($R.Json.Assertions)) { if ($a.Status -ne 'PASS') { $ids += $a.Id } }
    return ($ids -join ',')
}

# ------------------------------------------------------------ canned states
$rest = @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }
$restFull = $rest
function Phase-Rest { param([double]$Sim) New-Phase $Sim 1 1 $restFull }
function Phase-AllRed { param([double]$Sim, [int]$Mode = 1, [int]$Stage = 0) New-Phase $Sim $Mode $Stage @{} }

function Get-StartupPhases {
    param([double]$RestSim = 5)
    @(
        (New-Phase 10 0 0 @{ G2 = 'FY'; G6 = 'FY'; G4 = 'FR'; G8 = 'FR'; G1 = 'F<R'; G3 = 'F<R'; G5 = 'F<R'; G7 = 'F<R'; P2 = 'dark'; P4 = 'dark'; P6 = 'dark'; P8 = 'dark' }),
        (New-Phase 6 0 0 @{}),
        (New-Phase $RestSim 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' })
    )
}

function Get-EwServicePhases {
    # rest -> NS yellow -> all red -> EW green with FYA lefts -> EW yellow -> all red -> rest
    param([double]$Yellow = 4.0)
    @(
        (Phase-Rest 5),
        (New-Phase $Yellow 1 1 @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }),
        (Phase-AllRed 2 1 1),
        (New-Phase 15 1 8 @{ G4 = 'G'; G8 = 'G'; G3 = 'FYA'; G7 = 'FYA' }),
        (New-Phase $Yellow 1 8 @{ G4 = 'Y'; G8 = 'Y'; G3 = '<Y'; G7 = '<Y' }),
        (Phase-AllRed 2 1 8),
        (Phase-Rest 5)
    )
}

# ============================================================ tests
Write-Output 'Test 1: startup at speed 1'
$t = New-Trace 1 (Get-StartupPhases)
$r = Invoke-Tool $t
Check 'tool produced JSON' ($null -ne $r.Json)
Check 'entries written only on lamp change (count sane)' ($r.Json.Entries -gt 20 -and $r.Json.Entries -lt 200) "$($r.Json.Entries)"
$iv = Get-Iv $r 'G2' 'FY'
Check 'G2 FY ~10.000 s' (Near $iv.DurSim 10.0) "$($iv.DurSim)"
Check 'G2 FY starts at 0' (Near $iv.StartSim 0.0)
Check 'G2 FY blink 0.500/0.500' ((Near $iv.BlinkOn 0.5) -and (Near $iv.BlinkOff 0.5)) "$($iv.BlinkOn)/$($iv.BlinkOff)"
$iv = Get-Iv $r 'G2' 'R'
Check 'G2 R ~6.000 s' (Near $iv.DurSim 6.0) "$($iv.DurSim)"
Check 'G4 FR ~10.000 s' (Near (Get-Iv $r 'G4' 'FR').DurSim 10.0)
Check 'G1 F<R ~10.000 s' (Near (Get-Iv $r 'G1' 'F<R').DurSim 10.0)
Check 'P2 dark ~10.000 s' (Near (Get-Iv $r 'P2' 'dark').DurSim 10.0)
Check 'P2 DW follows (steady)' ($null -ne (Get-Iv $r 'P2' 'DW'))
$iv = Get-Iv $r 'G1' 'FYA'
Check 'G1 FYA blink on/off 0.500/0.500' ((Near $iv.BlinkOn 0.5) -and (Near $iv.BlinkOff 0.5)) "$($iv.BlinkOn)/$($iv.BlinkOff)"
Check 'G1 FYA is the open last interval' ($iv.Open -eq $true)
Check 'G2 G starts at 16.000' (Near (Get-Iv $r 'G2' 'G').StartSim 16.0)
Check 'all assertions PASS' (Test-AllPass $r) (Get-FailedIds $r)
Check 'summary line' (($r.Text -contains 'ASSERTIONS: 4 passed, 0 failed')) ($r.Text[-1])
Check 'timeline shows Startup then Normal NsRest' ((($r.Text -join "`n") -match 'Startup\s+None') -and (($r.Text -join "`n") -match 'Normal\s+NsRest'))
$ascii = $true
foreach ($line in $r.Text) { foreach ($ch in $line.ToCharArray()) { if ([int]$ch -gt 127) { $ascii = $false } } }
Check 'output is ASCII' $ascii

Write-Output 'Test 2: startup at speed 5'
$t = New-Trace 5 (Get-StartupPhases 25)
$r = Invoke-Tool $t
$iv = Get-Iv $r 'G2' 'FY'
Check 'G2 FY 10.000 s sim' (Near $iv.DurSim 10.0) "$($iv.DurSim)"
Check 'G2 FY 2.000 s real' (Near $iv.DurReal 2.0) "$($iv.DurReal)"
Check 'G2 FY blink still 0.500/0.500 real' ((Near $iv.BlinkOn 0.5) -and (Near $iv.BlinkOff 0.5)) "$($iv.BlinkOn)/$($iv.BlinkOff)"
$iv = Get-Iv $r 'G2' 'R'
Check 'G2 R 6.000 s sim / 1.200 s real' ((Near $iv.DurSim 6.0) -and (Near $iv.DurReal 1.2)) "$($iv.DurSim)/$($iv.DurReal)"
Check 'G1 FYA blink 0.500/0.500 real' ((Near (Get-Iv $r 'G1' 'FYA').BlinkOn 0.5) -and (Near (Get-Iv $r 'G1' 'FYA').BlinkOff 0.5))
Check 'all assertions PASS' (Test-AllPass $r) (Get-FailedIds $r)

Write-Output 'Test 3: normal E-W service'
$t = New-Trace 1 (Get-EwServicePhases)
$r = Invoke-Tool $t
Check 'all assertions PASS' (Test-AllPass $r) (Get-FailedIds $r)
Check 'min yellow 4.000' (Near $r.Json.MinYellowSim 4.0) "$($r.Json.MinYellowSim)"
Check 'G4 G 15.000 s' (Near (Get-Iv $r 'G4' 'G').DurSim 15.0)
Check 'G3 FYA 15.000 s collapsed into one interval' (Near (Get-Iv $r 'G3' 'FYA').DurSim 15.0) "$((Get-Iv $r 'G3' 'FYA').DurSim)"
Check 'G2 Y 4.000 s' (Near (Get-Iv $r 'G2' 'Y').DurSim 4.0)
Check 'G1 <Y 4.000 s' (Near (Get-Iv $r 'G1' '<Y').DurSim 4.0)
Check 'no sub-interval garbage (G3 FYA count is 1 closed)' ((@($r.Json.Intervals | Where-Object { $_.Group -like 'G3*' -and $_.Ind -eq 'FYA' })).Count -eq 1)
$rs = Invoke-Tool $t @{ StrictYellowOverlap = $true }
Check '-StrictYellowOverlap: literal SPEC 7.2 flags arrow-yellow with through-yellow' (((Get-Assertion $rs 'A1').Status -eq 'FAIL') -and (((Get-Assertion $rs 'A1').Violations -join ' ') -match 'G1/G2'))
$r2 = Invoke-Tool $t -StringLamps
Check 'nLamps as numeric string gives same result' ((Test-AllPass $r2) -and (Near (Get-Iv $r2 'G4' 'G').DurSim 15.0))
$t5 = New-Trace 5 (Get-EwServicePhases)
$r5 = Invoke-Tool $t5
Check 'speed 5: all PASS, min yellow 4.000 sim' ((Test-AllPass $r5) -and (Near $r5.Json.MinYellowSim 4.0)) (Get-FailedIds $r5)
Check 'speed 5: G4 G 15.000 sim / 3.000 real' ((Near (Get-Iv $r5 'G4' 'G').DurSim 15.0) -and (Near (Get-Iv $r5 'G4' 'G').DurReal 3.0))

Write-Output 'Test 4: conflict G4 green while G2 green for 0.01 s'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 0.01 1 1 @{ G2 = 'G'; G6 = 'G'; G4 = 'G'; G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 5 1 8 @{ G4 = 'G'; G8 = 'G'; G3 = 'FYA'; G7 = 'FYA' })
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a1 = Get-Assertion $r 'A1'
Check 'A1 FAIL' ($a1.Status -eq 'FAIL') $a1.Status
$msg = (@($a1.Violations) -join ' | ')
Check 'violation names G2 and G4' (($msg -match 'G2') -and ($msg -match 'G4')) $msg
Check 'conflict reported only at the instant it begins (sim 5.000)' (((@($a1.Violations) | Where-Object { $_ -notmatch 'sim 5\.000' }).Count) -eq 0) $msg

Write-Output 'Test 5: yellow trap (G5 FYA -> <Y while G6 stays G)'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 4 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = '<Y' }),
    (New-Phase 2 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA' }),
    (New-Phase 2 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' })
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a2 = Get-Assertion $r 'A2'
Check 'A2 FAIL' ($a2.Status -eq 'FAIL') $a2.Status
$msg = (@($a2.Violations) -join ' | ')
Check 'violation names G5 and the trap' (($msg -match 'G5') -and ($msg -match 'trap')) $msg
Check 'A3 PASS (FYA -> <Y is a legal sequence)' ((Get-Assertion $r 'A3').Status -eq 'PASS')

Write-Output 'Test 6: green straight to red'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 3 1 1 @{ G2 = 'R'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }),
    (Phase-Rest 3)
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a3 = Get-Assertion $r 'A3'
Check 'normal mode: A3 FAIL' ($a3.Status -eq 'FAIL') $a3.Status
Check 'A3 violation names G2' ((@($a3.Violations) -join ' ') -match 'G2')
$ph = @(
    (Phase-Rest 5),
    (New-Phase 3 5 0 @{ G2 = 'R'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 3 5 0 @{ G2 = 'FY'; G6 = 'FY'; G4 = 'FR'; G8 = 'FR' })
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a3 = Get-Assertion $r 'A3'
Check 'fault entry at the change: A3 PASS with INFO' (($a3.Status -eq 'PASS') -and ($a3.InfoCount -ge 1)) "$($a3.Status) info=$($a3.InfoCount)"
Check 'INFO line printed' ((($r.Text -join "`n") -match 'INFO:.*G2'))
$ph = @(
    (Phase-Rest 5),
    (New-Phase 0.01 1 1 @{ G2 = 'R'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 3 5 0 @{ G2 = 'FY'; G6 = 'FY'; G4 = 'FR'; G8 = 'FR' })
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a3 = Get-Assertion $r 'A3'
Check 'fault entry one cycle later: A3 PASS with INFO' (($a3.Status -eq 'PASS') -and ($a3.InfoCount -ge 1)) "$($a3.Status) info=$($a3.InfoCount)"

Write-Output 'Test 7: short yellow'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 1.0 1 1 @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }),
    (Phase-AllRed 2 1 1),
    (Phase-Rest 5)
)
$r = Invoke-Tool (New-Trace 1 $ph)
$a4 = Get-Assertion $r 'A4'
Check 'A4 FAIL' ($a4.Status -eq 'FAIL') $a4.Status
Check 'A4 names the 1.000 s yellow' ((@($a4.Violations) -join ' ') -match '1\.000')
Check 'min yellow 1.000' (Near $r.Json.MinYellowSim 1.0)
$ph[1] = New-Phase 2.99 1 1 @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'yellow 2.99 s (3.0 minus one cycle) passes' ((Get-Assertion $r 'A4').Status -eq 'PASS')
$ph[1] = New-Phase 2.9 1 1 @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'yellow 2.90 s fails' ((Get-Assertion $r 'A4').Status -eq 'FAIL')
$ph[1] = New-Phase 3.0 1 1 @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }
$r = Invoke-Tool (New-Trace 10 $ph)
Check 'speed 10: yellow 3.0 s sim passes' ((Get-Assertion $r 'A4').Status -eq 'PASS') ((@((Get-Assertion $r 'A4').Violations)) -join ' ')

Write-Output 'Test 8: FYA -> <G with opposing through going Y/R (T4)'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 4 1 4 @{ G2 = 'Y'; G6 = 'Y'; G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 2 1 4 @{ G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 8 1 4 @{ G1 = '<G'; G5 = '<G' }),
    (New-Phase 4 1 4 @{ G1 = '<Y'; G5 = '<Y' }),
    (Phase-AllRed 2 1 4),
    (Phase-Rest 5)
)
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'A2 PASS' ((Get-Assertion $r 'A2').Status -eq 'PASS') ((@((Get-Assertion $r 'A2').Violations)) -join ' ')
Check 'all assertions PASS' (Test-AllPass $r) (Get-FailedIds $r)
Check 'G1 FYA spans rest, Y and red of the opposing through (11.000 s)' (Near (Get-Iv $r 'G1' 'FYA').DurSim 11.0) "$((Get-Iv $r 'G1' 'FYA').DurSim)"
Check 'G1 <G 8.000 s' (Near (Get-Iv $r 'G1' '<G').DurSim 8.0)

Write-Output 'Test 9: pedestrian W 7 s, FDW 15 s, DW'
$ph = @(
    (Phase-Rest 5),
    (New-Phase 7 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA'; P2 = 'W' }),
    (New-Phase 15 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA'; P2 = 'FDW' }),
    (New-Phase 3 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }),
    (New-Phase 1 1 1 @{ G2 = 'G'; G6 = 'Y'; G1 = 'FYA'; G5 = 'FYA' })
)
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'P2 W 7.000 s' (Near (Get-Iv $r 'P2' 'W').DurSim 7.0) "$((Get-Iv $r 'P2' 'W').DurSim)"
$iv = Get-Iv $r 'P2' 'FDW'
Check 'P2 FDW 15.000 s' (Near $iv.DurSim 15.0) "$($iv.DurSim)"
Check 'P2 FDW blink 0.500/0.500' ((Near $iv.BlinkOn 0.5) -and (Near $iv.BlinkOff 0.5))
$dwAfter = (@($r.Json.Intervals) | Where-Object { $_.Group -like 'P2*' -and $_.Ind -eq 'DW' })[-1]
Check 'P2 steady DW starts at 27.000 right after the flash' ((Near $dwAfter.StartSim 27.0) -and (-not $dwAfter.Flash))
Check 'A1 flags nothing for the crosswalk with FYA (permitted)' ((Get-Assertion $r 'A1').Status -eq 'PASS')

Write-Output 'Test 10: ring ordering'
$ringOk = $false
$ringFails = $null
& {
    . $toolPath
    $script:ringFailList = Test-RingOrdering
    # explicit case: size 2000, count 2005 -> oldest is slot nTraceIndex
    $ring = New-Object 'object[]' 2000
    $idx = 1
    for ($w = 1; $w -le 2005; $w++) { $ring[$idx - 1] = $w; $idx++; if ($idx -gt 2000) { $idx = 1 } }
    $ord = Get-OrderedTrace -Ring $ring -Index ([UInt64]$idx) -Count 2005 -Size 2000
    $script:ringBig = ($ord.Count -eq 2000 -and $ord[0] -eq 6 -and $ord[1999] -eq 2005 -and $idx -eq 6)
    $script:ringSmall = Get-OrderedTrace -Ring (New-Object 'object[]' 2000) -Index 1 -Count 0 -Size 2000
}
Check 'ordering function (dot-sourced): wrap cases' ($script:ringFailList.Count -eq 0) ($script:ringFailList -join ';')
Check 'ordering function: 2000-slot ring, 2005 written' $script:ringBig
Check 'ordering function: count 0 gives empty' ($script:ringSmall.Count -eq 0)
$shell = (Get-Process -Id $PID).Path
$ringOut = @(& $shell -NoProfile -ExecutionPolicy Bypass -File $toolPath -SelfTestRing 2>&1 | ForEach-Object { [string]$_ })
Check '-SelfTestRing in a fresh process' (($ringOut -join ' ') -match 'RING SELFTEST: PASS') ($ringOut -join ' ')
Check 'exit code 0' ($LASTEXITCODE -eq 0) "$LASTEXITCODE"

Write-Output 'Test 11: options and extras'
$t = New-Trace 1 (Get-EwServicePhases)
$r = Invoke-Tool $t @{ Groups = 'G2' }
$tbl = ($r.Text -join "`n")
Check '-Groups G2: table has G2-NBT, not G7-EBL' (($tbl -match 'G2-NBT') -and ($tbl -notmatch 'G7-EBL'))
Check '-Groups: assertions still use all groups' ((Get-Assertion $r 'A1').Status -eq 'PASS' -and @($r.Json.Intervals).Count -gt 0)
$r = Invoke-Tool $t @{ Quiet = $true }
$tbl = ($r.Text -join "`n")
Check '-Quiet: no interval table, has timeline and assertions' (($tbl -notmatch 'StartSim') -and ($tbl -match 'MODE/STAGE TIMELINE') -and ($tbl -match 'ASSERTIONS: 4 passed'))
$r = Invoke-Tool $t @{ From = 12.0; To = 20.0 }
$allOverlap = $true
foreach ($x in @($r.Json.Intervals)) { if (-not (($x.StartSim -le 20.0) -and ($x.EndSim -ge 12.0))) { $allOverlap = $false } }
Check '-From/-To: only overlapping intervals listed' ($allOverlap -and @($r.Json.Intervals).Count -gt 0)
$raw = Join-Path $tmpDir 'raw.json'
$r = Invoke-Tool $t @{ SaveRaw = $raw }
$saved = ConvertFrom-Json -InputObject ([System.IO.File]::ReadAllText($raw))
Check '-SaveRaw writes all entries' (@($saved).Count -eq $t.Count) "$(@($saved).Count) vs $($t.Count)"
$again = Invoke-Tool (@($saved))
Check 'saved raw trace re-analyses identically' ((Near (Get-Iv $again 'G4' 'G').DurSim 15.0) -and (Test-AllPass $again))
$ph = @((Phase-Rest 3), (New-Phase 3 1 1 @{ G2 = 'R+G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }), (Phase-Rest 3))
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'invalid lamp combination named BAD(R+G)' ($null -ne (Get-Iv $r 'G2' 'BAD(R+G)'))
Check 'BAD note printed' (($r.Text -join "`n") -match 'NOTE: 1 interval')
$r = Invoke-Tool (New-Trace 1 (Get-EwServicePhases))
$procOut = @(& $shell -NoProfile -ExecutionPolicy Bypass -File $toolPath -InputFile $r.InFile 2>&1 | ForEach-Object { [string]$_ })
Check 'process run prints the summary and exits 0' ((($procOut -join "`n") -match 'ASSERTIONS: 4 passed, 0 failed') -and ($LASTEXITCODE -eq 0))
$bad = @(& $shell -NoProfile -ExecutionPolicy Bypass -File $toolPath -InputFile (Join-Path $tmpDir 'missing.json') 2>&1 | ForEach-Object { [string]$_ })
Check 'missing input: ERROR line, exit 0' ((($bad -join ' ') -match 'ERROR') -and ($LASTEXITCODE -eq 0))

# ------------------------------------------------------------ regression: reviewer findings
$flashAll = @{ G2 = 'FY'; G6 = 'FY'; G4 = 'FR'; G8 = 'FR'; G1 = 'F<R'; G3 = 'F<R'; G5 = 'F<R'; G7 = 'F<R'; P2 = 'dark'; P4 = 'dark'; P6 = 'dark'; P8 = 'dark' }
function Get-IvAll {
    param($R, [string]$Group, [string]$Ind)
    $out = @()
    foreach ($x in @($R.Json.Intervals)) { if ($x.Group -like "$Group*" -and $x.Ind -eq $Ind) { $out += $x } }
    return , $out
}

Write-Output 'Test 13: short steady red next to a blink (high speed factors)'
foreach ($sp in 1, 3, 4, 5, 8, 10) {
    $tol = 0.011 * $sp + 0.002
    $r = Invoke-Tool (New-Trace $sp (Get-StartupPhases (5 * $sp)))
    $g1r = Get-Iv $r 'G1' '<R'
    $g1f = Get-Iv $r 'G1' 'F<R'
    Check "startup x$sp : G1 all-red <R is its own interval, 6.000 s" ((Near $g1r.DurSim 6.0 $tol) -and (Near $g1r.StartSim 10.0 $tol)) "$($g1r.StartSim)/$($g1r.DurSim)"
    Check "startup x$sp : G1 F<R 10.000 s, blink 0.500/0.500" ((Near $g1f.DurSim 10.0 $tol) -and (Near $g1f.BlinkOn 0.5 0.011) -and (Near $g1f.BlinkOff 0.5 0.011)) "$($g1f.DurSim) $($g1f.BlinkOn)/$($g1f.BlinkOff)"
    Check "startup x$sp : G4 FR 10.000 s, no bogus interval on G2" ((Near (Get-Iv $r 'G4' 'FR').DurSim 10.0 $tol) -and ($null -eq (Get-Iv $r 'G2' 'FR')) -and (Near (Get-Iv $r 'G2' 'R').DurSim 6.0 $tol))
    Check "startup x$sp : all assertions PASS" (Test-AllPass $r) (Get-FailedIds $r)
}
foreach ($sp in 3, 4, 5, 10) {
    $tol = 0.011 * $sp + 0.002
    $yel = @{ G2 = 'Y'; G6 = 'Y'; G1 = '<Y'; G5 = '<Y' }
    $ph = @((Phase-Rest (5 * $sp)), (New-Phase 4 2 1 $yel), (New-Phase 2 2 1 @{}), (New-Phase (6 * $sp) 3 0 $flashAll))
    $r = Invoke-Tool (New-Trace $sp $ph)
    $g1r = Get-Iv $r 'G1' '<R'
    $g2r = Get-Iv $r 'G2' 'R'
    $t0 = 5 * $sp + 6
    Check "flash entry x$sp : G1 red clearance <R is a 2.000 s interval before the flash" ((Near $g1r.DurSim 2.0 $tol) -and (Near $g1r.StartSim ($t0 - 2) $tol)) "$($g1r.StartSim)/$($g1r.DurSim)"
    Check "flash entry x$sp : G1 F<R starts at $t0" (Near (Get-Iv $r 'G1' 'F<R').StartSim $t0 $tol) "$((Get-Iv $r 'G1' 'F<R').StartSim)"
    Check "flash entry x$sp : G2 red clearance R 2.000 s, no bogus FR on G2" ((Near $g2r.DurSim 2.0 $tol) -and ($null -eq (Get-Iv $r 'G2' 'FR')) -and (Near (Get-Iv $r 'G2' 'FY').StartSim $t0 $tol))
    Check "flash entry x$sp : all assertions PASS" (Test-AllPass $r) (Get-FailedIds $r)
}
foreach ($sp in 5, 10) {
    $tol = 0.011 * $sp + 0.002
    $ph = @((New-Phase (8 * $sp) 3 0 $flashAll), (New-Phase 6 4 0 @{}), (New-Phase (4 * $sp) 1 1 @{ G2 = 'G'; G6 = 'G'; G1 = 'FYA'; G5 = 'FYA' }))
    $r = Invoke-Tool (New-Trace $sp $ph)
    Check "flash exit x$sp : G1 all-red <R 6.000 s after F<R" ((Near (Get-Iv $r 'G1' '<R').DurSim 6.0 $tol) -and (Near (Get-Iv $r 'G1' 'F<R').DurSim (8 * $sp) $tol)) "$((Get-Iv $r 'G1' '<R').DurSim) $((Get-Iv $r 'G1' 'F<R').DurSim)"
    Check "flash exit x$sp : G4 FR then R, G2 R 6.000 s" ((Near (Get-Iv $r 'G4' 'FR').DurSim (8 * $sp) $tol) -and (Near (Get-Iv $r 'G2' 'R').DurSim 6.0 $tol))
}

Write-Output 'Test 14: boundaries independent of the blink phase'
foreach ($off in 0, 10, 25, 40) {
    $ph = @(
        (New-Phase 3 1 1 @{ G2 = 'G'; P2 = 'DW' }),
        (New-Phase 7 1 2 @{ G2 = 'G'; P2 = 'W' }),
        (New-Phase 15 1 2 @{ G2 = 'G'; P2 = 'FDW' }),
        (New-Phase 4 1 2 @{ G2 = 'Y'; P2 = 'DW' }),
        (New-Phase 2 1 2 @{ P2 = 'DW' })
    )
    $r = Invoke-Tool (New-Trace 1 $ph $off)
    $fdw = Get-Iv $r 'P2' 'FDW'
    $dw = Get-IvAll $r 'P2' 'DW'
    Check "ped W/FDW/DW, blink offset $off : W 7.000, FDW 10.000..25.000" ((Near (Get-Iv $r 'P2' 'W').DurSim 7.0 0.011) -and (Near $fdw.StartSim 10.0 0.011) -and (Near $fdw.DurSim 15.0 0.011)) "$($fdw.StartSim)/$($fdw.DurSim)"
    Check "ped W/FDW/DW, blink offset $off : following DW starts at 25.000, no ambiguity flag" ((Near $dw[-1].StartSim 25.0 0.011) -and (-not $fdw.AmbStart) -and (-not $fdw.AmbEnd)) "$($dw[-1].StartSim) amb=$($fdw.AmbEnd)"
    foreach ($sp in 3, 7) {
        $tol = 0.011 * $sp + 0.002
        $r = Invoke-Tool (New-Trace $sp (Get-StartupPhases (5 * $sp)) $off)
        Check "startup x$sp, blink offset $off : G4 FR ends at 10, G1 <R is 6.000 s" ((Near (Get-Iv $r 'G4' 'FR').DurSim 10.0 $tol) -and (Near (Get-Iv $r 'G1' '<R').DurSim 6.0 $tol) -and (Near (Get-Iv $r 'G1' '<R').StartSim 10.0 $tol)) "$((Get-Iv $r 'G4' 'FR').DurSim) $((Get-Iv $r 'G1' '<R').DurSim)"
    }
    $ph = @((Phase-Rest 5), (New-Phase 4 5 0 $flashAll))
    $r = Invoke-Tool (New-Trace 1 $ph $off)
    $okAll = $true; $why = ''
    foreach ($gk in 'G4', 'G8') {
        $fr = Get-Iv $r $gk 'FR'; $rr = Get-Iv $r $gk 'R'
        if (-not ((Near $fr.StartSim 5.0 0.011) -and (Near $rr.EndSim 5.0 0.011))) { $okAll = $false; $why += " $gk R end $($rr.EndSim) FR start $($fr.StartSim)" }
    }
    foreach ($gk in 'G3', 'G7') {
        $fr = Get-Iv $r $gk 'F<R'; $rr = Get-Iv $r $gk '<R'
        if (-not ((Near $fr.StartSim 5.0 0.011) -and (Near $rr.EndSim 5.0 0.011))) { $okAll = $false; $why += " $gk <R end $($rr.EndSim) F<R start $($fr.StartSim)" }
    }
    Check "fault from rest, blink offset $off : red to flashing red reported at 5.000" $okAll $why
}
# no other lamp changes at the boundary: the tool cannot know, so it must say so
foreach ($off in 0, 25) {
    $ph = @((New-Phase 10 1 1 @{}), (New-Phase 5 1 1 @{ P2 = 'FDW' }), (New-Phase 5 1 1 @{}), (New-Phase 5 1 1 @{ G6 = 'G' }))
    $r = Invoke-Tool (New-Trace 1 $ph $off)
    $fdw = Get-Iv $r 'P2' 'FDW'
    $dwBefore = (Get-IvAll $r 'P2' 'DW')[0]
    $dwAfter = (Get-IvAll $r 'P2' 'DW')[-1]
    $startOk = (($fdw.StartSim -ge 10.0 - 0.011) -and ($fdw.StartSim -le 10.5 + 0.011))
    $endOk = (($fdw.EndSim -ge 15.0 - 0.511) -and ($fdw.EndSim -le 15.0 + 0.011))
    Check "uncorroborated FDW, offset $off : boundaries within 0.5 s of the truth and flagged" ($startOk -and $endOk -and $fdw.AmbStart -and $fdw.AmbEnd -and $dwBefore.AmbEnd -and $dwAfter.AmbStart) "start=$($fdw.StartSim) end=$($fdw.EndSim) flags=$($fdw.AmbStart)/$($fdw.AmbEnd)"
    Check "uncorroborated FDW, offset $off : table marks ~ and the NOTE explains" ((($r.Text -join "`n") -match '\d~') -and (($r.Text -join "`n") -match 'NOTE: \d+ blink boundary.*ambiguous'))
}
# a controller change on the boundary pins it exactly, whatever the phase
foreach ($off in 0, 10, 25, 40) {
    $ph = @((New-Phase 10 1 1 @{ G2 = 'G' }), (New-Phase 5 1 1 @{ G2 = 'Y'; P2 = 'FDW' }), (New-Phase 5 1 1 @{ G2 = 'R' }), (New-Phase 5 1 1 @{ G6 = 'G' }))
    $r = Invoke-Tool (New-Trace 1 $ph $off)
    $fdw = Get-Iv $r 'P2' 'FDW'
    Check "corroborated FDW, offset $off : exactly 10.000..15.000, not flagged" ((Near $fdw.StartSim 10.0 0.011) -and (Near $fdw.EndSim 15.0 0.011) -and (-not $fdw.AmbStart) -and (-not $fdw.AmbEnd)) "$($fdw.StartSim)..$($fdw.EndSim)"
}

Write-Output 'Test 15: invalid lamp combinations are evaluated by the lamps they show'
$ph = @((Phase-AllRed 2 1 1), (New-Phase 5 1 8 @{ G4 = 'G'; G2 = 'R+G' }), (Phase-AllRed 2 1 1))
$r = Invoke-Tool (New-Trace 1 $ph)
$a1 = Get-Assertion $r 'A1'
$msg = (@($a1.Violations) -join ' | ')
Check 'G2 red+green with G4 green: A1 FAIL naming G2, G4 and BAD(R+G)' (($a1.Status -eq 'FAIL') -and ($msg -match 'G2') -and ($msg -match 'G4') -and ($msg -match 'BAD\(R\+G\)')) "$($a1.Status) $msg"
Check 'BAD note still printed' (($r.Text -join "`n") -match 'NOTE: 1 interval')
$ph = @((Phase-AllRed 2 1 1), (New-Phase 5 1 8 @{ G4 = 'G'; G2 = 'R+Y' }), (Phase-AllRed 2 1 1))
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'G2 red+yellow with G4 green: A1 FAIL' ((Get-Assertion $r 'A1').Status -eq 'FAIL')
$ph = @((Phase-AllRed 2 1 1), (New-Phase 5 1 8 @{ G4 = 'G'; P2 = 'DW+W' }), (Phase-AllRed 2 1 1))
$r = Invoke-Tool (New-Trace 1 $ph)
$msg = (@((Get-Assertion $r 'A1').Violations) -join ' | ')
Check 'P2 DON''T WALK+WALK with G4 green: A1 FAIL naming P2' (((Get-Assertion $r 'A1').Status -eq 'FAIL') -and ($msg -match 'P2')) $msg
$ph = @((Phase-AllRed 2 1 1), (New-Phase 5 1 1 @{ G6 = 'G'; G2 = 'R+G' }), (Phase-AllRed 2 1 1))
$r = Invoke-Tool (New-Trace 1 $ph)
Check 'G2 red+green with G6 green (same side): no conflict' ((Get-Assertion $r 'A1').Status -eq 'PASS')
$ph = @((Phase-AllRed 2 1 1), (New-Phase 3 1 1 @{ G2 = 'R+G' }), (Phase-AllRed 3 1 1))
$r = Invoke-Tool (New-Trace 1 $ph)
$a3 = Get-Assertion $r 'A3'
Check 'G2 red+green ending in red without yellow: A3 FAIL' (($a3.Status -eq 'FAIL') -and ((@($a3.Violations) -join ' ') -match 'G2')) ((@($a3.Violations) -join ' '))

Write-Output 'Test 16: performance (2000 entries)'
$big = New-Object System.Collections.Generic.List[object]
for ($i = 0; $i -lt 2000; $i++) {
    $real = $i / 100.0
    $on = (($i % 2) -eq 0)
    [UInt64]$w = 0
    if ($on) { $w = [UInt64]1 -shl 4 } else { $w = [UInt64]1 -shl 7 }
    $w = $w -bor ([UInt64]1 -shl (($i % 7) * 4 + 1))
    [void]$big.Add([pscustomobject][ordered]@{ fSimTime = $real; fRealTime = $real; nLamps = $w; nMode = 1; nStage = 1 })
}
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$r = Invoke-Tool $big.ToArray()
$sw.Stop()
Check "2000 entries, a change at every entry: analysed in under 20 s ($([Math]::Round($sw.Elapsed.TotalSeconds, 1)) s)" ($sw.Elapsed.TotalSeconds -lt 20 -and $null -ne $r.Json)
# a full ring of pure blinking (four groups toggling together every half period)
$flashRing = New-Object System.Collections.Generic.List[object]
for ($i = 0; $i -lt 2000; $i++) {
    $real = $i * 0.5
    $on = (($i % 2) -eq 0)
    $st = @{ G2 = 'FY'; G6 = 'FY'; G4 = 'FR'; G8 = 'FR'; G1 = 'F<R'; G3 = 'F<R'; G5 = 'F<R'; G7 = 'F<R'; P2 = 'dark'; P4 = 'dark'; P6 = 'dark'; P8 = 'dark' }
    [void]$flashRing.Add([pscustomobject][ordered]@{ fSimTime = $real; fRealTime = $real; nLamps = (Get-StateLamps (New-State $st) $on); nMode = 3; nStage = 0 })
}
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$r = Invoke-Tool $flashRing.ToArray()
$sw.Stop()
Check "2000 entries of pure flash: analysed in under 20 s ($([Math]::Round($sw.Elapsed.TotalSeconds, 1)) s), one FR interval" ($sw.Elapsed.TotalSeconds -lt 20 -and (@($r.Json.Intervals | Where-Object { $_.Group -like 'G4*' }).Count -eq 1) -and (Test-AllPass $r)) "$(@($r.Json.Intervals | Where-Object { $_.Group -like 'G4*' }).Count)"

Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue

Write-Output ''
Write-Output ("TEST RESULT: {0} passed, {1} failed" -f $script:Passed, $script:Failed)
if ($script:Failed -gt 0) { exit 1 }
exit 0
