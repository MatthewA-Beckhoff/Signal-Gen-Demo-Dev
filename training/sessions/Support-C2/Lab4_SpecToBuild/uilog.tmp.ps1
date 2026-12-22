# Read-only: logs every change of GVL_Hmi status/config/manual requests for all tanks, straight from the PLC over ADS.
param([int]$Minutes = 30)
Import-Module TcXaeMgmt
$s = New-TcSession -NetId '127.0.0.1.1.1' -Port 851
$prev = @{}
$fields = 'eState','bInletOpen','bOutletOpen','fSetpoint','fDrainTarget','bAlarmActive','sLastRejectReason'
$end = (Get-Date).AddMinutes($Minutes)
"logger started $(Get-Date -Format HH:mm:ss.fff)"
while ((Get-Date) -lt $end) {
    foreach ($i in 1..4) {
        try {
            $st = Read-TcValue -Session $s -Path "GVL_Hmi.astStatus[$i]"
            $cf = Read-TcValue -Session $s -Path "GVL_Hmi.astCfg[$i]"
            $cm = Read-TcValue -Session $s -Path "GVL_Hmi.astCmd[$i]"
        } catch { "$(Get-Date -Format HH:mm:ss.fff) read failed: $($_.Exception.Message)"; Start-Sleep -Milliseconds 500; continue }
        $cur = [ordered]@{}
        foreach ($f in $fields) { $cur["st.$f"] = "$($st.$f)" }
        $cur['st.alarms'] = (@(1..4 | ? { $st.abAlarm[$_] } | % { @('','HH','LL','FillTO','DrainTO')[$_] }) -join '+')
        foreach ($p in $cf.PSObject.Properties) { if ($p.Name -ne 'PSBaseObject') { $cur["cfg.$($p.Name)"] = "$($p.Value)" } }
        $cur['cmd.bManualInlet'] = "$($cm.bManualInlet)"; $cur['cmd.bManualOutlet'] = "$($cm.bManualOutlet)"
        $changes = @()
        foreach ($k in $cur.Keys) { if ($prev.ContainsKey("$i.$k") -and $prev["$i.$k"] -ne $cur[$k]) { $changes += "$k $($prev["$i.$k"]) -> $($cur[$k])" }; $prev["$i.$k"] = $cur[$k] }
        if ($changes) { "{0} tank {1} (level {2:N2}): {3}" -f (Get-Date -Format HH:mm:ss.fff), $i, [double]$st.fLevel, ($changes -join '; ') }
    }
    Start-Sleep -Milliseconds 100
}
