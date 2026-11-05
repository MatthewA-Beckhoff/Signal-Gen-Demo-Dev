<#
.SYNOPSIS
  Generates the Signal Generator HMI pages (Overview, Channel, SelfTest) and patches Desktop.view and Help.content.

.DESCRIPTION
  The pages are written as TwinCAT HMI markup with absolute pixel layout for a 1920x1080 display.
  Inputs use explicit TwoWay bindings (SpinboxInput value, Combobox selected-index, Textbox text);
  readouts use FormatString with real symbol references.

  Close the HMI documents in TcXaeShell (or run with -CloseDocuments) before generating, otherwise
  the designer's in-memory copy can overwrite the files.

  Adding a waveform: append its display name to $Waveforms (same order as E_Waveform) and add one row
  per shape parameter to the Shape table (the card has room for three more rows). Map the new symbols
  with the hmi-designer MCP, regenerate, then run Test-HmiPages.ps1.
#>
[CmdletBinding()]
param(
    [string]$HmiDir = (Join-Path $PSScriptRoot '..\SignalGeneratorHMI'),
    [switch]$CloseDocuments
)

$ErrorActionPreference = 'Stop'
$HmiDir = (Resolve-Path $HmiDir).Path

# ---------------------------------------------------------------- layout and style
$PageW   = 1856          # fits a 98 % region on 1920 px with a vertical scrollbar
$Gap     = 8
$CardW   = 454
$ColX    = 0..3 | ForEach-Object { $Gap + $_ * ($CardW + $Gap) }   # 8, 470, 932, 1394
$RowH    = 32
$Pitch   = 40

$Col = @{
    Card      = '#FFFFFF'; CardBorder = '#D0D0D0'; Accent = '#E2001A'
    Title     = '#1E1E1E'; Label = '#5A5A5A'; Value = '#1E1E1E'; Divider = '#E3E3E3'
    Running   = '#2E8540'; Stopped = '#A7ADB3'; Limit = '#F0A202'; Fail = '#C62828'
}

$Waveforms = 'Sine','Square','Triangle','Sawtooth','Noise','DC','Step','Ramp','Sweep','Damped sine','Table','Trapezoid'

# ---------------------------------------------------------------- markup helpers
$script:Out = $null

function Esc([string]$s) { $s.Replace('&', '&amp;').Replace('"', '&quot;').Replace('<', '&lt;') }
function Sym([string]$name, [switch]$TwoWay) { if ($TwoWay) { "%s%$name|BindingMode=TwoWay%/s%" } else { "%s%$name%/s%" } }
function Fmt([string]$format, [string]$name) { "%f%TcHmi.Functions.Beckhoff.FormatString('$format', %s%$name%/s%)%/f%" }
function VisibleIf([string]$name) { "%f%TcHmi.Functions.Beckhoff.ConvertBooleanToVisibility(%s%$name%/s%)%/f%" }
function Color([string]$hex) { '{"color": "' + $hex + '"}' }
function Radius([int]$r) { '{"topLeft": ' + $r + ', "topLeftUnit": "px", "topRight": ' + $r + ', "topRightUnit": "px", "bottomRight": ' + $r + ', "bottomRightUnit": "px", "bottomLeft": ' + $r + ', "bottomLeftUnit": "px"}' }
function Border([int]$w) { '{"left": ' + $w + ', "leftUnit": "px", "top": ' + $w + ', "topUnit": "px", "right": ' + $w + ', "rightUnit": "px", "bottom": ' + $w + ', "bottomUnit": "px"}' }

