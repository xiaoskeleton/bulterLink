param([string]$MeshNode="",[switch]$BundleSpeech,[switch]$BundleHome,[switch]$Release,[string]$Abi="",[int]$VersionCode=100,[switch]$Clean)
$ErrorActionPreference='Stop'
$projectRoot=$PSScriptRoot
if($Release -and !$MeshNode){$BundleSpeech=$true;$BundleHome=$true}
$toolRoot='E:/software/codex/Codex-Projects/Android-Camera/toolchain'
$env:JAVA_HOME='C:/Program Files/Java/jdk-17'
$env:GRADLE_USER_HOME=Join-Path $toolRoot 'gradle-home'
$env:ANDROID_USER_HOME=Join-Path $toolRoot 'android-user'
$env:ANDROID_HOME=Join-Path $toolRoot 'sdk'
$env:TEMP=Join-Path $toolRoot 'tmp';$env:TMP=$env:TEMP
$env:JAVA_TOOL_OPTIONS="-Duser.home=$toolRoot/user-home -Djava.io.tmpdir=$toolRoot/tmp -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=7897 -Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=7897"
$buildLock=[IO.File]::Open((Join-Path $projectRoot '.build.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$logGuard=[IO.File]::Open((Join-Path $projectRoot 'build.log'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
$logGuard.Dispose()
Push-Location $projectRoot
try {
 $ErrorActionPreference='Continue'
 $gradleArgs=@('--no-daemon','--max-workers=2','--stacktrace',$(if($Release){'assembleRelease'}else{'assembleDebug'}),"-PmeshVersion=$VersionCode")
 if($Clean){$gradleArgs=@('clean')+$gradleArgs};if($MeshNode){$gradleArgs+="-PmeshNode=$MeshNode"};if($BundleSpeech){$gradleArgs+='-PbundleSpeech'};if($BundleHome){$gradleArgs+='-PbundleHome'};if($Abi){$gradleArgs+="-PmeshAbi=$Abi"}
 & "$toolRoot/gradle-8.9/bin/gradle.bat" @gradleArgs *> (Join-Path $projectRoot 'build.log')
 $code=$LASTEXITCODE;Get-Content (Join-Path $projectRoot 'build.log') -Tail 35;exit $code
}finally{Pop-Location;$buildLock.Dispose()}
