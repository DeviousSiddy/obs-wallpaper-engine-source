# Native plugin — `obs-wallpaper-engine-source`

An OBS source named **Wallpaper Engine** that shows Wallpaper Engine wallpapers with no desktop
icons and no other windows, and can cycle through a list of wallpapers you pick.

## How it works

1. Builds a playlist: **editable list → single fallback file → the monitor's current wallpaper**.
2. For each entry, asks Wallpaper Engine to render it into a normal top-level window:

   ```
   wallpaper64.exe -control openWallpaper -file <p> -playInWindow "OBSWE-xxxxxxxx" \
                   -width W -height H -borderless
   ```

3. Creates an internal **private `window_capture`** source bound to that window with
   `method = 2` (Windows Graphics Capture) and renders it from `video_render`.
4. On the configured interval it advances the playlist (`closeWallpaper` → `openWallpaper`).
5. On destroy it closes the pop-out.

Delegating capture to OBS's own `window_capture` is deliberate — WGC is subtle and should not be
re-implemented.

## Build and install

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1
```

That script:

* syncs `plugin/src/plugin-main.c` into the `build-env` template checkout,
* configures with the `windows-x64` preset (first run downloads OBS's prebuilt deps),
* builds `Release`,
* installs to `%APPDATA%\obs-studio\plugins\obs-wallpaper-engine-source\`
  (`bin\64bit\obs-wallpaper-engine-source.dll` + `data\locale\en-US.ini`).

Then restart OBS. **Add → Wallpaper Engine**.

### Notes

* `build-env` is a checkout of [obs-plugintemplate](https://github.com/obsproject/obs-plugintemplate).
  Its `buildspec.json` is renamed to this project and its `CMakePresets.json` SDK version is set to
  `10.0.26100` (the SDK installed here; the template defaults to `10.0.22621`).
* The plugin is built against the template's pinned OBS SDK and runs on newer OBS releases because
  `obs_source_info` only grows at the end of the struct.

## Properties

| Property | Meaning |
|---|---|
| **Wallpapers to cycle** | Editable list of `.json` / `scene.pkg` / `.mp4` / `.webm` / `.html` |
| **Seconds between wallpapers** | `0` stays on the current one |
| **Shuffle order** | Random instead of sequential |
| **Fallback → Wallpaper file** | Single file used when the list is empty |
| **Fallback → Wallpaper Engine monitor** | `MonitorN` whose current wallpaper is used when no file is set |
| **Pop-out width / height** | Render resolution; match your canvas |
| **Wallpaper Engine executable** | Defaults to the Steam path |

## Constraints (measured, see `../docs/research.md`)

* Capture method must be **WGC**; BitBlt and Game Capture are black for every WE window.
* The pop-out must stay **on screen** — WE pauses rendering when it is minimised or off-screen. It
  may be fully covered by other windows and still animates, so the plugin sends it to `HWND_BOTTOM`.
* `wallpaper64.exe -control getWallpaper` writes through the console API and cannot be read from a
  pipe, so the fallback reads `config.json` instead.

## Known gaps

* Fallback resolution handles only `MonitorN`, not `group_<id>` spanning entries — use the playlist
  for those.
* No on-canvas error text; failures are logged (`[wallpaper-engine]`).