function Add-Control {
    param([string]$Id, [string]$Type, [int]$X, [int]$Y, [int]$W, [int]$H,
          [System.Collections.Specialized.OrderedDictionary]$Attr = ([ordered]@{}),
          [System.Collections.Specialized.OrderedDictionary]$Json = ([ordered]@{}))
    $ns = if ($Type -in 'TcHmiGrid','TcHmiRegion') { 'System' } else { 'Beckhoff' }
    $a = [ordered]@{ 'left' = $X; 'left-unit' = 'px'; 'top' = $Y; 'top-unit' = 'px'
                     'width' = $W; 'width-unit' = 'px'; 'height' = $H; 'height-unit' = 'px' }
    foreach ($k in $Attr.Keys) { $a[$k] = $Attr[$k] }
    $sb = "<div id=""$Id"" data-tchmi-type=""TcHmi.Controls.$ns.$Type"""
    foreach ($k in $a.Keys) { $sb += " data-tchmi-$k=""$(Esc ([string]$a[$k]))""" }
    $sb += ">`n"
    foreach ($k in $Json.Keys) {
        $sb += "<script data-tchmi-target-attribute=""data-tchmi-$k"" type=""application/json"">`n$($Json[$k])`n</script>`n"
    }
    $sb += "</div>`n"
    [void]$script:Out.Append($sb)
}

function Add-Text {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [int]$H, [string]$Text, [int]$Size = 15,
          [string]$Color = $Col.Label, [switch]$Bold, [string]$Align = 'Left', [string]$Visibility, [switch]$Wrap)
    $a = [ordered]@{ 'text' = $Text; 'text-font-size' = $Size; 'text-horizontal-alignment' = $Align
                     'text-vertical-alignment' = 'Center' }
    if ($Bold) { $a['text-font-weight'] = 'Bold' }
    if ($Wrap) { $a['word-wrap'] = 'True'; $a['text-vertical-alignment'] = 'Top' }
    if ($Visibility) { $a['visibility'] = $Visibility }
    Add-Control $Id 'TcHmiTextblock' $X $Y $W $H $a ([ordered]@{ 'text-color' = (Color $Color) })
}

function Add-Box {
    # Plain coloured rectangle built from a Textblock, so it gets border, radius and visibility.
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [int]$H, [string]$Fill, [string]$BorderColor, [int]$R = 0)
    $j = [ordered]@{ 'background-color' = (Color $Fill) }
    if ($BorderColor) { $j['border-color'] = (Color $BorderColor); $j['border-width'] = (Border 1) }
    if ($R) { $j['border-radius'] = (Radius $R) }
    Add-Control $Id 'TcHmiTextblock' $X $Y $W $H ([ordered]@{ 'text' = '' }) $j
}

function Add-Pill {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [string]$Text, [string]$Fill, [string]$TextColor = '#FFFFFF', [string]$Visibility)
    $a = [ordered]@{ 'text' = $Text; 'text-font-size' = 13; 'text-font-weight' = 'Bold'
                     'text-horizontal-alignment' = 'Center'; 'text-vertical-alignment' = 'Center' }
    if ($Visibility) { $a['visibility'] = $Visibility }
    Add-Control $Id 'TcHmiTextblock' $X $Y $W 26 $a ([ordered]@{
        'text-color' = (Color $TextColor); 'background-color' = (Color $Fill); 'border-radius' = (Radius 13) })
}

function Add-Card {
    param([string]$Id, [int]$X, [int]$Y, [int]$H, [string]$Title)
    Add-Box "${Id}Card" $X $Y $CardW $H $Col.Card $Col.CardBorder 6
    Add-Box "${Id}Accent" ($X + 16) ($Y + 16) 4 28 $Col.Accent
    Add-Text "${Id}Title" ($X + 28) ($Y + 12) 300 36 $Title -Size 20 -Color $Col.Title -Bold
}

function Add-Spin {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [string]$Symbol, [int]$Digits = 3)
    Add-Control $Id 'TcHmiSpinboxInput' $X $Y $W $RowH ([ordered]@{
        'value' = (Sym $Symbol -TwoWay); 'decimal-digits' = $Digits
        'reset-to-last-valid-value' = 'True'; 'auto-focus-out' = 'True' })
}

function Add-Combo {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [string]$Symbol, [string[]]$Items)
    $src = '[' + (($Items | ForEach-Object { '{"text": "' + $_ + '"}' }) -join ', ') + ']'
    Add-Control $Id 'TcHmiCombobox' $X $Y $W $RowH ([ordered]@{
        'selected-index' = (Sym $Symbol -TwoWay); 'auto-focus-out' = 'True' }) ([ordered]@{ 'src-data' = $src })
}

