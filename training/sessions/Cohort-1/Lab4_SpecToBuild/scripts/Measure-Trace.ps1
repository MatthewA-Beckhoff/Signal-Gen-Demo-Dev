<#
.SYNOPSIS
  Decodes the PLC lamp trace (GVL_Test.aTrace) into per-group indication intervals and
  checks safety/sequence assertions. Read-only measuring tool; exit code is always 0.

.DESCRIPTION
  Input is a JSON array of {fSimTime,fRealTime,nLamps,nMode,nStage}, oldest first, or -Live
  (TcXaeMgmt, read-only). Per signal group the lamp bits become segments; blinking is
  collapsed into one interval (FR, FY, F<R, FDW, FYA).

  Blink collapse rule: a run is a maximal alternation X, dark, X, dark ... in which every
  dark segment and every flashing-capable X segment lasts <= 0.55 s real (half period 0.5 s
  plus 10 %; FYA on-segments may be any length: the FYA lamp is always a flashing
  indication) and every lit/dark edge sits on the blink grid. The interval starts at
  the first change away from the previous indication (a leading dark segment is part of
  the run) and ends where the next segment outside the run starts (a trailing dark segment
  is part of the run). Flashing-capable X: through R, Y; left red arrow; ped DON'T WALK.
  BlinkOn/BlinkOff are mean real on/off times over the run's interior segments (first and
  last segment of the run left out because they can be partial); short runs fall back to
  all complete segments.

  Blink grid: all lamps blink from one real-time clock, so every genuine blink edge falls
  on the same raster of 0.5 s. The tool measures that raster from the full-length halves in
  the trace. A lit/dark edge off the raster is a controller change, not a blink: a steady
  lamp lasting <= 0.55 s next to a blink therefore stays a steady interval (short all-red at
  a high speed factor).

  Lit-edge ambiguity: when a blink starts or stops in its lit phase, the lit half runs
  into a steady lamp of the same colour and the lamp data alone cannot say where the blink
  ended. The tool takes the nearest controller change in the window instead: an entry of
  another group that changes between two different lit codes within the 0.5 s half. Without
  such an entry the boundary is placed at the blink edge and marked with ~ in the table
  (AmbStart / AmbEnd in the JSON): the true time lies up to 0.5 s real on the side of the
  steady lamp.

  Assertions: A1 conflict, A2 FYA rule, A3 change sequence, A4 yellow duration.
  A2 (a) is checked at the first lit FYA edge of the interval.
  A3: a missing yellow is INFO instead of FAIL if the entry where the green ended, or the
  entry after it, has nMode 5 (monitor override).
  An invalid lamp combination (BAD(...)) is evaluated by the lamps it shows: any green,
  yellow or WALK lamp counts as active in A1, a green lamp counts as green in A3.

.PARAMETER InputFile  JSON array of entries.
.PARAMETER Live       Read from the PLC (TcXaeMgmt, port 851). Never writes.
.PARAMETER SaveRaw    Save the ordered entries as JSON.
.PARAMETER From       Restrict table and assertions to intervals overlapping [From,To] (sim s).
.PARAMETER To         See From.
.PARAMETER Groups     Restrict the interval table, e.g. G1,G2,P2 (prefix match).
.PARAMETER AsJson     Also write intervals and assertion results as JSON.
.PARAMETER Quiet      Print only the mode/stage timeline and the assertion block.
.PARAMETER StrictYellowOverlap
  Apply SPEC 7.2 literally: a protected left in yellow arrow conflicts with its opposing through
  in yellow. Default: that overlap is allowed, because SPEC 4.5 T1/T7 has the arrow and the ball
  go yellow together (both are clearing). A yellow arrow against a GREEN through still conflicts.
.PARAMETER SelfTestRing  Hidden: self-test of the ring ordering function.
#>
[CmdletBinding()]
param(
    [string]$InputFile,
    [switch]$Live,
    [string]$SaveRaw,
    [double]$From = [double]::NegativeInfinity,
    [double]$To = [double]::PositiveInfinity,
    [string[]]$Groups,
    [string]$AsJson,
    [switch]$Quiet,
    [switch]$StrictYellowOverlap,
    [switch]$SelfTestRing
)

# ---------------------------------------------------------------- constants
$script:BlinkHalf = 0.5         # s real: half period of the 1 Hz blink
$script:BlinkMaxReal = 0.55     # s real: longest on/off half of a blink (half period + 10 %)
$script:GridTol = 0.015         # s real: tolerance for "edge sits on the blink grid" (1.5 cycles)
$script:Phi = [double]::NaN     # s real: blink grid phase, measured from the trace (NaN = unknown)
$script:MinYellowSim = 3.0      # s sim: lowest allowed yellow
$script:CycleReal = 0.01        # s real: one PLC cycle
$script:RingSize = 2000
$script:Inv = [System.Globalization.CultureInfo]::InvariantCulture
$script:ModeNames = @('Startup', 'Normal', 'FlashEntry', 'Flash', 'FlashExit', 'Fault')
$script:StageNames = @('None', 'NsRest', 'Nb', 'Sb', 'NsLefts', 'EwLefts', 'Eb', 'Wb', 'Ew')
$script:FaultMode = 5

# Name, kind (T through, L left, P ped), lowest lamp bit, barrier side
$script:Grp = @()
$groupDefs = @(
    @('G1-SBL', 'L', 0, 'NS'), @('G2-NBT', 'T', 4, 'NS'), @('G3-WBL', 'L', 8, 'EW'), @('G4-EBT', 'T', 12, 'EW'),
    @('G5-NBL', 'L', 16, 'NS'), @('G6-SBT', 'T', 20, 'NS'), @('G7-EBL', 'L', 24, 'EW'), @('G8-WBT', 'T', 28, 'EW'),
    @('P2-E', 'P', 32, 'NS'), @('P4-S', 'P', 34, 'EW'), @('P6-W', 'P', 36, 'NS'), @('P8-N', 'P', 38, 'EW')
)
$gi = 0
foreach ($d in $groupDefs) {
    $script:Grp += [pscustomobject]@{ Index = $gi; Name = $d[0]; Key = $d[0].Substring(0, 2); Kind = $d[1]; Bit = $d[2]; Side = $d[3] }
    $gi++
}
$script:KeyIndex = @{}
foreach ($g in $script:Grp) { $script:KeyIndex[$g.Key] = $g.Index }
# opposing through of each left; protected-left conflict partners (through and crosswalk)
$script:Opposing = @{ 'G1' = 'G2'; 'G5' = 'G6'; 'G3' = 'G4'; 'G7' = 'G8' }
$script:Partners = @{ 'G1' = @('G2', 'P2'); 'G5' = @('G6', 'P6'); 'G3' = @('G4', 'P4'); 'G7' = @('G8', 'P8') }

# ---------------------------------------------------------------- small helpers
function Format-F3 {
    param($v)
    if ($null -eq $v) { return '-' }
    $d = [double]$v
    if ([double]::IsNaN($d)) { return 'n/a' }
    return $d.ToString('F3', $script:Inv)
}

