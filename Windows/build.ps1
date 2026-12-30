param(
    [switch]$ReuseWebDependencies,
    [string]$LayoutDirectory
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Layout = Join-Path $PSScriptRoot 'gen\layout'
$WorkerName = 'SunPigLayout.exe'
$savedEnvironment = @{}
foreach ($name in 'Path','CARGO_HOME','RUSTUP_HOME','npm_config_cache','ASTRO_TELEMETRY_DISABLED','SDKROOT') {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
$env:ASTRO_TELEMETRY_DISABLED = '1'
$Tools = Join-Path $Root 'build\toolchain'
if (Test-Path -LiteralPath "$Tools\node\node.exe") {
    $env:Path = "$Tools\node;$env:Path"
    $env:npm_config_cache = "$Tools\npm-cache"
}
if (Test-Path -LiteralPath "$Tools\rust\cargo\bin\cargo.exe") {
    $env:CARGO_HOME = "$Tools\rust\cargo"
    $env:RUSTUP_HOME = "$Tools\rust\rustup"
    $env:Path = "$env:CARGO_HOME\bin;$env:Path"
}
$swift = "$Tools\swift\LocalApp\Programs\Swift"
if (Test-Path -LiteralPath "$swift\Toolchains") {
    $compiler = Get-ChildItem -Path "$swift\Toolchains\*\usr\bin\swiftc.exe" |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($compiler) {
        $toolVersion = $compiler.Directory.Parent.Parent.Name.Split('+')[0]
        $sdk = "$swift\Platforms\$toolVersion\Windows.platform\Developer\SDKs\Windows.sdk"
        if (Test-Path -LiteralPath $sdk) {
            $env:SDKROOT = $sdk
            $env:Path = "$($compiler.DirectoryName);$Tools\swift;$env:Path"
        }
    }
}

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

# Keep stale runtime DLLs out of the installer's gen/layout wildcard.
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

Push-Location (Join-Path $Root 'Web')
try {
    if (!$ReuseWebDependencies) {
        Invoke-BuildCommand 'npm.cmd' @('ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline')
    } elseif (!(Test-Path -LiteralPath 'node_modules\.bin\astro.cmd')) {
        throw 'Web dependencies missing. Run the build without -ReuseWebDependencies.'
    }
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
    Copy-Item -LiteralPath (Join-Path $Root 'LICENSE') -Destination 'gen\LICENSE' -Force
    $release = Get-Content -Raw -LiteralPath 'gen\package.json' | ConvertFrom-Json
    $label = $release.label
    if ($label -cnotmatch '\A[0-9]{2}[A-Z][0-9A-F]{3}(-r[1-9][0-9]*)?\z') { throw 'Invalid Windows release label.' }
    $localTauri = Join-Path $Tools 'tauri\node_modules\.bin\tauri.cmd'
    $arguments = @('build', '--ci', '--bundles', 'nsis', '--', '--locked')
    if (Test-Path -LiteralPath $localTauri -PathType Leaf) {
        Invoke-BuildCommand $localTauri $arguments
    } else {
        Invoke-BuildCommand 'cargo' (@('tauri') + $arguments)
    }
    $output = Join-Path $Root "build\windows\updates\$label"
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    $installer = Join-Path $output "SunPig-Markdown-$label-windows-x64-setup.exe"
    & "$PSScriptRoot\customize-installer.ps1" -Installer $installer
    Write-Host "Installer: $installer"
} finally {
    $env:CARGO_TARGET_DIR = $previousTarget
    Pop-Location
}
} finally {
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}