function Add-Toggle {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [string]$Text, [string]$Symbol)
    Add-Control $Id 'TcHmiToggleSwitch' $X $Y $W 36 ([ordered]@{
        'text' = $Text; 'text-font-size' = 15; 'state-symbol' = (Sym $Symbol) })
}

function Add-WriteButton {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [int]$H, [string]$Text, [string]$Symbol, [string]$ValueType, [string]$Value)
    $trigger = '[{"event": "%ctx%owner::Id|EventRegistrationMode=Resolve%/ctx%.onPressed", "actions": [{"objectType": "WriteToSymbol", "active": true, "symbolExpression": "%s%' + $Symbol + '%/s%", "value": {"objectType": "StaticValue", "valueType": "' + $ValueType + '", "value": ' + $Value + '}, "asyncWait": true}]}]'
    Add-Control $Id 'TcHmiButton' $X $Y $W $H ([ordered]@{ 'text' = $Text; 'text-font-size' = 15 }) ([ordered]@{ 'trigger' = $trigger })
}

function Add-Gauge {
    param([string]$Id, [int]$X, [int]$Y, [int]$W, [int]$H, [string]$Symbol)
    Add-Control $Id 'TcHmiLinearGauge' $X $Y $W $H ([ordered]@{
        'value' = (Sym $Symbol); 'min-value' = -10; 'max-value' = 10; 'start-from-zero' = 'True'
        'show-value-text' = 'False'; 'show-labels' = 'True'; 'label-range' = 5; 'show-ticks' = 'True'
        'orientation' = 'Horizontal'; 'base-animation-time' = 200 }) ([ordered]@{
        'tick-definition' = '{"mainTickRange": 5, "subTickRange": 1}'
        'progress-foreground-color' = (Color $Col.Accent) })
}

# A label/input row inside a card.
function Add-Label([string]$Id, [int]$X, [int]$Y, [int]$W, [string]$Text) { Add-Text $Id $X $Y $W $RowH $Text }

function Write-Page {
    param([string]$File, [string]$Id, [int]$Height)
    $body = "<div`n  id=""$Id""`n  data-tchmi-type=""TcHmi.Controls.System.TcHmiContent""`n  data-tchmi-top=""0""`n  data-tchmi-left=""0""`n  data-tchmi-width=""$PageW""`n  data-tchmi-height=""$Height""`n>`n" + $script:Out.ToString() + "</div>`n"
    [IO.File]::WriteAllText((Join-Path $HmiDir $File), $body.Replace("`n", "`r`n"), [Text.UTF8Encoding]::new($false))
    Write-Host "Wrote $File ($Height px high)"
}

# ---------------------------------------------------------------- close open designer documents
if ($CloseDocuments) {
    Import-Module (Join-Path $PSScriptRoot 'TcAutomation.psm1') -Force
    $dte = Get-TcDte
    Save-TcSolution | Out-Null
    # Enumerating the COM collection while closing skips items; use indexes and restart after each close.
    do {
        $closed = $false
        for ($i = 1; $i -le $dte.Documents.Count; $i++) {
            $doc = $dte.Documents.Item($i)
            if ($doc.FullName -like "$HmiDir\*") {
                Write-Host "Closing $($doc.Name)"; $doc.Close(2)   # vsSaveChangesNo: just saved above
                $closed = $true; break
            }
        }
    } while ($closed)
}

