$ErrorActionPreference='Stop'
$ruleName='Xiaoyun Mesh desktop LAN API'
$existing=Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if(!$existing){
 New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 18890 -RemoteAddress LocalSubnet -Profile Any | Out-Null
}
Get-NetFirewallRule -DisplayName $ruleName | Get-NetFirewallPortFilter | Select-Object Protocol,LocalPort | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'data/live/firewall-result.json')