function Get-ModeName {
    param([int]$m)
    if ($m -ge 0 -and $m -lt $script:ModeNames.Count) { return $script:ModeNames[$m] }
    return "Mode$m"
}

function Get-StageName {
    param([int]$s)
    if ($s -ge 0 -and $s -lt $script:StageNames.Count) { return $script:StageNames[$s] }
    return "Stage$s"
}

function ConvertTo-Double {
    param($v)
    if ($null -eq $v) { throw 'numeric field missing' }
    if ($v -is [string]) { return [double]::Parse($v.Trim(), $script:Inv) }
    return [double]$v
}

function ConvertTo-LampMask {
    param($v)
    if ($null -eq $v) { throw 'nLamps missing' }
    if ($v -is [string]) {
        $t = $v.Trim()
        if ($t -match '^0[xX][0-9a-fA-F]+$') { return [Convert]::ToUInt64($t.Substring(2), 16) }
        if ($t.StartsWith('-')) { return [BitConverter]::ToUInt64([BitConverter]::GetBytes([Int64]::Parse($t, $script:Inv)), 0) }
        return [UInt64]::Parse($t, $script:Inv)
    }
    if ($v -lt 0) { return [BitConverter]::ToUInt64([BitConverter]::GetBytes([Int64]$v), 0) }
    return [UInt64]$v
}

function Get-Field {
    # Reads a field by name from a hashtable, object, or a wrapper with a Value property.
    param($o, [string]$name)
    if ($null -eq $o) { return $null }
    if ($o -is [System.Collections.IDictionary]) {
        foreach ($k in $o.Keys) { if ([string]$k -ieq $name) { return $o[$k] } }
        if ($o.Contains('Value')) { return Get-Field $o['Value'] $name }
        return $null
    }
    $p = $o.PSObject.Properties[$name]
    if ($null -ne $p) { return $p.Value }
    $v = $o.PSObject.Properties['Value']
    if ($null -ne $v -and $null -ne $v.Value -and -not ($v.Value -is [ValueType])) { return Get-Field $v.Value $name }
    return $null
}

function Get-Scalar {
    # Read-TcValue returns the value itself or a wrapper with a Value property.
    param($raw)
    if ($raw -is [ValueType] -or $raw -is [string]) { return $raw }
    return (Get-Field $raw 'Value')
}

function ConvertTo-TraceEntry {
    # Normalises one raw entry (JSON object, PLC struct) into the internal shape.
    param($o)
    $sim = $null; $real = $null; $lamps = $null; $mode = $null; $stage = $null
    if ($o -is [System.Management.Automation.PSCustomObject]) {
        # fast path for parsed JSON
        $sim = $o.fSimTime; $real = $o.fRealTime; $lamps = $o.nLamps; $mode = $o.nMode; $stage = $o.nStage
    }
    if ($null -eq $sim -or $null -eq $real -or $null -eq $lamps) {
        $sim = Get-Field $o 'fSimTime'
        $real = Get-Field $o 'fRealTime'
        $lamps = Get-Field $o 'nLamps'
        $mode = Get-Field $o 'nMode'
        $stage = Get-Field $o 'nStage'
    }
    if ($null -eq $sim -or $null -eq $real -or $null -eq $lamps) { throw 'trace entry lacks fSimTime/fRealTime/nLamps' }
    if ($null -eq $mode) { $mode = 0 }
    if ($null -eq $stage) { $stage = 0 }
    return [pscustomobject]@{
        SimT = (ConvertTo-Double $sim); RealT = (ConvertTo-Double $real)
        Lamps = [UInt64](ConvertTo-LampMask $lamps); Mode = [int](ConvertTo-Double $mode); Stage = [int](ConvertTo-Double $stage)
    }
}

# ---------------------------------------------------------------- ring ordering
function Get-OrderedTrace {
    <# Orders a ring read from the PLC, oldest first. Ring is the array as read (position p is
       aTrace[p+1]); Index = nTraceIndex (next write position, 1-based); Count = nTraceCount. #>
    param([object[]]$Ring, [UInt64]$Index, [UInt64]$Count, [int]$Size = 0)
    if ($Size -le 0) { $Size = $Ring.Count }
    $out = New-Object System.Collections.Generic.List[object]
    if ($Count -eq 0) { return , $out.ToArray() }
    if ($Count -le [UInt64]$Size) {
        for ($p = 0; $p -lt [int]$Count; $p++) { [void]$out.Add($Ring[$p]) }
    }
    else {
        if ($Index -lt 1 -or $Index -gt [UInt64]$Size) { throw "nTraceIndex $Index outside 1..$Size" }
        $start = [int]$Index - 1
        for ($p = $start; $p -lt $Size; $p++) { [void]$out.Add($Ring[$p]) }
        for ($p = 0; $p -lt $start; $p++) { [void]$out.Add($Ring[$p]) }
    }
    return , $out.ToArray()
}

function Test-RingOrdering {
    # Simulates a ring of 10 slots written 4, 10 and 23 times; returns a list of failure texts.
    $fails = New-Object System.Collections.Generic.List[string]
    $size = 10
    foreach ($total in 0, 4, 10, 23) {
        $ring = New-Object 'object[]' $size
        $idx = 1
        for ($w = 1; $w -le $total; $w++) {
            $ring[$idx - 1] = $w
            $idx++
            if ($idx -gt $size) { $idx = 1 }
        }
        $got = Get-OrderedTrace -Ring $ring -Index ([UInt64]$idx) -Count ([UInt64]$total) -Size $size
        $firstSeq = 1
        if ($total -gt $size) { $firstSeq = $total - $size + 1 }
        $expectN = [Math]::Min($total, $size)
        $ok = ($got.Count -eq $expectN)
        for ($q = 0; $ok -and $q -lt $got.Count; $q++) { if ($got[$q] -ne ($firstSeq + $q)) { $ok = $false } }
        if (-not $ok) { [void]$fails.Add("count $total index $idx got [" + ($got -join ',') + ']') }
    }
    return , $fails.ToArray()
}

# ---------------------------------------------------------------- live read
function Read-LiveTrace {
    Import-Module TcXaeMgmt -ErrorAction Stop
    $s = New-TcSession -NetId Local -Port 851
    try {
        $count = [UInt64](ConvertTo-Double (Get-Scalar (Read-TcValue -Session $s -Path 'GVL_Test.nTraceCount')))
        $index = [UInt64](ConvertTo-Double (Get-Scalar (Read-TcValue -Session $s -Path 'GVL_Test.nTraceIndex')))
        $size = $script:RingSize
        $used = $size
        if ($count -lt [UInt64]$size) { $used = [int]$count }
        $ring = $null
        try {
            $raw = Read-TcValue -Session $s -Path 'GVL_Test.aTrace'
            $list = New-Object System.Collections.Generic.List[object]
            foreach ($item in @($raw)) { [void]$list.Add((ConvertTo-TraceEntry $item)) }
            if ($list.Count -ge $used) { $ring = $list.ToArray() }
        }
        catch { $ring = $null }
        if ($null -eq $ring) {
            # fall back to element-wise reads, only the used range
            $list = New-Object System.Collections.Generic.List[object]
            for ($p = 1; $p -le $used; $p++) {
                $e = $null
                try { $e = ConvertTo-TraceEntry (Read-TcValue -Session $s -Path "GVL_Test.aTrace[$p]") }
                catch {
                    $f = @{}
                    foreach ($fn in 'fSimTime', 'fRealTime', 'nLamps', 'nMode', 'nStage') {
                        $f[$fn] = Read-TcValue -Session $s -Path "GVL_Test.aTrace[$p].$fn"
                    }
                    $e = ConvertTo-TraceEntry $f
                }
                [void]$list.Add($e)
            }
            $ring = $list.ToArray()
        }
        $ordSize = $ring.Count
        if ($count -gt [UInt64]$size) { $ordSize = $size }
        return (Get-OrderedTrace -Ring $ring -Index $index -Count $count -Size $ordSize)
    }
    finally {
        Close-TcSession -Session $s
    }
}