# ---------------------------------------------------------------- Overview: 8 channel tiles
$script:Out = [Text.StringBuilder]::new()
$TileH = 388
for ($n = 1; $n -le 8; $n++) {
    $X = $ColX[($n - 1) % 4]; $Y = $Gap + [math]::Floor(($n - 1) / 4) * ($TileH + $Gap); $p = "Ov$n"; $c = "CH$n"
    Add-Box "${p}Card" $X $Y $CardW $TileH $Col.Card $Col.CardBorder 6
    Add-Box "${p}Accent" ($X + 16) ($Y + 16) 4 28 $Col.Accent
    Add-Text "${p}Title" ($X + 28) ($Y + 12) 70 36 "CH $n" -Size 20 -Color $Col.Title -Bold
    Add-Text "${p}Name" ($X + 100) ($Y + 12) 220 36 (Sym "${c}_Name") -Size 16
    Add-Pill "${p}Stopped" ($X + 330) ($Y + 17) 108 'STOPPED' $Col.Stopped
    Add-Pill "${p}Running" ($X + 330) ($Y + 17) 108 'RUNNING' $Col.Running -Visibility (VisibleIf "${c}_Running")
    Add-Toggle "${p}Enable" ($X + 16) ($Y + 60) 160 'Enable' "${c}_Enable"
    $rows = @(
        @{ L = 'Waveform';       K = 'Wave' }
        @{ L = 'Frequency (Hz)'; K = 'Freq'; S = "${c}_Freq" }
        @{ L = 'Amplitude';      K = 'Amp';  S = "${c}_Amp" }
        @{ L = 'Offset';         K = 'Off';  S = "${c}_Offset" })
    for ($r = 0; $r -lt $rows.Count; $r++) {
        $ry = $Y + 108 + $r * $Pitch
        Add-Label "${p}$($rows[$r].K)Lbl" ($X + 16) $ry 130 $rows[$r].L
        if ($rows[$r].K -eq 'Wave') { Add-Combo "${p}Wave" ($X + 150) $ry 288 "${c}_Waveform" $Waveforms }
        else { Add-Spin "${p}$($rows[$r].K)" ($X + 150) $ry 288 $rows[$r].S }
    }
    Add-Box "${p}Divider" ($X + 16) ($Y + 272) 422 1 $Col.Divider
    Add-Text "${p}OutLbl" ($X + 16) ($Y + 282) 120 36 'Output'
    Add-Text "${p}Out" ($X + 150) ($Y + 280) 190 40 (Fmt '{0|.3f}' "${c}_Value") -Size 26 -Color $Col.Value -Bold
    Add-Pill "${p}Limit" ($X + 350) ($Y + 287) 88 'LIMIT' $Col.Limit '#1E1E1E' -Visibility (VisibleIf "${c}_Limit")
    Add-Gauge "${p}Gauge" ($X + 16) ($Y + 326) 422 54 "${c}_Value"
}
Write-Page 'Overview.content' 'Overview' ($Gap + 2 * ($TileH + $Gap))

# ---------------------------------------------------------------- Channel: one channel in full
$script:Out = [Text.StringBuilder]::new()
$FullH = 728; $TopH = 420
$LblW = 200; $InX = 222; $InW = 216          # label/input columns inside a card

# Column 1, top: channel selection and basic settings
$X = $ColX[0]; $Y = $Gap
Add-Card 'Ch' $X $Y $TopH 'Channel'
Add-Text 'ChSelLbl' ($X + 16) ($Y + 52) 300 28 'Select channel'
for ($i = 1; $i -le 8; $i++) {
    Add-WriteButton "ChSel$i" ($X + 16 + ($i - 1) * 53) ($Y + 82) 48 40 "$i" 'Sel_Channel' 'tchmi:general#/definitions/Number' "$i"
}
Add-Toggle 'ChEnable' ($X + 16) ($Y + 132) 200 'Enable' 'Edit_Enable'
$rows = @(
    @{ Id = 'ChName';  L = 'Name' }
    @{ Id = 'ChWave';  L = 'Waveform' }
    @{ Id = 'ChFreq';  L = 'Frequency (Hz)';   S = 'Edit_Frequency' }
    @{ Id = 'ChAmp';   L = 'Amplitude (peak)'; S = 'Edit_Amplitude' }
    @{ Id = 'ChOff';   L = 'Offset';           S = 'Edit_Offset' }
    @{ Id = 'ChPhase'; L = 'Phase (deg)';      S = 'Edit_Phase'; D = 1 })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 176 + $r * $Pitch; $row = $rows[$r]
    Add-Label "$($row.Id)Lbl" ($X + 16) $ry $LblW $row.L
    switch ($row.Id) {
        'ChName' { Add-Control 'ChName' 'TcHmiTextbox' ($X + $InX) $ry $InW $RowH ([ordered]@{
                       'text' = (Sym 'Edit_Name' -TwoWay); 'reset-to-last-valid-value' = 'True'; 'auto-focus-out' = 'True' }) }
        'ChWave' { Add-Combo 'ChWave' ($X + $InX) $ry $InW 'Edit_Waveform' $Waveforms }
        default  { Add-Spin $row.Id ($X + $InX) $ry $InW $row.S $(if ($row.D) { $row.D } else { 3 }) }
    }
}

