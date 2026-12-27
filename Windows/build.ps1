param(
    [switch]$Installer,
    [string]$LayoutDirectory
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Output = Join-Path $Root 'build\windows'
$Layout = Join-Path $PSScriptRoot 'gen\layout'
$WorkerName = 'SunPigLayout.exe'
$env:ASTRO_TELEMETRY_DISABLED = '1'

function Invoke-BuildCommand([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed ($LASTEXITCODE)" }
}

# Resolve the transitive Swift runtime imports of the private worker using
# the MSVC tools. Leave Windows system libraries to the operating system.
function Copy-LayoutRuntime([string]$Worker, [string]$PrivateDirectory) {
    $destination = Split-Path -Parent $Worker
    if ($PrivateDirectory) {
        # A prebuilt release can also ship dynamically loaded libraries.
        # Keep its own runtime separate from any developer Swift installation.
        Get-ChildItem -LiteralPath $PrivateDirectory -File -Filter '*.dll' |
            Copy-Item -Destination $destination -Force
        if (!(Get-Command dumpbin.exe -ErrorAction SilentlyContinue)) { return }
        $roots = @($destination)
    } else {
        $targetInfo = & swiftc.exe -print-target-info
        if ($LASTEXITCODE -ne 0) { throw 'Cannot locate the Swift runtime.' }
        $info = ($targetInfo -join [Environment]::NewLine) | ConvertFrom-Json
        $roots = @($info.paths.runtimeLibraryPaths)
        $roots += Split-Path -Parent (Get-Command swiftc.exe).Source
        foreach ($entry in ($env:Path -split ';')) {
            $dir = $entry.Trim().Trim('"')
            if ($dir -and (Test-Path -LiteralPath (Join-Path $dir 'swiftCore.dll') -PathType Leaf)) {
                $roots += $dir
            }
        }
        $roots = @($roots | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique)
    }
    $pending = [Collections.Generic.Queue[string]]::new()
    $pending.Enqueue($Worker)
    $seen = @{}
    while ($pending.Count -gt 0) {
        $binary = $pending.Dequeue()
        $lines = & dumpbin.exe /nologo /dependents $binary
        if ($LASTEXITCODE -ne 0) { throw "Cannot inspect Swift dependencies of $binary." }
        foreach ($line in $lines) {
            if ($line -notmatch '^\s*([^\\/:]+?\.dll)\s*$') { continue }
            $file = $Matches[1].Trim()
            if ($seen.ContainsKey($file)) { continue }
            $seen[$file] = $true
            $found = $false
            foreach ($dir in $roots) {
                $source = Join-Path $dir $file
                if (Test-Path -LiteralPath $source -PathType Leaf) {
                    if (!$PrivateDirectory) { Copy-Item -LiteralPath $source -Destination $destination -Force }
                    $pending.Enqueue($source)
                    $found = $true
                    break
                }
            }
            if (!$found -and $file -match '^(lib)?(_?swift|_?Foundation|dispatch|BlocksRuntime|icudt|icuuc|icuin)') {
                throw "Missing Swift runtime library $file required by $binary."
            }
        }
    }
}

# Only the worker and its current DLL set belong in either distribution.
function Publish-LayoutFiles([string]$Source, [string]$Destination) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    Get-ChildItem -LiteralPath $Destination -File -Filter '*.dll' | ForEach-Object {
        if (!(Test-Path -LiteralPath (Join-Path $Source $_.Name) -PathType Leaf)) {
            Remove-Item -LiteralPath $_.FullName -Force
        }
    }
    Get-ChildItem -LiteralPath $Source -File -Filter '*.dll' | Copy-Item -Destination $Destination -Force
    Copy-Item -LiteralPath (Join-Path $Source $WorkerName) -Destination (Join-Path $Destination $WorkerName) -Force
}

$BundledLayout = Join-Path $PSScriptRoot 'prebuilt\layout'
if (!$LayoutDirectory -and (Test-Path -LiteralPath (Join-Path $BundledLayout $WorkerName) -PathType Leaf)) {
    $LayoutDirectory = $BundledLayout
}
if ($LayoutDirectory) {
    $LayoutDirectory = (Resolve-Path -LiteralPath $LayoutDirectory).Path
    if (!(Test-Path -LiteralPath (Join-Path $LayoutDirectory $WorkerName) -PathType Leaf)) {
        throw "Missing $WorkerName in $LayoutDirectory."
    }
} elseif (!(Test-Path -LiteralPath (Join-Path $Root 'App\LayoutEngine') -PathType Container) -or
          !(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'solver\main.swift') -PathType Leaf)) {
    throw "Check out App\LayoutEngine and Windows\solver from the same revision or supply -LayoutDirectory with $WorkerName and its DLLs."
}
$Stage = Join-Path $PSScriptRoot ('gen\worker-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Stage -Force | Out-Null
try {
    $Worker = Join-Path $Stage $WorkerName
    if ($LayoutDirectory) {
        Copy-Item -LiteralPath (Join-Path $LayoutDirectory $WorkerName) -Destination $Worker
    } else {
        $Engine = @(Get-ChildItem -LiteralPath (Join-Path $Root 'App\LayoutEngine') -Recurse -File -Filter '*.swift' |
            Sort-Object FullName | ForEach-Object { $_.FullName })
        Invoke-BuildCommand 'swiftc.exe' (@('-O', '-swift-version', '5', '-module-name', 'SunPigLayout',
            (Join-Path $PSScriptRoot 'solver\main.swift'), '-o', $Worker) + $Engine)
    }
    Copy-LayoutRuntime $Worker $LayoutDirectory
    Publish-LayoutFiles $Stage $Layout
} finally { Remove-Item -LiteralPath $Stage -Recurse -Force }

New-Item -ItemType Directory -Path $Output -Force | Out-Null
Push-Location (Join-Path $Root 'Web')
try {
    Invoke-BuildCommand 'npm.cmd' @('ci', '--ignore-scripts', '--no-audit', '--no-fund')
    Invoke-BuildCommand 'npm.cmd' @('run', 'check')
    Invoke-BuildCommand '.\node_modules\.bin\astro.cmd' @('build', '--config', 'astro.windows.config.mjs')
    $notices = Join-Path $PSScriptRoot 'gen\ThirdPartyNotices.txt'
    $previousEncoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        node.exe ..\Scripts\notices.mjs | Set-Content -Encoding UTF8 -LiteralPath $notices
        if ($LASTEXITCODE -ne 0) { throw 'Third-party notices could not be collected.' }
    } finally { [Console]::OutputEncoding = $previousEncoding }
    if ($LayoutDirectory) {
        $license = Join-Path $LayoutDirectory 'Swift-LICENSE.txt'
        if (Test-Path -LiteralPath $license -PathType Leaf) {
            Add-Content -LiteralPath $notices -Encoding UTF8 -Value ("`nSwift runtime`n" + (Get-Content -Raw -Encoding UTF8 -LiteralPath $license))
        }
    }
} finally { Pop-Location }

