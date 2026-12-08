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
| `diag_window_discord.png` | Control: a normal window captures fine (harness sanity check) |
| `scene_current.png` | Sanity check that OBS screenshots work at all |

Measure with `powershell -File tools/image-stats.ps1 -Path evidence\*.png`.
