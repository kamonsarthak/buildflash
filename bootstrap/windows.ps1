$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot -Parent
$cache = if ($env:BUILDFLASH_HOME) { $env:BUILDFLASH_HOME } else { Join-Path $HOME '.buildflash' }
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($arch) {
  'AMD64' { $platform = 'win-x64'; $digest = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f' }
  'ARM64' { $platform = 'win-arm64'; $digest = 'b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14' }
  default { throw "No buildflash launcher runtime is available for $arch." }
}
$name = "node-v24.22.3-$platform"
$base = Join-Path $cache 'launcher'
$destination = Join-Path $base $name
$node = Join-Path $destination 'node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf)) {
  [IO.Directory]::CreateDirectory($base) | Out-Null
  $stage = Join-Path $base ([Guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($stage) | Out-Null
  try {
    Write-Host 'Preparing the private Buildflash runtime...'
    $archive = Join-Path $stage 'node.zip'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -Uri "https://nodejs.org/dist/v24.22.3/$name.zip" -OutFile $archive
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) { throw 'Launcher download checksum mismatch.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
    try { [IO.Directory]::Move((Join-Path $stage $name), $destination) }
    catch { if (!(Test-Path -LiteralPath $node -PathType Leaf)) { throw } }
  } finally { Remove-Item -LiteralPath $stage -Force -Recurse -ErrorAction SilentlyContinue }
}
& $node (Join-Path $root 'bin\bflash.js') @args
exit $LASTEXITCODE
