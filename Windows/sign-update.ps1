param(
    [string]$Tag,
    [string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root 'build\toolchain'
$signer = Join-Path $tools 'tauri\node_modules\.bin\tauri.cmd'
$packageFile = Get-Item -LiteralPath (Join-Path $PSScriptRoot 'gen\package.json')
$configFile = Get-Item -LiteralPath (Join-Path $PSScriptRoot 'tauri.conf.json')
$package = [IO.File]::ReadAllText($packageFile.FullName) | ConvertFrom-Json
$config = [IO.File]::ReadAllText($configFile.FullName) | ConvertFrom-Json
& python.exe -X utf8 (Join-Path $root 'Scripts\release_code.py') --check-windows $packageFile.FullName
if ($LASTEXITCODE -ne 0) { throw 'Run Windows\build.ps1 for the selected Windows build before signing.' }
$code = $package.releaseCode
$label = $package.label
$version = $package.version
if (!$Tag) { $Tag = $package.tag }
if ($Tag -cne "windows-$label") { throw "Expected tag windows-$label." }
$baseUrl = 'https://github.com/HighsunYvY/SunPig-Markdown/releases/download/' + [Uri]::EscapeDataString($Tag)
$public = $config.plugins.updater.pubkey
if (!$public) { throw 'Missing Windows updater public key in tauri.conf.json.' }
$signerArgs = @('signer', 'sign', '--app-version', $version)
if (!(Test-Path -LiteralPath $signer -PathType Leaf)) {
    $signer = (Get-Command cargo.exe -ErrorAction Stop).Source
    $signerArgs = @('tauri') + $signerArgs
}

$build = Join-Path $root "build\windows\updates\$label"
$destination = Join-Path $root "build\distribution\$Tag\x86_64"
if (Test-Path -LiteralPath $destination) { throw "Release already prepared. Keeping $destination." }
$filename = "SunPig-Markdown-$label-windows-x64-setup.exe"
$installer = Get-Item -LiteralPath (Join-Path $build $filename)
if ($installer.LastWriteTimeUtc -lt $packageFile.LastWriteTimeUtc -or
    $installer.LastWriteTimeUtc -lt $configFile.LastWriteTimeUtc -or
    $installer.VersionInfo.ProductName -cne 'SunPig Markdown' -or
    $installer.VersionInfo.ProductVersion -cne $version) {
    throw "Expected a current SunPig Markdown $version installer. Run Windows\build.ps1 again."
}

# Catch a mismatched key ID or a CLI missing the required version field.
# The updater verifies the complete signature against its embedded key.
function Read-UpdateSignature([string]$Path) {
    $signature = [IO.File]::ReadAllText($Path).Trim()
    $lines = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signature)).Trim() -split '\r?\n'
    $key = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($public)).Trim() -split '\r?\n'
    $expected = [BitConverter]::ToString([Convert]::FromBase64String($key[1]), 2, 8)
    $actual = [BitConverter]::ToString([Convert]::FromBase64String($lines[1]), 2, 8)
    $fields = ($lines[2] -creplace '^trusted comment: ', '') -split '\t'
    if ($expected -cne $actual -or $lines.Count -ne 4 -or $fields -cnotcontains "version:$version") {
        throw "Unexpected updater key or signed version in $Path."
    }
    return $signature
}

function Invoke-UpdateSigner([string]$Path) {
    $saved = @{}
    foreach ($name in 'Path','TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PASSWORD','TAURI_SIGNING_PRIVATE_KEY_PATH') {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    $plain = $null
    try {
        if (Test-Path -LiteralPath "$tools\node\node.exe") { $env:Path = "$tools\node;$env:Path" }
        $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $null
        if ($null -eq $saved.TAURI_SIGNING_PRIVATE_KEY -and $null -eq $saved.TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
            try {
                if ($PSVersionTable.PSEdition -eq 'Desktop') { Add-Type -AssemblyName System.Security }
                else { Add-Type -AssemblyName System.Security.Cryptography.ProtectedData }
                $encrypted = [IO.File]::ReadAllBytes((Join-Path $root '.signing\windows.dpapi'))
                $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted, $null, 'CurrentUser')
                $credentials = [Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
                $env:TAURI_SIGNING_PRIVATE_KEY = $credentials.key
                $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $credentials.password
            } catch { throw 'Cannot load .signing\windows.dpapi for the current Windows user.' }
        }
        if (!$env:TAURI_SIGNING_PRIVATE_KEY -or $null -eq $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
            throw 'Supply both TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD.'
        }
        try {
            & $signer @signerArgs $Path *> $null
            if ($LASTEXITCODE -ne 0) { throw 'Signer failed.' }
        } catch { throw "Tauri could not sign $filename." }
    } finally {
        foreach ($name in $saved.Keys) {
            # PowerShell can coerce a null string into a defined empty variable.
            if ($null -eq $saved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
            else { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
        }
        if ($plain) { [Array]::Clear($plain, 0, $plain.Length) }
        $credentials = $null
    }
}

# Sign a fresh snapshot so an earlier .sig cannot satisfy a failed signing run.
$stageId = [Guid]::NewGuid().ToString('N')
$parent = Split-Path -Parent $destination
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$stage = (New-Item -ItemType Directory -Path (Join-Path $parent "sign-$stageId")).FullName
try {
    $path = Join-Path $stage $filename
    Copy-Item -LiteralPath $installer.FullName -Destination $path
    Invoke-UpdateSigner $path
    $manifest = [ordered]@{
        version = $version
        releaseCode = $code
        revision = $package.revision
        build = $package.build
        notes = $Notes
        pub_date = [DateTime]::UtcNow.ToString('o')
        platforms = [ordered]@{
            'windows-x86_64' = [ordered]@{
                url = "$baseUrl/$filename"
                signature = Read-UpdateSignature "$path.sig"
                size = (Get-Item -LiteralPath $path).Length
            }
        }
    } | ConvertTo-Json -Depth 5
    $manifestPath = Join-Path $stage 'latest.json'
    [IO.File]::WriteAllText($manifestPath, $manifest, [Text.UTF8Encoding]::new($false))
    # Freeze the exact signed copy with its signature and metadata. Rebuilding
    # the app must never replace a previously signed installer.
    [IO.Directory]::Move($stage, $destination)
    & python.exe -X utf8 (Join-Path $root 'Scripts\update_channels.py') --windows $destination
    if ($LASTEXITCODE -ne 0) { throw 'Check the Windows release files and update manifest before publishing.' }
    Write-Host "Signed Windows update for $Tag ($version): $destination"
    Write-Host "Publish this Windows release as Latest with latest.json for existing 26K7EA clients."
} finally {
    $temp = Get-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue
    if ($temp -and $temp.Parent.FullName -eq $parent -and $temp.Name -ceq "sign-$stageId" -and
        !($temp.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $temp.FullName -Recurse -Force
    }
}