# Column 1, bottom: run mode and limits
$Y = $Gap + $TopH + $Gap; $H = $FullH - $TopH - $Gap
Add-Card 'Rn' $X $Y $H 'Run and limits'
$rows = @(
    @{ Id = 'RnMode';   L = 'Run mode' }
    @{ Id = 'RnBurst';  L = 'Burst cycles';           S = 'Edit_BurstCycles'; D = 0 }
    @{ Id = 'RnRamp';   L = 'Soft start/stop (s)';    S = 'Edit_RampTime' }
    @{ Id = 'RnLimMin'; L = 'Limit min';              S = 'Edit_LimitMin' }
    @{ Id = 'RnLimMax'; L = 'Limit max';              S = 'Edit_LimitMax' }
    @{ Id = 'RnFs';     L = 'Full scale (= raw 32767)'; S = 'Edit_FullScale' })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 56 + $r * $Pitch; $row = $rows[$r]
    Add-Label "$($row.Id)Lbl" ($X + 16) $ry $LblW $row.L
    if ($row.Id -eq 'RnMode') { Add-Combo 'RnMode' ($X + $InX) $ry $InW 'Edit_RunMode' 'Continuous','Burst' }
    else { Add-Spin $row.Id ($X + $InX) $ry $InW $row.S $(if ($null -ne $row.D) { $row.D } else { 3 }) }
}

# Column 2: waveform shape parameters
$X = $ColX[1]; $Y = $Gap
Add-Card 'Sh' $X $Y $FullH 'Shape'
$rows = @(
    @{ Id = 'ShDuty';    L = 'Square · duty cycle (%)';  S = 'Shape_DutyCycle'; D = 1 }
    @{ Id = 'ShSym';     L = 'Triangle · symmetry (%)';  S = 'Shape_Symmetry'; D = 1 }
    @{ Id = 'ShSaw';     L = 'Sawtooth · direction';     C = 'Shape_SawDirection'; I = 'Rising','Falling' }
    @{ Id = 'ShNoise';   L = 'Noise · type';             C = 'Shape_NoiseType'; I = 'Uniform','Gaussian' }
    @{ Id = 'ShSeed';    L = 'Noise · seed';             S = 'Shape_Seed'; D = 0 }
    @{ Id = 'ShSwStart'; L = 'Sweep · start (Hz)';       S = 'Shape_SweepStartHz' }
    @{ Id = 'ShSwStop';  L = 'Sweep · stop (Hz)';        S = 'Shape_SweepStopHz' }
    @{ Id = 'ShSwTime';  L = 'Sweep · time (s)';         S = 'Shape_SweepTime' }
    @{ Id = 'ShSwType';  L = 'Sweep · type';             C = 'Shape_SweepType'; I = 'Linear','Logarithmic' }
    @{ Id = 'ShSwRepeat'; L = 'Sweep · repeat';          T = 'Shape_SweepRepeat' }
    @{ Id = 'ShDecay';   L = 'Damped sine · decay (s)';  S = 'Shape_DecayTime' }
    @{ Id = 'ShStep';    L = 'Step · delay (s)';         S = 'Shape_StepDelay' }
    @{ Id = 'ShRamp';    L = 'Ramp · duration (s)';      S = 'Shape_RampDuration' }
    @{ Id = 'ShTrapRise'; L = 'Trapezoid · rise (%)';     S = 'Shape_TrapRise'; D = 1 }
    @{ Id = 'ShTrapHigh'; L = 'Trapezoid · high (%)';     S = 'Shape_TrapHigh'; D = 1 }
    @{ Id = 'ShTrapFall'; L = 'Trapezoid · fall (%)';     S = 'Shape_TrapFall'; D = 1 })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 56 + $r * $Pitch; $row = $rows[$r]
    Add-Label "$($row.Id)Lbl" ($X + 16) $ry $LblW $row.L
    if ($row.C) { Add-Combo $row.Id ($X + $InX) $ry $InW $row.C $row.I }
    elseif ($row.T) { Add-Toggle $row.Id ($X + $InX) ($ry - 2) 140 'Repeat' $row.T }
    else { Add-Spin $row.Id ($X + $InX) $ry $InW $row.S $(if ($null -ne $row.D) { $row.D } else { 3 }) }
}

