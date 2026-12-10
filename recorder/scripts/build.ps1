# ReturnPlay 녹화 헬퍼 빌드 스크립트
#
#  1) OBS 공식 배포판(Windows x64 zip)과 같은 태그 소스를 SDK 폴더에 내려받아 푼다 (이미 있으면 건너뜀)
#  2) obs.dll 의 내보내기 목록으로 obs.lib(가져오기 라이브러리)를 만든다
#  3) CMake + MSVC 로 returnplay-recorder.exe 를 빌드한다
#  4) 배포 폴더(build/recorder-dist)에 exe 와 필요한 OBS DLL·플러그인·데이터만 골라 담는다
#
# 사용:  powershell -ExecutionPolicy Bypass -File recorder\scripts\build.ps1 [-SdkRoot D:\dev\obs-sdk] [-Config Release]

param(
  [string]$ObsVersion = '33.0.3',
  [string]$SdkRoot = 'D:\dev\obs-sdk',
  [string]$Config = 'Release'
)
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$recorderDir = Join-Path $repo 'recorder'
$sdk = Join-Path $SdkRoot $ObsVersion
$dl = Join-Path $sdk 'download'
$binFull = Join-Path $sdk 'bin-full'
$srcRoot = Join-Path $sdk 'src'
$srcDir = Join-Path $srcRoot "obs-studio-$ObsVersion-sources"
$libDir = Join-Path $sdk 'lib'
$buildDir = Join-Path $repo 'build\recorder-build'
$distDir = Join-Path $repo 'build\recorder-dist'

