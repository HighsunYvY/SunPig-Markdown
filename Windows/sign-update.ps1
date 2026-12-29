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
$history = [IO.File]::ReadAllText((Join-Path $root 'Resources\ReleaseCodes.json')) | ConvertFrom-Json
$latest = $history.PSObject.Properties | Sort-Object { [int]$_.Value } -Descending | Select-Object -First 1
$code = $package.releaseCode
$version = $package.version
if ($code -cnotmatch '\A[0-9]{2}[A-Z][0-9A-F]{3}\z' -or $code -cne $latest.Name -or
    $version -cne ('{0}.{1}.0' -f [int]$code.Substring(0,2), $latest.Value)) {
    throw 'The generated package does not match the latest release. Run Windows\build.ps1 again.'
}
if (!$Tag) { $Tag = "windows-$code" }
$baseUrl = 'https://github.com/HighsunYvY/SunPig-Markdown/releases/download/' + [Uri]::EscapeDataString($Tag)
$public = $config.plugins.updater.pubkey
if (!$public) { throw 'Missing Windows updater public key in tauri.conf.json.' }
$signerArgs = @('signer', 'sign', '--app-version', $version)
if (!(Test-Path -LiteralPath $signer -PathType Leaf)) {
    $signer = (Get-Command cargo.exe -ErrorAction Stop).Source
    $signerArgs = @('tauri') + $signerArgs
}

$destination = Join-Path $root "build\windows\updates\$code"
$filename = "SunPig-Markdown-$code-windows-x64-setup.exe"
$installer = Get-Item -LiteralPath (Join-Path $destination $filename)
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
$stage = (New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot "target\sign-$stageId")).FullName
try {
    $path = Join-Path $stage $filename
    Copy-Item -LiteralPath $installer.FullName -Destination $path
    Invoke-UpdateSigner $path
    $manifest = [ordered]@{
        version = $version
        releaseCode = $code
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
    Move-Item -LiteralPath "$path.sig", $manifestPath -Destination $destination -Force
    Write-Host "Signed Windows update for $code ($version): $destination"
} finally {
    $temp = Get-Item -LiteralPath $stage -Force
    if ($temp.Parent.FullName -eq (Join-Path $PSScriptRoot 'target') -and $temp.Name -ceq "sign-$stageId" -and
        !($temp.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $temp.FullName -Recurse -Force
    }
}