# Column 3: fault injection, each fault switch followed by its parameters
$X = $ColX[2]
Add-Card 'Md' $X $Y $FullH 'Fault injection'
$rows = @(
    @{ Id = 'MdNoise';     T = 'Mod_Noise';    L = 'Added noise' }
    @{ Id = 'MdNoiseType'; L = 'Noise type';            C = 'Mod_NoiseType'; I = 'Uniform','Gaussian' }
    @{ Id = 'MdNoiseAmp';  L = 'Noise amplitude (EU)';  S = 'Mod_NoiseAmplitude' }
    @{ Id = 'MdSpikes';    T = 'Mod_Spikes';   L = 'Spikes' }
    @{ Id = 'MdSpikeRate'; L = 'Spike rate (1/s)';      S = 'Mod_SpikeRate' }
    @{ Id = 'MdSpikeMag';  L = 'Spike magnitude (EU)';  S = 'Mod_SpikeMagnitude' }
    @{ Id = 'MdSpikeWidth'; L = 'Spike width (samples)'; S = 'Mod_SpikeWidth'; D = 0 }
    @{ Id = 'MdDrift';     T = 'Mod_Drift';    L = 'Drift' }
    @{ Id = 'MdDriftRate'; L = 'Drift rate (EU/s)';     S = 'Mod_DriftRate' }
    @{ Id = 'MdDriftLim';  L = 'Drift limit (EU)';      S = 'Mod_DriftLimit' }
    @{ Id = 'MdDropout';   T = 'Mod_Dropout';  L = 'Dropouts' }
    @{ Id = 'MdDropRate';  L = 'Dropout rate (1/s)';    S = 'Mod_DropoutRate' }
    @{ Id = 'MdDropDur';   L = 'Dropout duration (s)';  S = 'Mod_DropoutDuration' }
    @{ Id = 'MdDropMode';  L = 'Dropout mode';          C = 'Mod_DropoutMode'; I = 'Hold last value','Zero' }
    @{ Id = 'MdQuant';     T = 'Mod_Quantize'; L = 'Quantization' }
    @{ Id = 'MdQuantStep'; L = 'Quantization step (EU)'; S = 'Mod_QuantizeStep' })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 56 + $r * $Pitch; $row = $rows[$r]
    if ($row.T) { Add-Toggle $row.Id ($X + 16) ($ry - 2) 260 $row.L $row.T; continue }
    Add-Label "$($row.Id)Lbl" ($X + 32) $ry ($LblW - 16) $row.L
    if ($row.C) { Add-Combo $row.Id ($X + $InX) $ry $InW $row.C $row.I }
    else { Add-Spin $row.Id ($X + $InX) $ry $InW $row.S $(if ($null -ne $row.D) { $row.D } else { 3 }) }
}

