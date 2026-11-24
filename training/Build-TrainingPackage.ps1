<#
.SYNOPSIS
    Builds the trainee package and the separate instructor package in training\dist.

.DESCRIPTION
    Expands the shared setup section into each lab, renders PDFs with Edge, copies the clean starter
    projects, gives each starter a fresh one-commit git history, checks the trainee package for leaked
    answers, and zips both packages. Save all projects in TcXaeShell first. Requires PowerShell 7.

.EXAMPLE
    ./training/Build-TrainingPackage.ps1
#>
#Requires -Version 7
[CmdletBinding()]
param([string]$OutDir = (Join-Path $PSScriptRoot 'dist'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$labsDir = Join-Path $PSScriptRoot 'labs'
$sharedDir = Join-Path $PSScriptRoot 'shared'
$projectsDir = Join-Path $PSScriptRoot 'projects'
$trainee = Join-Path $OutDir 'AI-Training-Labs'
$instructor = Join-Path $OutDir 'AI-Training-Instructor'

$labs = @(
    @{ Doc = 'Lab1-Fix-Compile-Errors'; Folder = 'Lab1_CompileErrors'; Solution = 'MiniSignalGen.sln'; MiniGen = $true }
    @{ Doc = 'Lab2-Debug-the-Signal'; Folder = 'Lab2_Debugging'; Solution = 'MiniSignalGen.sln'; MiniGen = $true }
    @{ Doc = 'Lab3-Change-Working-Code'; Folder = 'Lab3_Changes'; Solution = 'MiniSignalGen.sln'; MiniGen = $true }
    @{ Doc = 'Lab4-Spec-to-Build'; Folder = 'Lab4_SpecToBuild'; Solution = 'Lab4_SpecToBuild.sln'; MiniGen = $false }
)

$css = @'
@page { size: Letter; margin: 18mm 17mm; }
body { font-family: "Segoe UI", Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #1c2024; }
h1 { font-size: 22pt; margin: 0 0 8pt; color: #12324a; }
h2 { font-size: 14.5pt; margin: 18pt 0 6pt; padding-bottom: 3pt; border-bottom: 1px solid #c9d3da; color: #12324a; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 12pt 0 4pt; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
code { font-family: Consolas, monospace; font-size: 9.2pt; background: #eef2f5; padding: 0 3px; border-radius: 3px; }
pre { background: #f3f6f8; border: 1px solid #d8e0e6; border-radius: 4px; padding: 7pt 9pt; white-space: pre-wrap; overflow-wrap: anywhere; break-inside: avoid; }
pre code { background: none; padding: 0; font-size: 8.6pt; }
blockquote { margin: 7pt 0; padding: 6pt 10pt; background: #eaf3f9; border-left: 3px solid #2f7fb5; break-inside: avoid; }
blockquote p { margin: 0; }
table { border-collapse: collapse; width: 100%; margin: 8pt 0; font-size: 9.3pt; }
th, td { border: 1px solid #cfd8de; padding: 4pt 6pt; text-align: left; vertical-align: top; }
th { background: #e8eef2; }
tr { break-inside: avoid; }
details { margin-top: 10pt; padding: 2pt 10pt 4pt; border: 1px solid #cfd8de; border-radius: 4px; }
summary { margin: 5pt 0; }
hr { border: 0; border-top: 1px solid #c9d3da; margin: 16pt 0; }
'@

function ConvertTo-LabPdf {
    param([string]$MarkdownPath, [string]$PdfPath)
    $title = (Get-Content $MarkdownPath -TotalCount 1) -replace '^#\s*', ''
    $body = (ConvertFrom-Markdown -Path $MarkdownPath).Html
    $html = "<!doctype html><html lang=`"en`"><head><meta charset=`"utf-8`"><title>$([Net.WebUtility]::HtmlEncode($title))</title><style>$css</style></head><body>$body</body></html>"
    $tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("lab-pdf-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $tempRoot | Out-Null
    try {
        $htmlPath = Join-Path $tempRoot 'page.html'
        [IO.File]::WriteAllText($htmlPath, $html, [Text.UTF8Encoding]::new($false))
        $url = ([Uri]$htmlPath).AbsoluteUri
        $edgeArgs = @('--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', "--user-data-dir=$tempRoot\profile",
            '--no-pdf-header-footer', "--print-to-pdf=$PdfPath", $url)
        $p = Start-Process -FilePath $edge -ArgumentList ($edgeArgs | ForEach-Object { "`"$_`"" }) -PassThru -WindowStyle Hidden
        $p.WaitForExit(60000) | Out-Null
        $end = (Get-Date).AddSeconds(20)
        while (-not (Test-Path $PdfPath) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 200 }
        if (-not (Test-Path $PdfPath)) { throw "PDF was not created: $PdfPath" }
    }
    finally {
        Start-Sleep -Milliseconds 500
        Remove-Item $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-Git {
    param([string]$Repo, [string[]]$GitArgs)
    & git -C $Repo -c user.name='TwinCAT Training' -c user.email='training@example.invalid' -c core.autocrlf=false @GitArgs
    if ($LASTEXITCODE -ne 0) { throw "git $GitArgs failed in $Repo" }
}

$resolvedOut = [IO.Path]::GetFullPath($OutDir)
if (-not $resolvedOut.StartsWith([IO.Path]::GetFullPath($PSScriptRoot), [StringComparison]::OrdinalIgnoreCase) -or $resolvedOut -eq [IO.Path]::GetFullPath($PSScriptRoot)) {
    throw 'OutDir must be a subfolder of the training folder.'
}
if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }
New-Item -ItemType Directory -Force $trainee, $instructor | Out-Null

$setup = Get-Content (Join-Path $labsDir '_setup.md') -Raw
Copy-Item (Join-Path $labsDir 'Start-Here.md') $trainee
ConvertTo-LabPdf (Join-Path $trainee 'Start-Here.md') (Join-Path $trainee 'Start-Here.pdf')

foreach ($lab in $labs) {
    Write-Host "Packaging $($lab.Folder)"
    $section = $setup.Replace('{{LAB_FOLDER}}', $lab.Folder).Replace('{{SOLUTION}}', $lab.Solution)
    $text = (Get-Content (Join-Path $labsDir "$($lab.Doc).md") -Raw).Replace('<!-- include:setup -->', $section.TrimEnd())
    $docPath = Join-Path $trainee "$($lab.Doc).md"
    [IO.File]::WriteAllText($docPath, $text, [Text.UTF8Encoding]::new($false))
    ConvertTo-LabPdf $docPath (Join-Path $trainee "$($lab.Doc).pdf")

    $target = Join-Path $trainee $lab.Folder
    robocopy (Join-Path $projectsDir $lab.Folder) $target /E /XD _Boot _CompileInfo _Libraries _ModuleInstall _Deployment .vs .git /XF *.~u *.bak *.tmc *.user *.suo *.csv /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copy failed for $($lab.Folder)" }
    $global:LASTEXITCODE = 0

    Copy-Item (Join-Path $sharedDir 'starter.gitignore') (Join-Path $target '.gitignore')
    if ($lab.MiniGen) {
        Copy-Item (Join-Path $sharedDir 'CLAUDE.starter.md') (Join-Path $target 'CLAUDE.md')
        New-Item -ItemType Directory (Join-Path $target 'tools') | Out-Null
        Copy-Item (Join-Path $sharedDir 'tools\Invoke-Capture.ps1') (Join-Path $target 'tools')
    }
    if ($lab.Folder -eq 'Lab2_Debugging') { Copy-Item (Join-Path $labsDir 'BUG_REPORTS.md') $target }

    & git init -q -b main $target
    if ($LASTEXITCODE -ne 0) { throw "git init failed for $($lab.Folder)" }
    Invoke-Git $target @('add', '-A')
    Invoke-Git $target @('commit', '-q', '-m', 'Starting point')
}

# Backup copy of TcXaeMgmt: one shared copy, kept out of the lab git repos. PSGetModuleInfo.xml is this machine's install record.
$module = Get-Module -ListAvailable TcXaeMgmt | Sort-Object Version -Descending | Select-Object -First 1
if (-not $module) { throw 'TcXaeMgmt is not installed on this machine, so it cannot be bundled.' }
$moduleTarget = Join-Path $trainee "Backup-TcXaeMgmt\TcXaeMgmt\$($module.Version)"
robocopy $module.ModuleBase $moduleTarget /E /XF PSGetModuleInfo.xml /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'Copying TcXaeMgmt failed.' }
$global:LASTEXITCODE = 0
Copy-Item (Join-Path $sharedDir 'Install-TcXaeMgmt-Backup.ps1') $trainee

Copy-Item (Join-Path $PSScriptRoot 'instructor\Instructor-Guide.md') $instructor
ConvertTo-LabPdf (Join-Path $instructor 'Instructor-Guide.md') (Join-Path $instructor 'Instructor-Guide.pdf')

# Checks: the trainee package must not give away answers or carry personal details.
$problems = [Collections.Generic.List[string]]::new()
$docs = Get-ChildItem $trainee -Recurse -File -Include *.md | Where-Object FullName -NotMatch '\\(\.git|Backup-TcXaeMgmt)\\'
$answerTerms = 'fAmpSmooth', 'VAR_STAT', '0\.00025', '32768', 'fPhse', 'Tc2_System', 'fDutyRatio', 'fFreqHz', 'MOD 1', 'nTick', 'root causes:'
foreach ($doc in $docs) {
    foreach ($term in $answerTerms) {
        if (Select-String -LiteralPath $doc.FullName -Pattern $term -Quiet) { $problems.Add("Answer term '$term' in $($doc.Name)") }
    }
}
if (Get-ChildItem $trainee -Recurse -Force -Filter 'Instructor*') { $problems.Add('Instructor file in trainee package') }
if (Get-ChildItem $trainee -Recurse -Force -Filter '*.tmc') { $problems.Add('Compiled .tmc in trainee package') }
$textFiles = Get-ChildItem $trainee -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\(\.git|Backup-TcXaeMgmt)\\' -and $_.Extension -notin '.pdf' }
$private = $textFiles | Select-String -Pattern 'Matthew|mattadams' -List
foreach ($hit in $private) { $problems.Add("Personal detail in $($hit.Path)") }
if (Get-ChildItem (Join-Path $trainee 'Backup-TcXaeMgmt') -Recurse -Force -Filter 'PSGetModuleInfo.xml') { $problems.Add('Install record in bundled module') }
$sourceCount = @(Get-ChildItem $module.ModuleBase -Recurse -File -Force | Where-Object Name -ne 'PSGetModuleInfo.xml').Count
$bundledCount = @(Get-ChildItem $moduleTarget -Recurse -File -Force).Count
if ($sourceCount -ne $bundledCount) { $problems.Add("Bundled module has $bundledCount files, expected $sourceCount") }
foreach ($file in 'TcXaeMgmt.psd1', 'TcXaeMgmt.psm1') {
    $signature = (Get-AuthenticodeSignature (Join-Path $moduleTarget $file)).Status
    if ($signature -ne 'Valid') { $problems.Add("Bundled $file signature is $signature") }
}
foreach ($lab in $labs) {
    $repo = Join-Path $trainee $lab.Folder
    $count = (& git -C $repo rev-list --count HEAD).Trim()
    $author = (& git -C $repo log -1 --format='%an <%ae>').Trim()
    if ($count -ne '1') { $problems.Add("$($lab.Folder) has $count commits") }
    if ($author -ne 'TwinCAT Training <training@example.invalid>') { $problems.Add("$($lab.Folder) author is $author") }
}
if ($problems.Count) { $problems | ForEach-Object { Write-Warning $_ }; throw "Package check failed with $($problems.Count) problem(s)." }

foreach ($dir in $trainee, $instructor) {
    [IO.Compression.ZipFile]::CreateFromDirectory($dir, "$dir.zip", [IO.Compression.CompressionLevel]::Optimal, $true)
}
Write-Host "Package checks passed."
Get-ChildItem $OutDir -File | ForEach-Object { '{0}  {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }
