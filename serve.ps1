# Мінімальний статичний сервер для локальної розробки (без Node/Python).
# Запуск: powershell -ExecutionPolicy Bypass -File serve.ps1 [-Port 8080]
param([int]$Port = 8080)

$root = $PSScriptRoot
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'
  '.json' = 'application/json'; '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.ico' = 'image/x-icon'
}
$listener = [System.Net.HttpListener]::new()
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Serving $root at http://localhost:$Port/"

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
  $file = [IO.Path]::GetFullPath((Join-Path $root $path))
  $res = $ctx.Response
  $res.Headers.Add('Cache-Control', 'no-store')
  # як на GitHub Pages: /debug -> /debug/, /debug/ -> /debug/index.html
  if ($file.StartsWith($root) -and (Test-Path $file -PathType Container)) {
    if (-not $ctx.Request.Url.AbsolutePath.EndsWith('/')) {
      $res.Redirect($ctx.Request.Url.AbsolutePath + '/'); $res.Close(); continue
    }
    $file = Join-Path $file 'index.html'
  }
  if (-not ($file.StartsWith($root) -and (Test-Path $file -PathType Leaf))) {
    $res.StatusCode = 404
    $file = Join-Path $root '404.html'
  }
  if (Test-Path $file -PathType Leaf) {
    $bytes = [IO.File]::ReadAllBytes($file)
    $ext = [IO.Path]::GetExtension($file).ToLower()
    $res.ContentType = if ($types[$ext]) { $types[$ext] } else { 'application/octet-stream' }
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
  }
  $res.Close()
}