# Column 4: live status of the selected channel
$X = $ColX[3]
Add-Card 'St' $X $Y $FullH 'Live status'
Add-Text 'StChannel' ($X + 16) ($Y + 56) 140 32 (Fmt 'Channel {0}' 'Sel_Channel') -Size 18 -Color $Col.Title -Bold
Add-Text 'StName' ($X + 160) ($Y + 56) 278 32 (Sym 'Edit_Name') -Size 18
Add-Pill 'StStopped' ($X + 16) ($Y + 98) 108 'STOPPED' $Col.Stopped
Add-Pill 'StRunning' ($X + 16) ($Y + 98) 108 'RUNNING' $Col.Running -Visibility (VisibleIf 'Sel_Running')
Add-Pill 'StLimit' ($X + 132) ($Y + 98) 88 'LIMIT' $Col.Limit '#1E1E1E' -Visibility (VisibleIf 'Sel_LimitActive')
Add-Text 'StValueLbl' ($X + 16) ($Y + 140) 200 28 'Output (EU)'
Add-Text 'StValue' ($X + 16) ($Y + 168) 422 56 (Fmt '{0|.3f}' 'Sel_Value') -Size 40 -Color $Col.Value -Bold
Add-Gauge 'StGauge' ($X + 16) ($Y + 232) 422 60 'Sel_Value'
Add-Box 'StDivider' ($X + 16) ($Y + 308) 422 1 $Col.Divider
$rows = @(
    @{ Id = 'StRaw';    L = 'Raw value';           V = (Fmt '{0}' 'Sel_Raw') }
    @{ Id = 'StState';  L = 'State';               V = (Fmt '{0}' 'Sel_State') }
    @{ Id = 'StFreq';   L = 'Actual frequency (Hz)'; V = (Fmt '{0|.3f}' 'Sel_InstantFrequency') }
    @{ Id = 'StCycles'; L = 'Completed periods';   V = (Fmt '{0}' 'Sel_CycleCount') })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 320 + $r * $Pitch; $row = $rows[$r]
    Add-Label "$($row.Id)Lbl" ($X + 16) $ry $LblW $row.L
    Add-Text $row.Id ($X + $InX) $ry $InW $RowH $row.V -Size 18 -Color $Col.Value -Bold
}
Add-Text 'StStateHelp' ($X + 16) ($Y + 486) 422 48 'State: 0 stopped · 1 starting · 2 running · 3 stopping · 4 burst complete' -Size 13 -Wrap
Add-Text 'StHint' ($X + 16) ($Y + 540) 422 72 'Every field on this page edits the selected channel directly. Changes apply immediately, also while running.' -Size 13 -Wrap
Write-Page 'Channel.content' 'Channel' ($Gap + $FullH + $Gap)

# ---------------------------------------------------------------- Self-test
$script:Out = [Text.StringBuilder]::new()
$X = $ColX[0]; $Y = $Gap
Add-Card 'Tst' $X $Y $FullH 'Self-test'
Add-Text 'TstIntro' ($X + 16) ($Y + 56) 422 72 'Checks every waveform and helper against known values. Run it after a change to prove the signal math on this target.' -Size 14 -Wrap
Add-WriteButton 'TstRun' ($X + 16) ($Y + 136) 200 44 'Run self-test' 'Cmd_SelfTest' 'tchmi:general#/definitions/Boolean' 'true'
$rows = @(
    @{ Id = 'TstTests';  L = 'Checks run'; S = 'ST_Tests' }
    @{ Id = 'TstPassed'; L = 'Passed';     S = 'ST_Passed' }
    @{ Id = 'TstFailed'; L = 'Failed';     S = 'ST_Failed' })
for ($r = 0; $r -lt $rows.Count; $r++) {
    $ry = $Y + 200 + $r * $Pitch; $row = $rows[$r]
    Add-Label "$($row.Id)Lbl" ($X + 16) $ry $LblW $row.L
    Add-Text $row.Id ($X + $InX) $ry $InW $RowH (Fmt '{0}' $row.S) -Size 18 -Color $Col.Value -Bold
}
Add-Pill 'TstNotPassed' ($X + 16) ($Y + 330) 200 'NOT ALL PASSED' $Col.Stopped
Add-Pill 'TstAllPassed' ($X + 16) ($Y + 330) 200 'ALL PASSED' $Col.Running -Visibility (VisibleIf 'ST_AllPassed')

