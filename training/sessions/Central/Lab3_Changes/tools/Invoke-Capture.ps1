<#
.SYNOPSIS
    Records the three MiniSignalGen channels in the PLC, reads them back, and prints measurements.

.DESCRIPTION
    Triggers FB_Capture through GVL_Capture, waits for it to finish, saves the samples to a CSV file
    and prints frequency, peaks, mean, duty and the largest sample-to-sample step for each channel.
    Starting a capture writes to the PLC (GVL_Capture.nDivider and bStart). It changes no signal settings.

.PARAMETER Divider
    Record every Nth PLC cycle. On a 1 ms task, 2000 samples cover 2 s at 1, 20 s at 10, 160 s at 80.

.EXAMPLE
    ./tools/Invoke-Capture.ps1
.EXAMPLE
    ./tools/Invoke-Capture.ps1 -Divider 80 -CsvPath slow.csv
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 100000)][uint32]$Divider = 1,
    [string]$CsvPath = 'capture.csv',
    [string]$NetId = 'Local',
    [int]$Port = 851
)

$ErrorActionPreference = 'Stop'
Import-Module TcXaeMgmt

function Get-ChannelStats {
    param([string]$Name, [double[]]$Volts, [int[]]$Raw, [double]$Dt)
    $m = $Volts | Measure-Object -Average -Maximum -Minimum
    $r = $Raw | Measure-Object -Maximum -Minimum
    $mid = ($m.Maximum + $m.Minimum) / 2
    $cross = [Collections.Generic.List[double]]::new()
    $maxStep = 0.0
    for ($k = 1; $k -lt $Volts.Length; $k++) {
        $maxStep = [Math]::Max($maxStep, [Math]::Abs($Volts[$k] - $Volts[$k - 1]))
        if ($Volts[$k - 1] -lt $mid -and $Volts[$k] -ge $mid) {
            $cross.Add(($k - 1 + ($mid - $Volts[$k - 1]) / ($Volts[$k] - $Volts[$k - 1])) * $Dt)
        }
    }
    $freq = $null; $duty = $null
    if ($cross.Count -ge 2) {
        $freq = [Math]::Round(($cross.Count - 1) / ($cross[$cross.Count - 1] - $cross[0]), 3)
        $first = [int][Math]::Ceiling($cross[0] / $Dt)
        $last = [int][Math]::Floor($cross[$cross.Count - 1] / $Dt)
        $high = 0
        for ($k = $first; $k -lt $last; $k++) { if ($Volts[$k] -ge $mid) { $high++ } }
        if ($last -gt $first) { $duty = [Math]::Round(100.0 * $high / ($last - $first), 1) }
    }
    [pscustomobject]@{
        Channel = $Name
        'Freq Hz' = $freq
        'Max V' = [Math]::Round($m.Maximum, 4)
        'Min V' = [Math]::Round($m.Minimum, 4)
        'Mean V' = [Math]::Round($m.Average, 4)
        'High %' = $duty
        'Max step V' = [Math]::Round($maxStep, 4)
        'Raw max' = [int]$r.Maximum
        'Raw min' = [int]$r.Minimum
    }
}

$session = New-TcSession -NetId $NetId -Port $Port
try {
    Write-TcValue -Session $session -Path 'GVL_Capture.nDivider' -Value $Divider -Force -Quiet -Confirm:$false
    Write-TcValue -Session $session -Path 'GVL_Capture.bStart' -Value $true -Force -Quiet -Confirm:$false
    Start-Sleep -Milliseconds 100

    # 2000 samples at the task cycle, plus a margin. The cycle time is not known until the capture has started.
    $dt = [double](Read-TcValue -Session $session -Path 'GVL_Capture.fSamplePeriod')
    $deadline = (Get-Date).AddSeconds(2000 * $dt + 10)
    while (-not (Read-TcValue -Session $session -Path 'GVL_Capture.bDone')) {
        if ((Get-Date) -gt $deadline) { throw 'The capture did not finish. Is the PLC running?' }
        Start-Sleep -Milliseconds 100
    }

    $dt = [double](Read-TcValue -Session $session -Path 'GVL_Capture.fSamplePeriod')
    $ch = 1..3 | ForEach-Object { , [double[]](Read-TcValue -Session $session -Path "GVL_Capture.aCh$_") }
    $raw = 1..3 | ForEach-Object { , [int[]](Read-TcValue -Session $session -Path "GVL_Capture.aRaw$_") }
}
finally {
    Close-TcSession -Session $session
}

$culture = [Globalization.CultureInfo]::InvariantCulture
$lines = [Collections.Generic.List[string]]::new()
$lines.Add('t_s,ch1_v,ch2_v,ch3_v,ch1_raw,ch2_raw,ch3_raw')
for ($k = 0; $k -lt $ch[0].Length; $k++) {
    $lines.Add(([string]::Format($culture, '{0:0.######},{1:0.######},{2:0.######},{3:0.######},{4},{5},{6}',
        ($k * $dt), $ch[0][$k], $ch[1][$k], $ch[2][$k], $raw[0][$k], $raw[1][$k], $raw[2][$k])))
}
$fullCsv = [IO.Path]::GetFullPath((Join-Path (Get-Location).Path $CsvPath))
[IO.File]::WriteAllLines($fullCsv, $lines)

"{0} samples, {1} ms apart, {2} s total. Saved to {3}" -f $ch[0].Length, ($dt * 1000), ($ch[0].Length * $dt), $fullCsv
1..3 | ForEach-Object { Get-ChannelStats -Name "CH$_" -Volts $ch[$_ - 1] -Raw $raw[$_ - 1] -Dt $dt } | Format-Table -AutoSize
