<#
.SYNOPSIS
  Audits the HMI pages: bound symbols exist in the server config, inputs bind TwoWay,
  no known-bad binding patterns, and every control fits inside its page.
#>
[CmdletBinding()]
param([string]$HmiDir = (Join-Path $PSScriptRoot '..\SignalGeneratorHMI'))

$HmiDir = (Resolve-Path $HmiDir).Path
$config = Get-Content -Raw (Join-Path $HmiDir 'Server\TcHmiSrv\TcHmiSrv.Config.default.json') | ConvertFrom-Json
$mapped = @{}
foreach ($p in $config.PSObject.Properties) {
    if ($p.Value.PSObject.Properties.Name -contains 'symbols') { foreach ($s in $p.Value.symbols.PSObject.Properties.Name) { $mapped[$s] = $true } }
}
if (-not $mapped.Count) {   # fall back to a text scan if the config layout differs
    [regex]::Matches((Get-Content -Raw (Join-Path $HmiDir 'Server\TcHmiSrv\TcHmiSrv.Config.default.json')), '"(\w+)":\s*\{\s*"ACCESS"') | ForEach-Object { $mapped[$_.Groups[1].Value] = $true }
}

$problems = [Collections.Generic.List[string]]::new()
$inputTypes = 'TcHmiSpinboxInput', 'TcHmiTextbox', 'TcHmiCombobox'

foreach ($file in 'Overview.content', 'Channel.content', 'SelfTest.content', 'Help.content', 'Desktop.view') {
    $text = Get-Content -Raw (Join-Path $HmiDir $file)
    $root = [regex]::Match($text, 'data-tchmi-width="(\d+)"\s+data-tchmi-height="(\d+)"')
    $pageW = [int]$root.Groups[1].Value; $pageH = [int]$root.Groups[2].Value
    $controls = [regex]::Matches($text, '<div id="(\w+)" data-tchmi-type="TcHmi\.Controls\.\w+\.(\w+)"([^>]*)>')
    $ids = @{}
    foreach ($c in $controls) {
        $id = $c.Groups[1].Value; $type = $c.Groups[2].Value; $attr = $c.Groups[3].Value
        if ($ids[$id]) { $problems.Add("$file ${id}: duplicate id") }; $ids[$id] = $true
        foreach ($m in [regex]::Matches($attr, '%s%(\w+)')) {
            if (-not $mapped[$m.Groups[1].Value]) { $problems.Add("$file ${id}: symbol $($m.Groups[1].Value) is not mapped") }
        }
        if ($attr -match "FormatString\('[^']*',\s*'") { $problems.Add("$file ${id}: FormatString gets a string literal instead of a symbol") }
        if ($attr -match 'combobox-text="%s%') { $problems.Add("$file ${id}: combobox bound to display text") }
        if ($type -in $inputTypes) {
            $bound = [regex]::Match($attr, 'data-tchmi-(value|text|selected-index)="(%s%[^"]*)"')
            if ($bound.Success -and $bound.Groups[2].Value -notmatch 'BindingMode=TwoWay') { $problems.Add("$file ${id}: input is bound OneWay") }
            if (-not $bound.Success -and $file -ne 'Desktop.view') { $problems.Add("$file ${id}: input has no binding") }
        }
        if ($file -ne 'Desktop.view' -and $attr -match 'data-tchmi-left-unit="px"' -and $attr -notmatch 'grid-column-index') {
            $l = [int]([regex]::Match($attr, 'data-tchmi-left="(\d+)"').Groups[1].Value)
            $t = [int]([regex]::Match($attr, 'data-tchmi-top="(\d+)"').Groups[1].Value)
            $w = [int]([regex]::Match($attr, 'data-tchmi-width="(\d+)"').Groups[1].Value)
            $h = [int]([regex]::Match($attr, 'data-tchmi-height="(\d+)"').Groups[1].Value)
            if ($l + $w -gt $pageW -or $t + $h -gt $pageH) { $problems.Add("$file ${id}: outside the ${pageW}x${pageH} page") }
        }
    }
    # Datagrid columns must be an array
    foreach ($m in [regex]::Matches($text, 'data-tchmi-target-attribute="data-tchmi-src-column" type="application/json">\s*(.)')) {
        if ($m.Groups[1].Value -ne '[') { $problems.Add("$file datagrid src-column is not an array") }
    }
    Write-Host ("{0,-18} {1,4} controls  {2}x{3}" -f $file, $controls.Count, $pageW, $pageH)
}

if ($problems.Count) { $problems | ForEach-Object { Write-Warning $_ }; Write-Host "$($problems.Count) problem(s)"; exit 1 }
Write-Host 'HMI audit passed'