$X = $ColX[1]; $W = $PageW - $X - $Gap
Add-Box 'ResCard' $X $Y $W $FullH $Col.Card $Col.CardBorder 6
Add-Box 'ResAccent' ($X + 16) ($Y + 16) 4 28 $Col.Accent
Add-Text 'ResTitle' ($X + 28) ($Y + 12) 300 36 'Results' -Size 20 -Color $Col.Title -Bold
$columns = '[' + (@(
    '{"name": "sName", "label": "Check", "control": "TextBlock", "width": 4, "widthUnit": "factor", "resize": true, "sortable": false, "editable": false, "horizontalAlignment": "Left", "verticalAlignment": "Center", "headerHorizontalAlignment": "Left", "headerVerticalAlignment": "Center"}'
    '{"name": "bPassed", "label": "Passed", "control": "CheckBox", "width": 1, "widthUnit": "factor", "resize": false, "sortable": false, "editable": false, "horizontalAlignment": "Center", "verticalAlignment": "Center", "headerHorizontalAlignment": "Center", "headerVerticalAlignment": "Center"}'
    '{"name": "fExpected", "label": "Expected", "control": "TextBlock", "width": 2, "widthUnit": "factor", "resize": true, "sortable": false, "editable": false, "horizontalAlignment": "Right", "verticalAlignment": "Center", "headerHorizontalAlignment": "Right", "headerVerticalAlignment": "Center"}'
    '{"name": "fActual", "label": "Actual", "control": "TextBlock", "width": 2, "widthUnit": "factor", "resize": true, "sortable": false, "editable": false, "horizontalAlignment": "Right", "verticalAlignment": "Center", "headerHorizontalAlignment": "Right", "headerVerticalAlignment": "Center"}'
) -join ', ') + ']'
Add-Control 'TstResults' 'TcHmiDatagrid' ($X + 16) ($Y + 56) ($W - 32) ($FullH - 72) ([ordered]@{}) ([ordered]@{
    'src-column' = $columns
    'data-symbol' = (Sym 'ST_Results')
    'cell-content-padding' = '{"left": 6, "leftUnit": "px", "right": 6, "rightUnit": "px", "top": 0, "topUnit": "px", "bottom": 0, "bottomUnit": "px"}' })
Write-Page 'SelfTest.content' 'SelfTest' ($Gap + $FullH + $Gap)

# ---------------------------------------------------------------- Desktop.view: preset binding and scrolling region
$path = Join-Path $HmiDir 'Desktop.view'
$view = [IO.File]::ReadAllText($path)
$view = $view.Replace('data-tchmi-combobox-text="%s%Cmd_Preset%/s%"', 'data-tchmi-selected-index="%s%Cmd_Preset|BindingMode=TwoWay%/s%"')
$view = [regex]::Replace($view, '(<div id="MainRegion"[^>]*?)data-tchmi-height="\d+"', '${1}data-tchmi-height="800"')
if ($view -notmatch 'id="MainRegion"[^>]*data-tchmi-scrolling') {
    $view = $view.Replace('<div id="MainRegion" ', '<div id="MainRegion" data-tchmi-scrolling="Auto" ')
}
[IO.File]::WriteAllText($path, $view, [Text.UTF8Encoding]::new($false))
Write-Host 'Patched Desktop.view'

# ---------------------------------------------------------------- Help.content: page width
$path = Join-Path $HmiDir 'Help.content'
$help = [IO.File]::ReadAllText($path)
$help = [regex]::Replace($help, '(id="Help"\s+data-tchmi-type="TcHmi.Controls.System.TcHmiContent"\s+data-tchmi-top="0"\s+data-tchmi-left="0"\s+data-tchmi-width=")\d+', "`${1}$PageW")
$help = [regex]::Replace($help, '(id="Help"[^>]*?data-tchmi-height=")\d+', '${1}784')
[IO.File]::WriteAllText($path, $help, [Text.UTF8Encoding]::new($false))
Write-Host 'Patched Help.content width'
