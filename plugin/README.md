# Native plugin scaffold

`wallpaper_engine_source` — an OBS source that shows the current Wallpaper Engine wallpaper with no
desktop icons and no other windows.

**STATUS: scaffold.** The design is proven (see `../docs/research.md`), this code is not built yet.

## How it works

1. Resolves the current wallpaper for a monitor from WE's `config.json`.
2. Launches a Wallpaper Engine pop-out window:
   `wallpaper64.exe -control openWallpaper -file <p> -playInWindow "OBSWE-xxxxxxxx" -width W -height H -borderless`
3. Creates an internal **private `window_capture`** source bound to that window with
   `method = 2` (Windows Graphics Capture) and renders it from `video_render`.
4. On destroy/update: `-control closeWallpaper -location "OBSWE-xxxxxxxx"`.

Delegating capture to OBS's own `window_capture` is deliberate — WGC is subtle and we should not
re-implement it.

## Building

The usual OBS plugin flow is [obs-plugintemplate](https://github.com/obsproject/obs-plugintemplate):

```powershell
git clone --recursive https://github.com/obsproject/obs-plugintemplate.git obs-we-plugin
cd obs-we-plugin
# replace its CMakeLists' plugin section with this directory's, then:
cmake --preset windows-x64
cmake --build --preset windows-x64
```

Requirements present on this machine: MSVC 14.44 (VS 2022 Build Tools), CMake 3.28+, Windows SDK
10.0.26100, Git.

Runtime check for an installed plugin: `C:\Program Files (x86)\Steam\steamapps\common\OBS Studio\obs-plugins\64bit\`
— note the Steam copy of OBS is read-only-ish, so build into `%APPDATA%\obs-studio\plugins\`
which OBS 28+ also loads from.

## Known gaps

* `we_resolve_wallpaper` only handles `"MonitorN"` keys, not `group_<id>` spanning entries.
* No auto-follow yet (needs a timer comparing `config.json` mtime), though `SETTING_FOLLOW` is stored.
* No error UI when WE is missing/not running (only log lines).
* `locale/en-US.ini` strings not added yet.
