# Objective check that a captured PNG is real content and not a black frame.
param([Parameter(Mandatory=$true)][string[]]$Path)
Add-Type -AssemblyName System.Drawing

foreach ($p in $Path) {
  if (-not (Test-Path $p)) { "{0,-42} MISSING" -f (Split-Path $p -Leaf); continue }
  $bmp = [System.Drawing.Bitmap]::FromFile((Resolve-Path $p))
  $w = $bmp.Width; $h = $bmp.Height
  $sumR = 0.0; $sumG = 0.0; $sumB = 0.0; $n = 0
  $colors = New-Object 'System.Collections.Generic.HashSet[int]'
  $stepX = [Math]::Max(1, [int]($w / 160)); $stepY = [Math]::Max(1, [int]($h / 90))
  for ($y = 0; $y -lt $h; $y += $stepY) {
    for ($x = 0; $x -lt $w; $x += $stepX) {
      $c = $bmp.GetPixel($x, $y)
      $sumR += $c.R; $sumG += $c.G; $sumB += $c.B; $n++
      [void]$colors.Add(($c.R -shl 16) -bor ($c.G -shl 8) -bor $c.B)
    }
  }
  $bmp.Dispose()
  $meanR = [int]($sumR / $n); $meanG = [int]($sumG / $n); $meanB = [int]($sumB / $n)
  $verdict = if ($colors.Count -le 2 -and $meanR -lt 8 -and $meanG -lt 8 -and $meanB -lt 8) { 'BLACK / EMPTY' }
             elseif ($colors.Count -le 3) { 'flat colour' }
             else { 'REAL CONTENT' }
  "{0,-30} {1}x{2}  mean=({3},{4},{5})  distinctColors={6}  -> {7}" -f (Split-Path $p -Leaf), $w, $h, $meanR, $meanG, $meanB, $colors.Count, $verdict
}
