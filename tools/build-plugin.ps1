# Builds the native plugin and installs it into the plugin folder OBS actually scans.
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

if (-not (Test-Path (Join-Path $env 'CMakeLists.txt'))) {
  throw "build-env is missing. Run: git clone --recursive https://github.com/obsproject/obs-plugintemplate.git build-env"
}

# Keep the canonical plugin sources in sync with the template checkout.
$srcDest = Join-Path $env 'src'
New-Item -ItemType Directory -Force -Path $srcDest | Out-Null
Copy-Item (Join-Path $root 'plugin\src\*') $srcDest -Force -Recurse

$dataDest = Join-Path $env 'data'
New-Item -ItemType Directory -Force -Path $dataDest | Out-Null
Copy-Item (Join-Path $root 'plugin\data\*') $dataDest -Force -Recurse

# The template hardcodes `target_sources(... src/plugin-main.c)`; point it at every source we have.
$cmakeFile = Join-Path $env 'CMakeLists.txt'
$cmake = Get-Content $cmakeFile -Raw
$sources = (Get-ChildItem (Join-Path $root 'plugin\src') -Filter *.c |
            Sort-Object Name |
            ForEach-Object { "src/$($_.Name)" }) -join ' '
$patched = [regex]::Replace($cmake, 'target_sources\(\$\{CMAKE_PROJECT_NAME\} PRIVATE [^)]*\)',
                            "target_sources(`${CMAKE_PROJECT_NAME} PRIVATE $sources)")
if ($patched -ne $cmake) {
  Set-Content $cmakeFile -Value $patched -Encoding UTF8
  Write-Host "cmake sources: $sources"
}

# OBS's own preset pins an SDK version; make sure it matches what is installed.
$presetsFile = Join-Path $env 'CMakePresets.json'
$sdk = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\Include' -Directory -ErrorAction SilentlyContinue |
       Sort-Object Name -Descending | Select-Object -First 1
if ($sdk) {
  $presets = Get-Content $presetsFile -Raw
  $fixed = [regex]::Replace($presets, '"x64,version=[0-9.]+"', "`"x64,version=$($sdk.Name)`"")
  if ($fixed -ne $presets) { Set-Content $presetsFile -Value $fixed -Encoding UTF8 }
}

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

$dll = Get-ChildItem -Path (Join-Path $env 'build_x64') -Recurse -Filter 'obs-wallpaper-engine-source.dll' |
       Where-Object { $_.FullName -match [regex]::Escape($Config) } |
       Select-Object -First 1
if (-not $dll) { throw 'built DLL not found under build_x64' }

Write-Host "built: $($dll.FullName)"

if ($SkipInstall) { return }

# Windows OBS only scans %ProgramData%\obs-studio\plugins\<module>\bin\64bit
# (frontend/widgets/OBSBasic.cpp: AddExtraModulePaths -> GetProgramDataPath). %APPDATA% is ignored.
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