# ---------------------------------------------------------------- decoding
$script:NameCache = @{}
$script:EffCache = @{}

function Get-IndicationName {
    param([string]$Kind, [int]$Code)
    $ck = "$Kind$Code"
    $hit = $script:NameCache[$ck]
    if ($null -ne $hit) { return $hit }
    $name = $null
    if ($Code -eq 0) { $name = 'dark' }
    elseif ($Kind -eq 'T') {
        if ($Code -eq 1) { $name = 'R' } elseif ($Code -eq 2) { $name = 'Y' } elseif ($Code -eq 8) { $name = 'G' }
        else { $names = @('R', 'Y', '?', 'G') }
    }
    elseif ($Kind -eq 'L') {
        if ($Code -eq 1) { $name = '<R' } elseif ($Code -eq 2) { $name = '<Y' } elseif ($Code -eq 4) { $name = 'FYA' } elseif ($Code -eq 8) { $name = '<G' }
        else { $names = @('<R', '<Y', 'FYA', '<G') }
    }
    else {
        if ($Code -eq 1) { $name = 'DW' } elseif ($Code -eq 2) { $name = 'W' }
        else { $names = @('DW', 'W') }
    }
    if ($null -eq $name) {
        $on = @()
        for ($b = 0; $b -lt $names.Count; $b++) { if (($Code -band (1 -shl $b)) -ne 0) { $on += $names[$b] } }
        $name = 'BAD(' + ($on -join '+') + ')'
    }
    $script:NameCache[$ck] = $name
    return $name
}

function Get-EffectiveInd {
    # The indication the safety checks use. A valid indication is itself; BAD(...) is taken by the
    # most permissive lamp it shows (G over Y over R, <G over <Y over FYA over <R, W over DW).
    param([string]$Kind, [string]$Ind)
    if (-not $Ind.StartsWith('BAD(')) { return $Ind }
    $ck = "$Kind$Ind"
    $hit = $script:EffCache[$ck]
    if ($null -ne $hit) { return $hit }
    $lamps = $Ind.Substring(4, $Ind.Length - 5).Split('+')
    $eff = $Ind
    if ($Kind -eq 'T') {
        if ($lamps -contains 'G') { $eff = 'G' } elseif ($lamps -contains 'Y') { $eff = 'Y' } else { $eff = 'R' }
    }
    elseif ($Kind -eq 'L') {
        if ($lamps -contains '<G') { $eff = '<G' } elseif ($lamps -contains '<Y') { $eff = '<Y' } elseif ($lamps -contains 'FYA') { $eff = 'FYA' } else { $eff = '<R' }
    }
    else {
        if ($lamps -contains 'W') { $eff = 'W' } else { $eff = 'DW' }
    }
    $script:EffCache[$ck] = $eff
    return $eff
}

function Get-FlashName {
    param([string]$Kind, [int]$Code)
    if ($Kind -eq 'T') { if ($Code -eq 1) { return 'FR' } else { return 'FY' } }
    if ($Kind -eq 'L') { if ($Code -eq 1) { return 'F<R' } else { return 'FYA' } }
    return 'FDW'
}

function Test-FlashCode {
    # Is this lamp code a flashing indication when it alternates with dark?
    param([string]$Kind, [int]$Code)
    if ($Kind -eq 'T') { return ($Code -eq 1 -or $Code -eq 2) }
    if ($Kind -eq 'L') { return ($Code -eq 1 -or $Code -eq 4) }
    return ($Code -eq 1)
}

function Get-Segments {
    # Run-length encodes the per-entry codes: parallel arrays, segment q covers entries Start[q]..End[q]-1.
    param($Codes, $Real, [int]$n)
    $c = New-Object System.Collections.Generic.List[int]
    $s = New-Object System.Collections.Generic.List[int]
    $e = New-Object System.Collections.Generic.List[int]
    $d = New-Object System.Collections.Generic.List[double]
    $start = 0
    for ($k = 1; $k -le $n; $k++) {
        if ($k -eq $n -or $Codes[$k] -ne $Codes[$start]) {
            $endT = $Real[$n - 1]
            if ($k -lt $n) { $endT = $Real[$k] }
            $c.Add($Codes[$start]); $s.Add($start); $e.Add($k); $d.Add($endT - $Real[$start])
            $start = $k
        }
    }
    return [pscustomobject]@{ M = $c.Count; Code = $c.ToArray(); Start = $s.ToArray(); End = $e.ToArray(); Dur = $d.ToArray() }
}

function Get-BlinkPhase {
    # Measures the phase of the blink raster (s real, modulo the half period) from lit/dark edges
    # between two full-length halves. NaN if there is no such edge or the edges disagree.
    param($SegList, $Real)
    $half = $script:BlinkHalf
    $sumS = 0.0; $sumC = 0.0; $cnt = 0
    foreach ($sg in $SegList) {
        for ($q = 0; $q -lt ($sg.M - 2); $q++) {
            if ((($sg.Code[$q] -eq 0) -ne ($sg.Code[$q + 1] -eq 0)) -and [Math]::Abs($sg.Dur[$q] - $half) -le 0.03 -and [Math]::Abs($sg.Dur[$q + 1] - $half) -le 0.03) {
                $ang = 2.0 * [Math]::PI * ($Real[$sg.Start[$q + 1]] / $half)
                $sumS += [Math]::Sin($ang); $sumC += [Math]::Cos($ang); $cnt++
            }
        }
    }
    if ($cnt -eq 0) { return [double]::NaN }
    $r = [Math]::Sqrt($sumS * $sumS + $sumC * $sumC) / $cnt
    if ($r -lt 0.9) { return [double]::NaN }
    $phi = [Math]::Atan2($sumS, $sumC) / (2.0 * [Math]::PI) * $half
    if ($phi -lt 0) { $phi += $half }
    return $phi
}

function Test-OnGrid {
    # Does an edge at real time t sit on the blink raster? True when the raster is unknown.
    param([double]$t)
    if ([double]::IsNaN($script:Phi)) { return $true }
    $x = ($t - $script:Phi) / $script:BlinkHalf
    return (([Math]::Abs($x - [Math]::Round($x)) * $script:BlinkHalf) -le $script:GridTol)
}

