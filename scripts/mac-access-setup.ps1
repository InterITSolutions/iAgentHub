# For scripts/mac-access-check.mjs only: a test data source with two test servers, on a throwaway Mac of GitHub Actions.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Only for GitHub Actions: it adds a test data source to Remote Desktop Manager.' }
Import-Module Devolutions.PowerShell
$db = Join-Path $env:RUNNER_TEMP 'check.db'
New-RDMDataSource -SQLite -Name 'Check' -Database $db -Set | Out-Null
Set-RDMCurrentDataSource (Get-RDMDataSource -Name 'Check')
foreach ($e in @(@{ name = 'Check SSH'; type = 'SSHShell' }, @{ name = 'Check Windows'; type = 'RDPConfigured' })) {
  $s = New-RDMSession -Name $e.name -Host '127.0.0.1' -Type $e.type
  Set-RDMSession $s -Refresh
  $s = Get-RDMSession -Name $e.name
  Set-RDMSessionUsername -ID $s.ID $env:CHECK_USER
  Set-RDMSessionPassword -ID $s.ID -Password (ConvertTo-SecureString $env:CHECK_PASS -AsPlainText -Force)
}
'Entries: ' + (@(Get-RDMSession).Count)
