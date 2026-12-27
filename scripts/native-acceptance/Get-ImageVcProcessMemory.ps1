#Requires -Version 7.4
# NW-ScriptId: ps-20261106-imagevc-native-process-memory
# NW-Revision: 0
# Read-only process-tree snapshot; never starts, stops, or attaches to foreign apps.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$RootProcessId,
    [Parameter(Mandatory)][string]$ExpectedExecutable,
    [Parameter(Mandatory)][datetime]$StartedAfterUtc
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (-not $IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4' -or
    -not [IO.Path]::IsPathFullyQualified($ExpectedExecutable)) {
    throw 'WINDOWS_POWERSHELL7_ABSOLUTE_PATH_REQUIRED'
}

$all = @(Get-CimInstance Win32_Process -ErrorAction Stop)
$roots = @($all | Where-Object ProcessId -eq $RootProcessId)
if ($roots.Count -ne 1) { throw 'ROOT_PROCESS_NOT_PRESENT' }
$root = $roots[0]
$created = ([datetime]$root.CreationDate).ToUniversalTime()
if ($root.Name -ine 'imagevc-desktop.exe' -or
    $root.ExecutablePath -ine $ExpectedExecutable -or
    $created -lt $StartedAfterUtc.ToUniversalTime().AddSeconds(-5) -or
    $created -gt [datetime]::UtcNow.AddSeconds(5)) {
    throw 'ROOT_PROCESS_IDENTITY_MISMATCH'
}

$selected = [Collections.Generic.HashSet[int]]::new()
$null = $selected.Add([int]$RootProcessId)
for ($round=0; $round -lt 25; $round++) {
    $before=$selected.Count
    foreach ($candidate in $all) {
        $ppid=[int]$candidate.ParentProcessId
        if ($selected.Contains($ppid) -and
            ([datetime]$candidate.CreationDate).ToUniversalTime() -ge $created.AddSeconds(-5)) {
            $null=$selected.Add([int]$candidate.ProcessId)
        }
    }
    if ($selected.Count -eq $before) { break }
}
if ($selected.Count -gt 60) { throw 'PROCESS_TREE_EXCEEDS_SAFE_BOUND' }

$processes = @()
$working=[long]0
$private=[long]0
$missing=0
$webview=0
foreach ($item in @($all | Where-Object { $selected.Contains([int]$_.ProcessId) })) {
    $pidValue=[int]$item.ProcessId
    $memory=$null
    try {
        $memory=Get-Process -Id $pidValue -ErrorAction Stop
    }
    catch {
        $missing++
    }
    if ($item.Name -ieq 'msedgewebview2.exe') { $webview++ }
    $w = if ($null -eq $memory) { $null } else { [long]$memory.WorkingSet64 }
    $p = if ($null -eq $memory) { $null } else { [long]$memory.PrivateMemorySize64 }
    if ($null -ne $w) { $working += $w }
    if ($null -ne $p) { $private += $p }
    $processes += [ordered]@{
        pid=$pidValue
        parentPid=[int]$item.ParentProcessId
        name=$item.Name
        workingSetBytes=$w
        privateBytes=$p
    }
}

$observation=[ordered]@{
    contract='imagevc-native-process-memory-snapshot-v1'
    observedAtUtc=([datetime]::UtcNow.ToString('o'))
    rootProcessId=$RootProcessId
    processCount=$selected.Count
    webview2ProcessCount=$webview
    missingMemoryProcessCount=$missing
    aggregateWorkingSetBytes=if ($missing) { $null } else { $working }
    aggregatePrivateBytes=if ($missing) { $null } else { $private }
    note='Sampled live descendant processes only; not a continuous maximum, GPU global allocation, or universal IPC peak.'
    processes=$processes
}
$observation | ConvertTo-Json -Depth 6 -Compress
if ($missing -gt 0) { exit 2 }