function Get-Corroboration {
    # Entries at which some group visibly changes by a controller action, not by blinking.
    #  In : start of a lit segment whose lit code differs from the one before it (directly or across one dark).
    #  Out: start of the dark segment between two different lit codes, where the first lit segment is not itself
    #       part of a blink (it follows a different lit code or a long dark): a controller turn-off, not a blink edge.
    param($SegList)
    $limit = $script:BlinkMaxReal + 1e-9
    $inSet = New-Object 'System.Collections.Generic.HashSet[int]'
    $outSet = New-Object 'System.Collections.Generic.HashSet[int]'
    foreach ($sg in $SegList) {
        for ($q = 1; $q -lt $sg.M; $q++) {
            $c = $sg.Code[$q]
            if ($c -eq 0) { continue }
            $p = $q - 1
            $pl = $sg.Code[$p]
            $dark = $false
            if ($pl -eq 0 -and $p -ge 1) { $dark = $true; $pl = $sg.Code[$p - 1] }
            if ($pl -ne 0 -and $pl -ne $c) {
                [void]$inSet.Add($sg.Start[$q])
                if ($dark -and $p -ge 2 -and ($sg.Code[$p - 2] -ne 0 -or $sg.Dur[$p - 2] -gt $limit)) { [void]$outSet.Add($sg.Start[$p]) }
            }
        }
    }
    return [pscustomobject]@{ In = $inSet; Out = $outSet }
}

function Find-Hint {
    # First (or, with $Latest, last) corroborated entry strictly inside segment q within the time window [lo, hi]; -1 if none.
    param($Sg, [int]$q, $Set, $Real, [double]$lo, [double]$hi, [bool]$Latest = $false)
    $first = $Sg.Start[$q] + 1
    $last = $Sg.End[$q] - 1
    if ($Latest) {
        for ($e = $last; $e -ge $first; $e--) {
            $t = $Real[$e]
            if ($t -lt $lo) { break }
            if ($t -le $hi -and $Set.Contains($e)) { return $e }
        }
        return -1
    }
    for ($e = $first; $e -le $last; $e++) {
        $t = $Real[$e]
        if ($t -gt $hi) { break }
        if ($t -ge $lo -and $Set.Contains($e)) { return $e }
    }
    return -1
}

function New-Interval {
    param($Grp, [string]$Ind, [bool]$Flash, [int]$StartIdx, [int]$EndIdx, [int]$FirstOnIdx, $On, $Off, $Ctx, [bool]$AmbS = $false, [bool]$AmbE = $false)
    $n = $Ctx.N
    $e = [Math]::Min($EndIdx, $n - 1)
    $ss = [Math]::Round($Ctx.Sim[$StartIdx], 6); $es = [Math]::Round($Ctx.Sim[$e], 6)
    $sr = [Math]::Round($Ctx.Real[$StartIdx], 6); $er = [Math]::Round($Ctx.Real[$e], 6)
    return [pscustomobject][ordered]@{
        Group = $Grp.Name; Ind = $Ind; Eff = (Get-EffectiveInd $Grp.Kind $Ind); Flash = $Flash
        StartSim = $ss; EndSim = $es; DurSim = [Math]::Round($es - $ss, 6)
        StartReal = $sr; EndReal = $er; DurReal = [Math]::Round($er - $sr, 6)
        BlinkOn = $On; BlinkOff = $Off; Open = ($EndIdx -ge $n)
        AmbStart = $AmbS; AmbEnd = $AmbE
        StartIdx = $StartIdx; EndIdx = $EndIdx; FirstOnIdx = $FirstOnIdx; GroupIndex = $Grp.Index
    }
}

function Set-IntervalEnd {
    # Moves the end of an interval to entry $EndIdx (used when a blink run takes over the tail of a steady lamp).
    param($Iv, [int]$EndIdx, $Ctx, [bool]$AmbE)
    $n = $Ctx.N
    $e = [Math]::Min($EndIdx, $n - 1)
    $Iv.EndIdx = $EndIdx
    $Iv.EndSim = [Math]::Round($Ctx.Sim[$e], 6)
    $Iv.EndReal = [Math]::Round($Ctx.Real[$e], 6)
    $Iv.DurSim = [Math]::Round($Iv.EndSim - $Iv.StartSim, 6)
    $Iv.DurReal = [Math]::Round($Iv.EndReal - $Iv.StartReal, 6)
    $Iv.Open = ($EndIdx -ge $n)
    $Iv.AmbEnd = $AmbE
}

function Get-Mean {
    param($list)
    if ($list.Count -eq 0) { return $null }
    $sum = 0.0
    foreach ($x in $list) { $sum += $x }
    return [Math]::Round($sum / $list.Count, 6)
}

function Build-GroupIntervals {
    param($Grp, $Sg, $Ctx)
    $kind = $Grp.Kind
    $m = $Sg.M; $code = $Sg.Code; $sst = $Sg.Start; $sen = $Sg.End; $dur = $Sg.Dur
    $real = $Ctx.Real; $n = $Ctx.N
    $limit = $script:BlinkMaxReal + 1e-9
    $half = $script:BlinkHalf
    $tolG = $script:GridTol

    # which segments can be a blink half; which neighbours form a blink edge (lit/dark pair on the raster)
    $mem = New-Object 'bool[]' $m
    for ($q = 0; $q -lt $m; $q++) {
        $c = $code[$q]
        if ($c -eq 0) { $mem[$q] = ($dur[$q] -le $limit) }
        elseif ($kind -eq 'L' -and $c -eq 4) { $mem[$q] = $true }
        elseif (Test-FlashCode $kind $c) { $mem[$q] = ($dur[$q] -le $limit) }
    }
    $lnk = New-Object 'bool[]' ([Math]::Max($m, 1))
    for ($q = 0; $q -lt ($m - 1); $q++) {
        if ($mem[$q] -and $mem[$q + 1] -and (($code[$q] -eq 0) -ne ($code[$q + 1] -eq 0)) -and (Test-OnGrid $real[$sst[$q + 1]])) {
            $lnk[$q] = $true
            # a lone lit segment turned off by a controller change elsewhere at this very entry is steady, not a blink half
            if ($code[$q] -ne 0 -and $q -ge 1 -and -not ($code[$q - 1] -eq 0 -and $lnk[$q - 1]) -and $Ctx.Corr.Out.Contains($sst[$q + 1])) { $lnk[$q] = $false }
        }
    }

    $res = New-Object System.Collections.Generic.List[object]
    $ovStart = @{}      # segment -> entry index where its interval starts instead of the segment start
    $ambStart = @{}     # segment -> its interval start is ambiguous
    $i = 0
    while ($i -lt $m) {
        $emitFlash = $false
        if ($mem[$i]) {
            $xcode = 0
            if ($code[$i] -ne 0) { $xcode = $code[$i] }
            elseif (($i + 1) -lt $m -and $lnk[$i] -and $code[$i + 1] -ne 0) { $xcode = $code[$i + 1] }
            if ($xcode -ne 0) {
                $j = $i
                $mismatch = $false
                while (($j + 1) -lt $m -and $lnk[$j]) {
                    $nc = $code[$j + 1]
                    if ($nc -ne 0 -and $nc -ne $xcode) { $mismatch = $true; break }
                    $j++
                }
                # a lone lit segment plus one dark, with the dark leading straight into another flashing colour:
                # the dark belongs to that colour, the lone segment is steady
                if ($mismatch -and $j -eq ($i + 1) -and $code[$i] -ne 0) { $j = $i }
                $hasX = $false; $hasDark = $false
                for ($q = $i; $q -le $j; $q++) { if ($code[$q] -eq 0) { $hasDark = $true } else { $hasX = $true } }
                if ($hasX -and ($hasDark -or ($kind -eq 'L' -and $xcode -eq 4))) {
                    $emitFlash = $true
                    $startIdx = $sst[$i]
                    $ambS = $false
                    $endIdx = $sen[$j]
                    $ambE = $false

                    # ---- leading edge
                    if ($code[$i] -eq 0 -and $i -gt 0) {
                        $pq = $i - 1
                        $t = $real[$sst[$i]]
                        if ($code[$pq] -eq $xcode -and (-not $mem[$pq]) -and (Test-OnGrid $t)) {
                            # the first lit half merged into the steady lamp before it
                            # a controller turn-off of another group right at the dark start pins the start there
                            if (-not $Ctx.Corr.Out.Contains($sst[$i])) {
                                $h = Find-Hint $Sg $pq $Ctx.Corr.In $real ($t - $half - $tolG) $t $true
                                $prevIv = $res[$res.Count - 1]
                                if ($h -ge 0) {
                                    Set-IntervalEnd $prevIv $h $Ctx $false
                                    $startIdx = $h
                                }
                                else {
                                    $ambS = $true
                                    $prevIv.AmbEnd = $true
                                }
                            }
                        }
                    }
                    elseif ($code[$i] -ne 0 -and $i -gt 0 -and ($i + 1) -lt $m -and $lnk[$i]) {
                        # short lit first half: a controller change may sit inside it
                        $t = $real[$sst[$i + 1]]
                        $h = Find-Hint $Sg $i $Ctx.Corr.In $real ($t - $half - $tolG) $t $true
                        if ($h -ge 0) {
                            [void]$res.Add((New-Interval $Grp (Get-IndicationName $kind $code[$i]) $false $sst[$i] $h $sst[$i] $null $null $Ctx $false $false))
                            $startIdx = $h
                        }
                    }
                    # ---- trailing edge
                    if ($code[$j] -eq 0 -and ($j + 1) -lt $m) {
                        $lq = $j + 1
                        $t = $real[$sst[$lq]]
                        if ($code[$lq] -eq $xcode -and (-not $mem[$lq]) -and (Test-OnGrid $t)) {
                            # the last lit half merges into the steady lamp after it
                            # a controller change of another group right at the lit start pins the end there
                            if (-not $Ctx.Corr.In.Contains($sst[$lq])) {
                                $h = Find-Hint $Sg $lq $Ctx.Corr.In $real $t ($t + $half + $tolG)
                                if ($h -ge 0) {
                                    $endIdx = $h
                                    $ovStart[$lq] = $h
                                }
                                else {
                                    $ambE = $true
                                    $ambStart[$lq] = $true
                                }
                            }
                        }
                    }
                    $firstOn = $startIdx
                    for ($q = $i; $q -le $j; $q++) { if ($code[$q] -ne 0) { $firstOn = [Math]::Max($sst[$q], $startIdx); break } }
                    $on = New-Object System.Collections.Generic.List[double]
                    $off = New-Object System.Collections.Generic.List[double]
                    for ($q = $i + 1; $q -le $j - 1; $q++) {
                        if ($code[$q] -eq 0) { [void]$off.Add($dur[$q]) } else { [void]$on.Add($dur[$q]) }
                    }
                    if ($on.Count -eq 0 -or $off.Count -eq 0) {
                        $on.Clear(); $off.Clear()
                        $last = $j
                        if ($sen[$j] -ge $n) { $last = $j - 1 }      # open run: last segment is truncated
                        for ($q = $i; $q -le $last; $q++) {
                            if ($code[$q] -eq 0) { [void]$off.Add($dur[$q]) } else { [void]$on.Add($dur[$q]) }
                        }
                    }
                    [void]$res.Add((New-Interval $Grp (Get-FlashName $kind $xcode) $true $startIdx $endIdx $firstOn (Get-Mean $on) (Get-Mean $off) $Ctx $ambS $ambE))
                    $i = $j + 1
                }
            }
        }
        if (-not $emitFlash) {
            $si = $sst[$i]
            if ($ovStart.ContainsKey($i)) { $si = $ovStart[$i] }
            $aS = $ambStart.ContainsKey($i)
            [void]$res.Add((New-Interval $Grp (Get-IndicationName $kind $code[$i]) $false $si $sen[$i] $si $null $null $Ctx $aS $false))
            $i++
        }
    }
    return , $res.ToArray()
}

function Find-IntervalPos {
    param($Starts, [int]$k)
    $lo = 0; $hi = $Starts.Length - 1
    while ($lo -lt $hi) {
        $mid = [int][Math]::Ceiling(($lo + $hi) / 2.0)
        if ($Starts[$mid] -le $k) { $lo = $mid } else { $hi = $mid - 1 }
    }
    return $lo
}

# ---------------------------------------------------------------- analysis
function New-Assertion {
    param([string]$Id, [string]$Name)
    return [pscustomobject]@{
        Id = $Id; Name = $Name; Count = 0; InfoCount = 0
        Violations = (New-Object System.Collections.Generic.List[string])
        Info = (New-Object System.Collections.Generic.List[string])
    }
}

function Add-Violation {
    param($A, [string]$Text)
    $A.Count++
    if ($A.Violations.Count -lt 10) { [void]$A.Violations.Add($Text) }
}

function Add-Info {
    param($A, [string]$Text)
    $A.InfoCount++
    if ($A.Info.Count -lt 10) { [void]$A.Info.Add($Text) }
}

function Test-ActiveEff {
    # Does this (effective) indication conflict-relevant: lets traffic or pedestrians move?
    param([string]$Kind, [string]$Eff)
    if ($Kind -eq 'T') { return ($Eff -eq 'G' -or $Eff -eq 'Y') }
    if ($Kind -eq 'L') { return ($Eff -eq '<G' -or $Eff -eq '<Y' -or $Eff -eq 'FYA') }
    return ($Eff -eq 'W' -or $Eff -eq 'FDW')
}

