# 소리 크기 리미터 시험 (OBS 없이): limiter_test.cpp 를 cl 로 빌드해 실행한다
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vsPath 'VC\Auxiliary\Build\vcvars64.bat'
$out = Join-Path $env:TEMP 'rp-limiter-test'
New-Item -ItemType Directory -Force $out | Out-Null
cmd /c "`"$vcvars`" >nul && cl /nologo /utf-8 /EHsc /O2 /std:c++17 /Fo`"$out\\`" /Fe`"$out\limiter_test.exe`" `"$here\limiter_test.cpp`""
if ($LASTEXITCODE -ne 0) { throw '빌드 실패' }
& "$out\limiter_test.exe"
exit $LASTEXITCODE
