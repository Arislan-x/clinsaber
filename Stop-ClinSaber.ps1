[CmdletBinding(SupportsShouldProcess)]
param()

$ErrorActionPreference = 'Stop'
$listener = Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort 4311 -ErrorAction SilentlyContinue
if (!$listener) {
  Write-Host 'ClinSaber is stopped.'
  return
}

$processInfo = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $listener.OwningProcess)
$commandLine = ([string]$processInfo.CommandLine).Replace('/', '\')
$entryPath = [regex]::Escape((Join-Path $PSScriptRoot 'server\index.mjs'))
$portableNode = Join-Path $PSScriptRoot '.runtime\node\node.exe'
$matchesEntry = $commandLine -match ('\s"?' + $entryPath + '"?\s+--production(?:\s|$)')
$matchesPortable = $processInfo.ExecutablePath -eq $portableNode -and
  $commandLine -match '\s"?(?:\.\\)?server\\index\.mjs"?\s+--production(?:\s|$)'
if (!$matchesEntry -and !$matchesPortable) {
  throw 'The listener on port 4311 does not belong to this ClinSaber workspace.'
}

$status = Invoke-RestMethod 'http://127.0.0.1:4311/api/health' -TimeoutSec 2
if ($status.service -ne 'ClinSaber') {
  throw 'The listener on port 4311 did not identify itself as ClinSaber.'
}

$serverProcess = Get-Process -Id $processInfo.ProcessId
if ($PSCmdlet.ShouldProcess("ClinSaber (PID $($serverProcess.Id))", 'Stop')) {
  Stop-Process -InputObject $serverProcess
  if (!$serverProcess.WaitForExit(5000)) { throw 'ClinSaber did not stop within five seconds.' }
  Write-Host 'ClinSaber application stopped.'
}
