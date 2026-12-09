# evidence/

Produced by `tools/obs-matrix.mjs`, `tools/obs-try-capture.mjs` and `tools/probe-we-windows.ps1`.

| File | Meaning |
|---|---|
| `obs-window-list.txt` | Every window OBS offered for Window Capture (note `WPELiveWallpaper` is listed) |
| `D_wpe_wgc.png` | WGC of the real desktop wallpaper surface → **black** |
| `A_control_progman.png` | WGC of `Progman` → **black** |
| `C_wpe_bitblt.png`, `E_wpe_gamecap.png` | BitBlt / Game Capture of the wallpaper → **black** |
| `popout_wgc.png` | WGC of the WE pop-out window → **real animated wallpaper** |
| `popout_bitblt.png`, `popout_gamecap.png` | Other methods on the pop-out → **black** |
| `onscreen_wgc.png` | Pop-out on screen but fully covered by OBS → still animates |
| `offscreen_wgc.png` | Pop-out parked off-screen → captures, but **frozen** (WE pauses) |
| `plugin_wallpaper_a.png`, `plugin_wallpaper_a2.png` | **Live native plugin**: same wallpaper at t and t+1.5 s → animating |
| `plugin_wallpaper_b.png` | **Live native plugin** after one playlist interval → switched wallpaper |
| `plugin_checkbox_a.png`, `plugin_checkbox_b.png` | **Ticked wallpapers** (settings keys `w_*`): two different wallpapers, one interval apart, both >100 KB |
| `diag_window_discord.png` | Control: a normal window captures fine (harness sanity check) |
| `scene_current.png` | Sanity check that OBS screenshots work at all |

Measure with `powershell -File tools/image-stats.ps1 -Path evidence\*.png`.

## Plugin verification (2026-12-08)

`plugin_wallpaper_a.png` → mean RGB `(77,44,22)`, 151 distinct colours, `animating=true`
(same source, two screenshots 1.5 s apart, different bytes). The playlist then advanced to the next
wallpaper and `plugin_wallpaper_b.png` came back at 983 KB. Zero `[wallpaper-engine]` warnings in the
OBS log, no leftover pop-out window, original scene collection intact.

## Picker verification (2026-12-08)

`tools/obs-checkbox-test.mjs` ticks two wallpapers by the keys the properties checkboxes write
(`w_819065361`, `w_1121623294`), interval 8 s. Frames sampled 6 s and 14 s in: **1304 KB** and
**971 KB**, different bytes. A black frame in this test is ~3.6 KB, so both are real wallpaper content.

Independent confirmation from real use: a source in `Scene Twitch` saved
`{"w_3852521930": true, "w_3852512843": true}` to `basic/scenes/Untitled.json`, and its pop-out
reopened on demand.