# ---------- Visual Studio 환경 ----------
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vsPath) { throw 'MSVC(x64) 빌드 도구가 있는 Visual Studio 를 찾지 못했습니다' }
$vcvars = Join-Path $vsPath 'VC\Auxiliary\Build\vcvars64.bat'
$vsMajor = [int]((& $vswhere -latest -products * -property installationVersion).Split('.')[0])
$generator = @{ 16 = 'Visual Studio 16 2019'; 17 = 'Visual Studio 17 2022' }[$vsMajor]
$cmake = (Get-Command cmake -ErrorAction SilentlyContinue).Source
if (-not $cmake) { $cmake = Join-Path $vsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe' }

function Invoke-VsCmd([string]$cmd) {
  cmd /c "`"$vcvars`" >nul && $cmd"
  if ($LASTEXITCODE -ne 0) { throw "실패: $cmd" }
}

# ---------- 1) 내려받기·풀기 ----------
New-Item -ItemType Directory -Force $dl | Out-Null
$zip = Join-Path $dl "OBS-Studio-$ObsVersion-Windows-x64.zip"
$tgz = Join-Path $dl "OBS-Studio-$ObsVersion-Sources.tar.gz"
$base = "https://github.com/obsproject/obs-studio/releases/download/$ObsVersion"
foreach ($f in @($zip, $tgz)) {
  if (-not (Test-Path $f)) {
    Write-Host "내려받는 중: $(Split-Path $f -Leaf)"
    Invoke-WebRequest -Uri "$base/$(Split-Path $f -Leaf)" -OutFile $f
  }
}
if (-not (Test-Path (Join-Path $binFull 'bin\64bit\obs.dll'))) {
  Write-Host '배포판 압축 푸는 중'
  Expand-Archive -Path $zip -DestinationPath $binFull -Force
}
if (-not (Test-Path (Join-Path $srcDir 'libobs\obs.h'))) {
  Write-Host '소스 압축 푸는 중 (심볼릭 링크 오류는 무시)'
  New-Item -ItemType Directory -Force $srcRoot | Out-Null
  tar -xzf $tgz -C $srcRoot 2>$null
  if (-not (Test-Path (Join-Path $srcDir 'libobs\obs.h'))) { throw 'libobs 헤더를 풀지 못했습니다' }
}

# ---------- 2) obs.lib ----------
$obsLib = Join-Path $libDir 'obs.lib'
if (-not (Test-Path $obsLib)) {
  Write-Host 'obs.lib 만드는 중'
  New-Item -ItemType Directory -Force $libDir | Out-Null
  $exportsTxt = Join-Path $libDir 'obs.exports.txt'
  Invoke-VsCmd "dumpbin /nologo /exports `"$binFull\bin\64bit\obs.dll`" > `"$exportsTxt`""
  $names = Get-Content $exportsTxt | ForEach-Object {
    if ($_ -match '^\s+\d+\s+[0-9A-F]+\s+[0-9A-F]{8}\s+(\S+)') { $Matches[1] }
  }
  if ($names.Count -lt 500) { throw "obs.dll 내보내기 목록이 이상합니다 ($($names.Count)개)" }
  $def = Join-Path $libDir 'obs.def'
  (@('LIBRARY obs', 'EXPORTS') + $names) | Set-Content -Encoding ascii $def
  Invoke-VsCmd "lib /nologo /def:`"$def`" /machine:x64 /out:`"$obsLib`""
}

# ---------- 3) 빌드 ----------
Write-Host "빌드 중 ($generator, $Config)"
& $cmake -S $recorderDir -B $buildDir -G $generator -A x64 "-DOBS_INCLUDE_DIR=$srcDir\libobs" "-DOBS_LIB=$obsLib"
if ($LASTEXITCODE -ne 0) { throw 'CMake 구성 실패' }
& $cmake --build $buildDir --config $Config
if ($LASTEXITCODE -ne 0) { throw '빌드 실패' }

# ---------- 4) 배포 폴더 ----------
# OBS 배포판과 같은 구조 유지: bin/64bit (exe·DLL), data/libobs, core/<플러그인>
Write-Host "배포 폴더 만드는 중: $distDir"
if (Test-Path $distDir) { Remove-Item -Recurse -Force $distDir }
$distBin = Join-Path $distDir 'bin\64bit'
New-Item -ItemType Directory -Force $distBin | Out-Null

$binFiles = @(
  'obs.dll', 'libobs-d3d11.dll', 'libobs-winrt.dll', 'w32-pthreads.dll', 'zlib.dll', 'libcurl.dll',
  'avcodec-62.dll', 'avformat-62.dll', 'avutil-60.dll', 'avdevice-62.dll', 'avfilter-11.dll',
  'swresample-6.dll', 'swscale-9.dll', 'libx264-164.dll', 'librist.dll', 'srt.dll',
  'obs-ffmpeg-mux.exe', 'obs-nvenc-test.exe', 'obs-amf-test.exe', 'obs-qsv-test.exe'
)
foreach ($f in $binFiles) { Copy-Item (Join-Path $binFull "bin\64bit\$f") $distBin }
foreach ($exe in @('returnplay-recorder', 'returnplay-recorder-console')) {
  Copy-Item (Join-Path $buildDir "$Config\$exe.exe") $distBin
  $pdb = Join-Path $buildDir "$Config\$exe.pdb"
  if (Test-Path $pdb) { Copy-Item $pdb $distBin }
}

Copy-Item -Recurse (Join-Path $binFull 'data\libobs') (Join-Path $distDir 'data\libobs')

$modules = @('win-capture', 'win-wasapi', 'obs-ffmpeg', 'obs-nvenc', 'obs-x264', 'obs-qsv11')
foreach ($m in $modules) {
  $to = Join-Path $distDir "core\$m"
  New-Item -ItemType Directory -Force $to | Out-Null
  Copy-Item (Join-Path $binFull "core\$m\$m.dll") $to
  $data = Join-Path $binFull "core\$m\data"
  if (Test-Path $data) {
    Copy-Item -Recurse $data (Join-Path $to 'data')
    # 디버그 심볼(.pdb)만 뺀다. 실행 파일·DLL 은 공식 배포판 그대로 둔다
    Get-ChildItem (Join-Path $to 'data') -Recurse -Include '*.pdb' | Remove-Item -Force
  }
}

# 게임 후킹 파일은 OBS 공식 배포판과 바이트까지 같아야 한다 (서명이 바뀌면 안티치트가 다르게 볼 수 있음)
$hookFiles = @('graphics-hook32.dll', 'graphics-hook64.dll', 'inject-helper32.exe', 'inject-helper64.exe',
  'get-graphics-offsets32.exe', 'get-graphics-offsets64.exe')
foreach ($f in $hookFiles) {
  $orig = Join-Path $binFull "core\win-capture\data\$f"
  $copy = Join-Path $distDir "core\win-capture\data\$f"
  if (-not (Test-Path $copy)) { throw "후킹 파일 없음: $f" }
  if ((Get-FileHash $orig).Hash -ne (Get-FileHash $copy).Hash) { throw "후킹 파일이 공식 배포판과 다릅니다: $f" }
  $sig = Get-AuthenticodeSignature $copy
  Write-Host ("  후킹 파일 {0}: 공식 배포판과 같음, 서명 {1} ({2})" -f $f, $sig.Status, $sig.SignerCertificate.Subject)
}

# GPL 고지: OBS 라이선스 사본과 소스 위치
Copy-Item (Join-Path $srcDir 'COPYING') (Join-Path $distDir 'LICENSE.obs-studio.txt')
Copy-Item (Join-Path $recorderDir 'LICENSE') (Join-Path $distDir 'LICENSE.txt')
@"
ReturnPlay recorder (returnplay-recorder.exe) — GPL-2.0-or-later
Source: https://github.com/qwwe132/ReturnPlay  (folder recorder/)

Contains libobs and plugins from OBS Studio $ObsVersion (GPL-2.0-or-later), unmodified official release binaries.
OBS Studio source for this exact version: https://github.com/obsproject/obs-studio/releases/tag/$ObsVersion
"@ | Set-Content -Encoding utf8 (Join-Path $distDir 'SOURCE.txt')

$size = (Get-ChildItem $distDir -Recurse | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("완료: {0} ({1:N0} MB)" -f $distDir, $size)
