/** 退出后在安装目录内解包并换壳，不重新启动游戏。 */
const path = require('path')

function quotePowerShellLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function buildWindowsMicroClientUpdater(options) {
  const {
    parentPid,
    archivePath,
    resourcesPath,
    hash,
    shellVersion,
    localShellVersion,
  } = options
  const quote = quotePowerShellLiteral
  const source = `$ErrorActionPreference = 'Stop'
$Archive = ${quote(archivePath)}
$Resources = ${quote(path.resolve(resourcesPath))}
$LogFile = ${quote(path.join(path.dirname(archivePath), 'update-error.log'))}
$Current = Join-Path $Resources 'app'
$Stage = Join-Path $Resources ('xiaochao-stage-' + [guid]::NewGuid())
$Backup = Join-Path $Stage 'backup'
$NewApp = Join-Path $Stage 'app'
$Lock = $null
$Stream = $null
$Created = $false
$Moved = $false
try {
  $Parent = Get-Process -Id ${Number(parentPid)} -ErrorAction SilentlyContinue
  if ($Parent -and !$Parent.WaitForExit(60000)) { throw 'Client still running' }
  try {
    $Lock = [IO.File]::Open((Join-Path $Resources 'xiaochao-update.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  } catch [UnauthorizedAccessException] {
    $Identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ([Security.Principal.WindowsPrincipal]::new($Identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw }
    $Command = [Environment]::GetCommandLineArgs()[-1]
    Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $Command)
    exit 0
  }
  $Installed = Get-Content -LiteralPath (Join-Path $Current 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ([int]$Installed.xiaochaoShellVersion -ne ${Number(localShellVersion)}) { exit 0 }
  $Stream = [IO.File]::OpenRead($Archive)
  if ((Get-FileHash -InputStream $Stream -Algorithm SHA256).Hash -ne ${quote(hash)}) { throw 'Package hash mismatch' }
  New-Item -Path $Stage -ItemType Directory | Out-Null
  $Created = $true
  Expand-Archive -LiteralPath $Archive -DestinationPath $Stage
  foreach ($Name in @('package.json', 'main.js', 'xiaochao.js', 'micro-client-update.js', 'micro-client-updater.js')) {
    if (!(Test-Path -LiteralPath (Join-Path $NewApp $Name) -PathType Leaf)) { throw "Missing $Name" }
  }
  $Package = Get-Content -LiteralPath (Join-Path $NewApp 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ([int]$Package.xiaochaoShellVersion -ne ${Number(shellVersion)}) { throw 'Shell version mismatch' }
  [IO.Directory]::Move($Current, $Backup)
  $Moved = $true
  [IO.Directory]::Move($NewApp, $Current)
  $Moved = $false
  $Stream.Dispose()
  Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
} catch {
  $Failure = $_ | Out-String
  if ($Moved) {
    try {
      [IO.Directory]::Move($Backup, $Current)
      $Moved = $false
    } catch { $Failure += "Rollback failed, backup: $Backup" }
  }
  Add-Content -LiteralPath $LogFile -Value $Failure -Encoding UTF8
  exit 1
} finally {
  if ($Stream) { $Stream.Dispose() }
  if ($Created -and !$Moved -and ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Stage)) -eq $Resources)) {
    Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($Lock) { $Lock.Dispose() }
}`
  return Buffer.from(source, 'utf16le').toString('base64')
}

module.exports = { buildWindowsMicroClientUpdater }
