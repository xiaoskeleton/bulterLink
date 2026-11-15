param([switch]$NoBrowser)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$dataRoot=Join-Path $PSScriptRoot 'data/live'
New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null
$principalId=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls $dataRoot /inheritance:r /grant:r "*$($principalId):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if($LASTEXITCODE -ne 0){throw 'Unable to protect private desktop runtime.'}
$nodeExe=(Get-Command node -ErrorAction Stop).Source
$cliFile=Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'OpenAI/Codex/bin') -Filter codex.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$env:XY_CODEX_EXE=if($cliFile){$cliFile.FullName}else{''}
$proxySettings=Get-ItemProperty -LiteralPath 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings' -ErrorAction SilentlyContinue
$env:XY_PROXY=if($proxySettings.ProxyEnable -eq 1 -and $proxySettings.ProxyServer -match '^(127[.]0[.]0[.]1|localhost):[0-9]+$'){'http://'+$proxySettings.ProxyServer}else{''}
$env:XY_PROJECT=$projectRoot
$env:XY_DATA=$dataRoot
$configure=@'
import path from 'node:path';import fs from 'node:fs';import {pathToFileURL} from 'node:url';
const project=process.env.XY_PROJECT,root=process.env.XY_DATA;
const {localConfig}=await import(pathToFileURL(path.join(project,'desktop/src/server.mjs')));
const config=localConfig(project,root,false);
if(process.env.XY_CODEX_EXE)config.codexExecutable=process.env.XY_CODEX_EXE;
if(process.env.XY_PROXY)config.proxyUrl=process.env.XY_PROXY;
config.codexAuthSource=path.join(process.env.USERPROFILE,'.codex/auth.json');
config.codexModel||='gpt-6-luna';
fs.writeFileSync(path.join(root,'private.json'),JSON.stringify(config,null,2));
'@
$configure | & $nodeExe --input-type=module
if($LASTEXITCODE -ne 0){throw 'Desktop runtime configuration failed.'}
$listener=Get-NetTCPConnection -LocalPort 18900 -State Listen -ErrorAction SilentlyContinue
if(!$listener){
 $env:TEMP=Join-Path $dataRoot 'tmp';$env:TMP=$env:TEMP
 New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null
 $started=Start-Process -FilePath $nodeExe -ArgumentList @((Join-Path $PSScriptRoot 'src/server.mjs')) -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dataRoot 'stdout.log') -RedirectStandardError (Join-Path $dataRoot 'stderr.log') -PassThru
 $started.Id | Set-Content -LiteralPath (Join-Path $dataRoot 'server.pid')
}
$ready=$false
for($attempt=0;$attempt -lt 30;$attempt++){
 try{$response=Invoke-WebRequest -Uri 'http://127.0.0.1:18900/' -UseBasicParsing -TimeoutSec 2;if($response.StatusCode -eq 200){$ready=$true;break}}catch{}
 Start-Sleep -Milliseconds 300
}
if(!$ready){throw 'Desktop did not start; inspect desktop/data/live/stderr.log.'}
$homeResponse=Invoke-WebRequest -Uri 'http://127.0.0.1:18900/' -UseBasicParsing -SessionVariable desktopWebSession
if($homeResponse.Content -notmatch 'name="desktop-csrf" content="([^"]+)"'){throw 'Port 18900 is not a Xiaoyun management console.'}
$csrfToken=$Matches[1]
Invoke-RestMethod -Uri 'http://127.0.0.1:18900/ui/command' -Method Post -WebSession $desktopWebSession -Headers @{'X-Home-CSRF'=$csrfToken} -ContentType 'application/json' -Body '{"operation":"system.start","data":{}}' | Out-Null
if(!$NoBrowser){Start-Process 'http://127.0.0.1:18900/'}
Write-Output 'Xiaoyun desktop ready: http://127.0.0.1:18900/'
