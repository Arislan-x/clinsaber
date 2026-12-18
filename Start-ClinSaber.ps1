param([switch]$Open)
$ErrorActionPreference='Stop'
$projectRoot=$PSScriptRoot
$statePath=Join-Path $projectRoot '.data'
New-Item -ItemType Directory -Force -Path $statePath | Out-Null
try { $status=Invoke-RestMethod 'http://127.0.0.1:4311/api/health' -TimeoutSec 2 } catch { $status=$null }
if($status.service -eq 'ClinSaber'){
  Write-Host 'ClinSaber is running: http://127.0.0.1:4311'
  if($Open){Start-Process 'http://127.0.0.1:4311'}
  exit 0
}
$localNode=Join-Path $projectRoot '.runtime\node\node.exe'
$nodePath=if(Test-Path -LiteralPath $localNode){$localNode}else{$null}
if(!$nodePath){
  $nodeCommand=Get-Command node -ErrorAction SilentlyContinue
  if($nodeCommand){$nodePath=$nodeCommand.Source}
}
if(!$nodePath){
  $runtimeFile=Join-Path $projectRoot '.runtime\environment.json'
  if(Test-Path -LiteralPath $runtimeFile){$nodePath=(Get-Content -LiteralPath $runtimeFile -Raw|ConvertFrom-Json).node}
}
if(!$nodePath -or !(Test-Path -LiteralPath $nodePath)){
  $fallback=Get-ChildItem 'C:\Program Files\WindowsApps\OpenAI.CodexPrimaryRuntime*\dependencies\node\bin\node.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if($fallback){$nodePath=$fallback.FullName}
}
if(!$nodePath -or !(Test-Path -LiteralPath $nodePath)){throw 'Node.js 24 is required. Install Node.js or place node.exe under .runtime/node/.'}
if(!(Test-Path -LiteralPath (Join-Path $projectRoot 'dist\index.html'))){throw 'Run pnpm build (or vite build) first.'}

$prevEap=$ErrorActionPreference
$ErrorActionPreference='Continue'
$dockerOk=$false
if(Get-Command docker -ErrorAction SilentlyContinue){
  $null=& docker info --format '{{.ServerVersion}}' 2>&1
  if($LASTEXITCODE -eq 0){$dockerOk=$true}
}
if($dockerOk){
  $null=& docker start clinsaber-baserow 2>&1
  if($LASTEXITCODE -ne 0){$null=& docker start medagi-baserow 2>&1}
  Write-Host 'Baserow container connected.'
} else {
  Write-Host 'Docker Desktop is offline -> ClinSaber is running with built-in SQLite table engine (zero-Docker mode).'
}
$ErrorActionPreference=$prevEap

$stdout=Join-Path $statePath 'server.log'
$stderr=Join-Path $statePath 'server.error.log'
$entry=Join-Path $projectRoot 'server\index.mjs'
$process=Start-Process -FilePath $nodePath -ArgumentList @(('"'+$entry+'"'),'--production') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
Set-Content -LiteralPath (Join-Path $statePath 'server.pid') -Value $process.Id
for($i=0;$i -lt 30;$i++){
  try{$health=Invoke-RestMethod 'http://127.0.0.1:4311/api/health' -TimeoutSec 1;if($health.service -eq 'ClinSaber'){break}}catch{}
  Start-Sleep -Milliseconds 500
}
if(!$health.ok){throw 'ClinSaber did not start. See .data/server.error.log.'}
Write-Host 'ClinSaber is running: http://127.0.0.1:4311'
if($Open){Start-Process 'http://127.0.0.1:4311'}