function Invoke-TraceAnalysis {
    param($Entries, [double]$From = [double]::NegativeInfinity, [double]$To = [double]::PositiveInfinity, [bool]$Strict = $false)
    $n = $Entries.Count
    if ($n -eq 0) { throw 'trace is empty' }
    $sim = New-Object 'double[]' $n
    $real = New-Object 'double[]' $n
    $mode = New-Object 'int[]' $n
    $stage = New-Object 'int[]' $n
    $faultPref = New-Object 'int[]' ($n + 1)
    for ($k = 0; $k -lt $n; $k++) {
        $e = $Entries[$k]
        $sim[$k] = $e.SimT; $real[$k] = $e.RealT; $mode[$k] = $e.Mode; $stage[$k] = $e.Stage
        $faultPref[$k + 1] = $faultPref[$k]
        if ($e.Mode -eq $script:FaultMode) { $faultPref[$k + 1]++ }
    }

    # pass 1: per-group segments; blink raster; controller-change evidence
    $segList = New-Object 'object[]' $script:Grp.Count
    foreach ($g in $script:Grp) {
        $codes = New-Object 'int[]' $n
        $mask = 15
        if ($g.Kind -eq 'P') { $mask = 3 }
        $bit = $g.Bit
        for ($k = 0; $k -lt $n; $k++) { $codes[$k] = [int](($Entries[$k].Lamps -shr $bit) -band $mask) }
        $segList[$g.Index] = Get-Segments $codes $real $n
    }
    $script:Phi = Get-BlinkPhase $segList $real
    $ctx = [pscustomobject]@{ Sim = $sim; Real = $real; N = $n; Corr = (Get-Corroboration $segList) }

    # pass 2: intervals
    $gc = $script:Grp.Count
    $iv = New-Object 'object[]' $gc
    $starts = New-Object 'object[]' $gc
    foreach ($g in $script:Grp) {
        $list = Build-GroupIntervals $g $segList[$g.Index] $ctx
        $iv[$g.Index] = $list
        $st = New-Object 'int[]' $list.Count
        for ($q = 0; $q -lt $list.Count; $q++) { $st[$q] = $list[$q].StartIdx }
        $starts[$g.Index] = $st
    }

    # mode/stage timeline
    $timeline = New-Object System.Collections.Generic.List[object]
    for ($k = 0; $k -lt $n; $k++) {
        if ($k -eq 0 -or $mode[$k] -ne $mode[$k - 1] -or $stage[$k] -ne $stage[$k - 1]) {
            [void]$timeline.Add([pscustomobject][ordered]@{ SimTime = $sim[$k]; RealTime = $real[$k]; Mode = (Get-ModeName $mode[$k]); Stage = (Get-StageName $stage[$k]) })
        }
    }

    # ---- A1 conflict (sweep over the change instants, integer state per group)
    $a1 = New-Assertion 'A1' 'Conflict'
    $instSet = New-Object 'System.Collections.Generic.HashSet[int]'
    foreach ($g in $script:Grp) { foreach ($x in $iv[$g.Index]) { [void]$instSet.Add($x.StartIdx) } }
    $instants = New-Object 'int[]' $instSet.Count
    $instSet.CopyTo($instants)
    [Array]::Sort($instants)
    $actA = New-Object 'object[]' $gc      # per group: bool[] interval is active
    $protA = New-Object 'object[]' $gc     # per group: bool[] protected left arrow lit (<G or <Y)
    $cnt = New-Object 'int[]' $gc
    $ptr = New-Object 'int[]' $gc
    $isNs = New-Object 'bool[]' $gc
    foreach ($g in $script:Grp) {
        $list = $iv[$g.Index]
        $cnt[$g.Index] = $list.Count
        $isNs[$g.Index] = ($g.Side -eq 'NS')
        $aa = New-Object 'bool[]' $list.Count
        $pp = New-Object 'bool[]' $list.Count
        for ($q = 0; $q -lt $list.Count; $q++) {
            $aa[$q] = (Test-ActiveEff $g.Kind $list[$q].Eff)
            $pp[$q] = ($g.Kind -eq 'L' -and ($list[$q].Eff -eq '<G' -or $list[$q].Eff -eq '<Y'))
        }
        $actA[$g.Index] = $aa
        $protA[$g.Index] = $pp
    }
    $prevKeys = @{}
    foreach ($k in $instants) {
        $simK = $sim[$k]
        if ($simK -lt $From -or $simK -gt $To) { $prevKeys = @{}; continue }
        $nsAct = $false; $ewAct = $false; $prot = $false
        for ($gi = 0; $gi -lt $gc; $gi++) {
            $p = $ptr[$gi]
            $st = $starts[$gi]
            $c = $cnt[$gi]
            while (($p + 1) -lt $c -and $st[$p + 1] -le $k) { $p++ }
            $ptr[$gi] = $p
            if ($actA[$gi][$p]) { if ($isNs[$gi]) { $nsAct = $true } else { $ewAct = $true } }
            if ($protA[$gi][$p]) { $prot = $true }
        }
        if (-not (($nsAct -and $ewAct) -or $prot)) { $prevKeys = @{}; continue }
        $act = New-Object System.Collections.Generic.List[object]
        foreach ($g in $script:Grp) {
            $cur = $iv[$g.Index][$ptr[$g.Index]]
            if ($actA[$g.Index][$ptr[$g.Index]]) { [void]$act.Add([pscustomobject]@{ G = $g; Ind = $cur.Ind; Eff = $cur.Eff }) }
        }
        $keys = @{}
        for ($p = 0; $p -lt $act.Count; $p++) {
            for ($q = $p + 1; $q -lt $act.Count; $q++) {
                $a = $act[$p]; $b = $act[$q]
                $why = $null
                if ($a.G.Side -ne $b.G.Side) { $why = 'cross-barrier' }
                else {
                    foreach ($pair in @(@($a, $b), @($b, $a))) {
                        $l = $pair[0]; $o = $pair[1]
                        if ($l.G.Kind -eq 'L' -and ($l.Eff -eq '<G' -or $l.Eff -eq '<Y') -and ($script:Partners[$l.G.Key] -contains $o.G.Key)) {
                            $bothClearing = ($l.Eff -eq '<Y' -and $o.Eff -eq 'Y')
                            if ($Strict -or -not $bothClearing) { $why = 'protected left with ' + $o.G.Key }
                        }
                    }
                }
                if ($null -ne $why) {
                    $key = $a.G.Key + '/' + $b.G.Key
                    $keys[$key] = $true
                    if (-not $prevKeys.ContainsKey($key)) {
                        Add-Violation $a1 ("sim {0} real {1}: {2} ({3}={4}, {5}={6}) {7}" -f (Format-F3 $sim[$k]), (Format-F3 $real[$k]), $key, $a.G.Key, $a.Ind, $b.G.Key, $b.Ind, $why)
                    }
                }
            }
        }
        $prevKeys = $keys
    }

    # ---- A2 FYA rule
    $a2 = New-Assertion 'A2' 'FYA rule'
    foreach ($g in $script:Grp) {
        if ($g.Kind -ne 'L') { continue }
        $oppKey = $script:Opposing[$g.Key]
        $oppIdx = $script:KeyIndex[$oppKey]
        $list = $iv[$g.Index]
        for ($p = 0; $p -lt $list.Count; $p++) {
            $f = $list[$p]
            if ($f.Ind -ne 'FYA' -or $f.Open) { continue }
            if (-not (($f.StartSim -le $To) -and ($f.EndSim -ge $From))) { continue }
            $hi = [Math]::Min($f.EndIdx, $n - 1)
            if (($faultPref[$hi + 1] - $faultPref[$f.StartIdx]) -gt 0) { continue }
            $o = $iv[$oppIdx][(Find-IntervalPos $starts[$oppIdx] $f.FirstOnIdx)]
            # An FYA already running when the trace starts has no observed start: (a) can't be judged.
            if ($f.StartIdx -gt 0 -and $o.Eff -ne 'G') {
                Add-Violation $a2 ("{0} FYA starts sim {1}: opposing {2} is {3}, not G (a)" -f $g.Key, (Format-F3 $sim[$f.FirstOnIdx]), $oppKey, $o.Ind)
            }
            if (($p + 1) -lt $list.Count -and $list[$p + 1].Ind -eq '<Y') {
                $before = $iv[$oppIdx][(Find-IntervalPos $starts[$oppIdx] ($f.EndIdx - 1))]
                if ($before.Eff -ne 'G') {
                    Add-Violation $a2 ("{0} FYA->yellow at sim {1}: opposing {2} was already {3} before (b)" -f $g.Key, (Format-F3 $sim[$f.EndIdx]), $oppKey, $before.Ind)
                }
                elseif ($before.EndIdx -ne $f.EndIdx) {
                    $stays = 'leaves G later at sim ' + (Format-F3 $before.EndSim)
                    if ($before.Open) { $stays = 'stays G' }
                    Add-Violation $a2 ("{0} FYA->yellow at sim {1}: yellow trap, opposing {2} {3} (b)" -f $g.Key, (Format-F3 $sim[$f.EndIdx]), $oppKey, $stays)
                }
            }
        }
    }

    # ---- A3 change sequence
    $a3 = New-Assertion 'A3' 'Change sequence'
    foreach ($g in $script:Grp) {
        if ($g.Kind -eq 'P') { continue }
        $list = $iv[$g.Index]
        for ($p = 0; $p -lt ($list.Count - 1); $p++) {
            $x = $list[$p]
            if ($x.Open) { continue }
            $need = $null
            if ($x.Eff -eq 'G') { $need = @('Y') }
            elseif ($x.Eff -eq '<G') { $need = @('<Y') }
            elseif ($x.Eff -eq 'FYA') { $need = @('<Y', '<G') }
            else { continue }
            if (-not (($x.StartSim -le $To) -and ($x.EndSim -ge $From))) { continue }
            $next = $list[$p + 1]
            if ($need -contains $next.Eff) { continue }
            $text = "{0} {1} ends sim {2}, next is {3}, expected {4}" -f $g.Key, $x.Ind, (Format-F3 $x.EndSim), $next.Ind, ($need -join ' or ')
            $ei = $x.EndIdx
            $ovr = $false
            if ($ei -lt $n -and $mode[$ei] -eq $script:FaultMode) { $ovr = $true }
            elseif (($ei + 1) -lt $n -and $mode[$ei + 1] -eq $script:FaultMode) { $ovr = $true }
            if ($ovr) { Add-Info $a3 ($text + ' (monitor override, nMode 5)') }
            else { Add-Violation $a3 $text }
        }
    }

    # ---- A4 yellow duration
    $a4 = New-Assertion 'A4' 'Yellow duration'
    $minYellow = $null
    $minYellowWhere = ''
    foreach ($g in $script:Grp) {
        if ($g.Kind -eq 'P') { continue }
        foreach ($x in $iv[$g.Index]) {
            if (($x.Ind -ne 'Y' -and $x.Ind -ne '<Y') -or $x.Open) { continue }
            if (-not (($x.StartSim -le $To) -and ($x.EndSim -ge $From))) { continue }
            if ($null -eq $minYellow -or $x.DurSim -lt $minYellow) {
                $minYellow = $x.DurSim
                $minYellowWhere = "{0} {1} at sim {2}" -f $g.Key, $x.Ind, (Format-F3 $x.StartSim)
            }
            $speed = 1.0
            if ($x.DurReal -gt 0) { $speed = $x.DurSim / $x.DurReal }
            $limitSim = $script:MinYellowSim - $script:CycleReal * $speed
            if ($x.DurSim -lt ($limitSim - 1e-6)) {
                $text = "{0} {1} at sim {2} lasts {3} s sim (speed {4}), minimum {5}" -f $g.Key, $x.Ind, (Format-F3 $x.StartSim), (Format-F3 $x.DurSim), (Format-F3 $speed), (Format-F3 $limitSim)
                $ei = $x.EndIdx
                if (($ei -lt $n -and $mode[$ei] -eq $script:FaultMode) -or (($ei + 1) -lt $n -and $mode[$ei + 1] -eq $script:FaultMode)) { $text += ' (fault follows)' }
                Add-Violation $a4 $text
            }
        }
    }

    $badCount = 0; $ambCount = 0
    $all = New-Object System.Collections.Generic.List[object]
    foreach ($g in $script:Grp) {
        foreach ($x in $iv[$g.Index]) {
            [void]$all.Add($x)
            if ($x.Ind.StartsWith('BAD(')) { $badCount++ }
            if ($x.AmbEnd) { $ambCount++ }
        }
    }

    return [pscustomobject]@{
        N = $n; Sim0 = $sim[0]; Sim1 = $sim[$n - 1]; Real0 = $real[0]; Real1 = $real[$n - 1]
        Timeline = $timeline; Intervals = $all; Assertions = @($a1, $a2, $a3, $a4)
        MinYellow = $minYellow; MinYellowWhere = $minYellowWhere; BadCount = $badCount; AmbCount = $ambCount
        Phi = $script:Phi
    }
}

