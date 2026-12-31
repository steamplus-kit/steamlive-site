# Register a generic Windows Scheduled Task to run SteamLive at startup and auto-restart on failure.
# Usage (run in elevated PowerShell):
#   powershell -NoProfile -ExecutionPolicy Bypass -File deploy/windows/register-task.ps1 -SiteDir C:\apps\steamlive -DataDir D:\data\steamlive
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SiteDir = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
    [string]$TaskName = 'SteamLive-App',
    [string]$DataDir = '',
    [string]$LogFile = '',
    [int]$Port = 0,
    [string]$Base = '',
    [string]$NodePath = ''
)

$ErrorActionPreference = 'Stop'
$SiteDir = [System.IO.Path]::GetFullPath($SiteDir)
if (-not (Test-Path -LiteralPath (Join-Path $SiteDir 'server.mjs'))) {
    throw "server.mjs not found under SiteDir: $SiteDir"
}
if (-not $NodePath) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw 'node.exe not found in PATH; pass -NodePath explicitly.' }
    $NodePath = $cmd.Source
}
if (-not $DataDir) { $DataDir = Join-Path $SiteDir 'data' }

# Runtime paths (non-secret) are passed via task environment arguments or machine/task env;
# secrets such as STEAMLIVE_API_TOKEN / STEAMLIVE_API_SECRET should be placed in <SiteDir>\.env (ACL-restricted).
$argList = @('server.mjs')
if ($Port -gt 0) { $argList += ('--port=' + $Port) }
if ($Base) { $argList += ('--base=' + $Base) }
$argList += ('--db=' + (Join-Path $DataDir 'steamlive.sqlite'))
$argList += ('--hub=' + (Join-Path $DataDir 'hub.sqlite'))
if ($LogFile) { $argList += ('--log=' + $LogFile) }

$action = New-ScheduledTaskAction -Execute $NodePath -Argument ($argList -join ' ') -WorkingDirectory $SiteDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

if ($PSCmdlet.ShouldProcess($TaskName, 'Register Scheduled Task')) {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
        -Principal $principal -Description 'SteamLive web service' -Force | Out-Null
    Write-Host "Registered scheduled task: $TaskName (SiteDir=$SiteDir)"
}
