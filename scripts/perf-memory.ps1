# Collect only aggregate memory for the benchmark process tree.
[CmdletBinding()]
param([Parameter(Mandatory)][int]$RootProcess)
$ErrorActionPreference='Stop'
$tasks=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount
$ids=[System.Collections.Generic.HashSet[int]]::new()
[void]$ids.Add($RootProcess)
do {
    $prior=$ids.Count
    foreach ($task in $tasks) {
        if ($ids.Contains($task.ParentProcessId)) { [void]$ids.Add($task.ProcessId) }
    }
} while ($ids.Count -gt $prior)
$subtasks=$tasks | Where-Object { $ids.Contains($_.ProcessId) }
if ($subtasks.Count -lt 2 -or !($subtasks | Where-Object { $_.Name -eq 'msedgewebview2.exe' })) {
    throw 'Could not measure the isolated application and its WebView2 processes.'
}
[PSCustomObject]@{
    processes=$subtasks.Count
    privateMiB=[math]::Round(($subtasks | Measure-Object -Sum -Property PrivatePageCount).Sum / 1MB,1)
    workingSetMiB=[math]::Round(($subtasks | Measure-Object -Sum -Property WorkingSetSize).Sum / 1MB,1)
} | ConvertTo-Json -Compress