# ---------------------------------------------------------------- report
function Test-GroupSelected {
    param($Name, $Filter)
    if (-not $Filter -or $Filter.Count -eq 0) { return $true }
    foreach ($f in $Filter) { if ($Name -like ($f + '*')) { return $true } }
    return $false
}

function Format-Report {
    param($R, [double]$From, [double]$To, $Filter, [bool]$Quiet, [bool]$Strict = $false)
    $o = New-Object System.Collections.Generic.List[string]
    $speed = 'n/a'
    if (($R.Real1 - $R.Real0) -gt 0) { $speed = (Format-F3 (($R.Sim1 - $R.Sim0) / ($R.Real1 - $R.Real0))) }
    [void]$o.Add(("TRACE: {0} entries, sim {1}..{2} s, real {3}..{4} s, mean speed {5}" -f $R.N, (Format-F3 $R.Sim0), (Format-F3 $R.Sim1), (Format-F3 $R.Real0), (Format-F3 $R.Real1), $speed))
    [void]$o.Add('')
    [void]$o.Add('MODE/STAGE TIMELINE')
    [void]$o.Add(('{0,10} {1,10}  {2,-10} {3}' -f 'SimTime', 'RealTime', 'Mode', 'Stage'))
    foreach ($t in $R.Timeline) {
        [void]$o.Add(('{0,10} {1,10}  {2,-10} {3}' -f (Format-F3 $t.SimTime), (Format-F3 $t.RealTime), $t.Mode, $t.Stage))
    }
    [void]$o.Add('')
    if (-not $Quiet) {
        [void]$o.Add('INTERVALS (* = open, ends at last trace entry; ~ = boundary ambiguous, see NOTE)')
        [void]$o.Add(('{0,-7} {1,-9} {2,11} {3,11} {4,10} {5,10} {6,8} {7,8}' -f 'Group', 'Ind', 'StartSim', 'EndSim', 'DurSim', 'DurReal', 'BlinkOn', 'BlinkOff'))
        foreach ($x in $R.Intervals) {
            if (-not (Test-GroupSelected $x.Group $Filter)) { continue }
            if (-not (($x.StartSim -le $To) -and ($x.EndSim -ge $From))) { continue }
            $beg = Format-F3 $x.StartSim
            if ($x.AmbStart) { $beg += '~' }
            $end = Format-F3 $x.EndSim
            if ($x.Open) { $end += '*' }
            if ($x.AmbEnd) { $end += '~' }
            [void]$o.Add(('{0,-7} {1,-9} {2,11} {3,11} {4,10} {5,10} {6,8} {7,8}' -f $x.Group, $x.Ind, $beg, $end, (Format-F3 $x.DurSim), (Format-F3 $x.DurReal), (Format-F3 $x.BlinkOn), (Format-F3 $x.BlinkOff)))
        }
        [void]$o.Add('')
    }
    [void]$o.Add('ASSERTIONS')
    $pass = 0; $fail = 0
    foreach ($a in $R.Assertions) {
        $status = 'PASS'
        if ($a.Count -gt 0) { $status = 'FAIL' }
        if ($status -eq 'PASS') { $pass++ } else { $fail++ }
        $line = "{0} {1}: {2}" -f $a.Id, $a.Name, $status
        if ($a.Count -gt 0) { $line += " ($($a.Count) violation(s))" }
        if ($a.Id -eq 'A4') {
            if ($null -ne $R.MinYellow) { $line += " [min yellow {0} s sim, {1}]" -f (Format-F3 $R.MinYellow), $R.MinYellowWhere }
            else { $line += ' [no completed yellow in range]' }
        }
        [void]$o.Add($line)
        foreach ($v in $a.Violations) { [void]$o.Add('    - ' + $v) }
        if ($a.Count -gt $a.Violations.Count) { [void]$o.Add("    ... and $($a.Count - $a.Violations.Count) more") }
        foreach ($v in $a.Info) { [void]$o.Add('    INFO: ' + $v) }
        if ($a.InfoCount -gt $a.Info.Count) { [void]$o.Add("    INFO: ... and $($a.InfoCount - $a.Info.Count) more") }
    }
    if (-not $Strict) { [void]$o.Add('NOTE: A1 allows a yellow arrow together with its opposing yellow through (simultaneous clearance); -StrictYellowOverlap applies SPEC 7.2 literally') }
    if ($R.BadCount -gt 0) { [void]$o.Add("NOTE: $($R.BadCount) interval(s) with an invalid lamp combination (BAD(...)) in the trace; the checks treat them by the lamps they show") }
    if ($R.AmbCount -gt 0) { [void]$o.Add("NOTE: $($R.AmbCount) blink boundary(ies) marked ~ are ambiguous: the lit half of the blink runs into a steady lamp of the same colour and no controller change pins the end; the true time lies up to 0.5 s real on the steady side") }
    [void]$o.Add("ASSERTIONS: $pass passed, $fail failed")
    return , $o.ToArray()
}

function Write-TextFile {
    param([string]$Path, [string]$Text)
    $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    [System.IO.File]::WriteAllText($full, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function ConvertTo-RawJson {
    param($Entries)
    $arr = @()
    foreach ($e in $Entries) {
        $arr += [pscustomobject][ordered]@{ fSimTime = $e.SimT; fRealTime = $e.RealT; nLamps = $e.Lamps; nMode = $e.Mode; nStage = $e.Stage }
    }
    return (ConvertTo-Json -InputObject $arr -Depth 4)
}

# Dot-sourcing loads the functions only (used by the offline self-test).
if ($MyInvocation.InvocationName -eq '.') { return }

# ---------------------------------------------------------------- main
function Invoke-Main {
    $ErrorActionPreference = 'Stop'
    $lines = New-Object System.Collections.Generic.List[string]
    try {
        if ($SelfTestRing) {
            $f = Test-RingOrdering
            if ($f.Count -eq 0) { [void]$lines.Add('RING SELFTEST: PASS') }
            else { [void]$lines.Add('RING SELFTEST: FAIL'); foreach ($x in $f) { [void]$lines.Add('  ' + $x) } }
            return , $lines.ToArray()
        }
        $entries = $null
        if ($Live) { $entries = Read-LiveTrace }
        elseif ($InputFile) {
            $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InputFile)
            $json = [System.IO.File]::ReadAllText($full)
            $raw = ConvertFrom-Json -InputObject $json
            if ($raw -isnot [array]) { $raw = @($raw) }
            $list = New-Object System.Collections.Generic.List[object]
            foreach ($r in $raw) { [void]$list.Add((ConvertTo-TraceEntry $r)) }
            $entries = $list.ToArray()
        }
        else { throw 'give -InputFile <json> or -Live' }

        if ($SaveRaw) { Write-TextFile $SaveRaw (ConvertTo-RawJson $entries) }

        $filter = @()
        foreach ($gname in @($Groups)) { if ($gname) { foreach ($part in ($gname -split '[,\s;]+')) { if ($part) { $filter += $part } } } }

        $r = Invoke-TraceAnalysis $entries $From $To ([bool]$StrictYellowOverlap)
        foreach ($l in (Format-Report $r $From $To $filter ([bool]$Quiet) ([bool]$StrictYellowOverlap))) { [void]$lines.Add($l) }

        if ($AsJson) {
            $ivOut = @()
            foreach ($x in $r.Intervals) {
                if (-not (Test-GroupSelected $x.Group $filter)) { continue }
                if (-not (($x.StartSim -le $To) -and ($x.EndSim -ge $From))) { continue }
                $ivOut += $x
            }
            $asOut = @()
            $pass = 0; $fail = 0
            foreach ($a in $r.Assertions) {
                $st = 'PASS'
                if ($a.Count -gt 0) { $st = 'FAIL'; $fail++ } else { $pass++ }
                $asOut += [pscustomobject][ordered]@{
                    Id = $a.Id; Name = $a.Name; Status = $st; ViolationCount = $a.Count; Violations = $a.Violations.ToArray()
                    InfoCount = $a.InfoCount; Info = $a.Info.ToArray()
                }
            }
            $doc = [pscustomobject][ordered]@{
                Entries = $r.N; Passed = $pass; Failed = $fail; MinYellowSim = $r.MinYellow
                Assertions = $asOut; Intervals = $ivOut
            }
            Write-TextFile $AsJson (ConvertTo-Json -InputObject $doc -Depth 6)
        }
    }
    catch {
        [void]$lines.Add('ERROR: ' + $_.Exception.Message)
    }
    return , $lines.ToArray()
}

$mtOut = Invoke-Main
foreach ($mtLine in $mtOut) { Write-Output $mtLine }
exit 0