Push-Location $PSScriptRoot
$previousTarget = $env:CARGO_TARGET_DIR
try {
    $env:CARGO_TARGET_DIR = Join-Path $PSScriptRoot 'target'
    Invoke-BuildCommand 'python.exe' @('-X', 'utf8', '..\Scripts\package_codex.py', '--output', 'gen\SunPigCodex')
    if ($Installer) {
        Invoke-BuildCommand 'cargo' @('tauri', 'build', '--bundles', 'nsis')
        $version = (Get-Content -Raw -LiteralPath 'gen\package.json' | ConvertFrom-Json).version
        $installers = Get-ChildItem -LiteralPath 'target\release\bundle\nsis' -File -Filter "*_${version}_*.exe"
        if (!$installers) { throw "Cannot find the NSIS bundle for $version." }
        $installers | Copy-Item -Destination $Output -Force
    } else {
        Invoke-BuildCommand 'cargo' @('build', '--release', '--locked')
    }
    Copy-Item 'target\release\sunpig-markdown.exe' (Join-Path $Output 'SunPig Markdown.exe')
    Copy-Item 'gen\ThirdPartyNotices.txt' $Output -Force
    Copy-Item -LiteralPath 'gen\SunPigCodex' -Destination $Output -Recurse -Force
    Publish-LayoutFiles $Layout (Join-Path $Output 'layout')
} finally {
    $env:CARGO_TARGET_DIR = $previousTarget
    Pop-Location
}
