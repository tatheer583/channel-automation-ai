$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$nodePath = (Get-Command node.exe).Source
if (!(Test-Path (Join-Path $project 'dist/index.html'))) { throw 'Run npm ci and npm run build first.' }
$action = New-ScheduledTaskAction -Execute $nodePath -Argument '--env-file-if-exists=.env worker/server.mjs' -WorkingDirectory $project
$account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'ChannelAI Production Studio' -Action $action -Trigger $trigger -Settings $settings -User $account -Force | Out-Null
Start-ScheduledTask -TaskName 'ChannelAI Production Studio'
Write-Host 'ChannelAI will start at Windows sign-in. Manage it in Task Scheduler.'
