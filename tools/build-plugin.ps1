# Builds the native plugin and installs it into the per-user OBS plugin folder.
#
#   powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1
#
# Requirements: VS 2022 Build Tools (MSVC), Windows SDK, CMake 3.28+, git.
# The first run downloads OBS's prebuilt dependencies (~1 GB) into build-env\.deps.

param(
  [ValidateSet('Release', 'RelWithDebInfo', 'Debug')]
  [string]$Config = 'Release',
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env  = Join-Path $root 'build-env'
$dest = Join-Path $env $Config

if (-not (Test-Path (Join-Path $env 'CMakeLists.txt'))) {
  throw "build-env is missing. Run: git clone --recursive https://github.com/obsproject/obs-plugintemplate.git build-env"
}

# Keep the canonical plugin source in sync with the template checkout.
Copy-Item (Join-Path $root 'plugin\src\plugin-main.c') (Join-Path $env 'src\plugin-main.c') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $env 'data\locale') | Out-Null
Copy-Item (Join-Path $root 'plugin\data\locale\en-US.ini') (Join-Path $env 'data\locale\en-US.ini') -Force

Push-Location $env
try {
  if (-not (Test-Path (Join-Path $env 'build_x64\CMakeCache.txt'))) {
    Write-Host '== configuring =='
    cmake --preset windows-x64
    if ($LASTEXITCODE -ne 0) { throw 'cmake configure failed' }
  }

  Write-Host "== building ($Config) =="
  cmake --build --preset "windows-x64" --config $Config
  if ($LASTEXITCODE -ne 0) { throw 'build failed' }
}
finally {
  Pop-Location
}

$built = Join-Path $env "build_x64\rundir\$Config"
if (-not (Test-Path $built)) {
  # Some template revisions only emit the DLL into the config dir.
  $built = Join-Path $env "build_x64\$Config"
}
$dll = Get-ChildItem -Path (Join-Path $env 'build_x64') -Recurse -Filter 'obs-wallpaper-engine-source.dll' |
       Where-Object { $_.FullName -match [regex]::Escape($Config) } |
       Select-Object -First 1
if (-not $dll) { throw 'built DLL not found under build_x64' }

Write-Host "built: $($dll.FullName)"

if ($SkipInstall) { return }

# Per-user plugin layout. On Windows OBS only scans
#   %ProgramData%\obs-studio\plugins\<module>\bin\64bit\  (+ ...\<module>\data\)
# (see frontend/widgets/OBSBasic.cpp: AddExtraModulePaths uses GetProgramDataPath).
$target = Join-Path $env:ProgramData 'obs-studio\plugins\obs-wallpaper-engine-source'
$bindir = Join-Path $target 'bin\64bit'
$datadir = Join-Path $target 'data\locale'
try {
  New-Item -ItemType Directory -Force -Path $bindir, $datadir | Out-Null
}
catch {
  throw "Cannot write to $target. Re-run this script from an elevated shell."
}

Copy-Item $dll.FullName (Join-Path $bindir 'obs-wallpaper-engine-source.dll') -Force
Copy-Item (Join-Path $env 'data\locale\en-US.ini') (Join-Path $datadir 'en-US.ini') -Force

Write-Host "installed: $target"
Write-Host 'Restart OBS, then Add Source -> Wallpaper Engine.'
