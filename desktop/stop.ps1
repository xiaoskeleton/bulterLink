$ErrorActionPreference='Stop'
$homeResponse=Invoke-WebRequest -Uri 'http://127.0.0.1:18900/' -UseBasicParsing -SessionVariable desktopWebSession
if($homeResponse.Content -notmatch 'name="desktop-csrf" content="([^"]+)"'){throw 'Port 18900 is not a Xiaoyun management console.'}
$csrfToken=$Matches[1]
Invoke-RestMethod -Uri 'http://127.0.0.1:18900/ui/command' -Method Post -WebSession $desktopWebSession -Headers @{'X-Home-CSRF'=$csrfToken} -ContentType 'application/json' -Body '{"operation":"system.stop","data":{}}'
Write-Output 'Capture, models, agents and mesh stopped. The local web console remains available to start services again.'
