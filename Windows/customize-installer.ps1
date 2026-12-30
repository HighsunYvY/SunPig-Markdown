param(
    [Parameter(Mandatory = $true)][string]$Installer,
    [string]$WorkDirectory = (Join-Path $PSScriptRoot 'target\sunpig-setup')
)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'target\release\nsis\x64'
$tools = Join-Path $PSScriptRoot 'target\.tauri'
$compiler = Get-ChildItem -LiteralPath $tools -Directory -Filter 'nsis-*' |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'makensis.exe') } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$compiler) { throw 'Tauri did not install the local NSIS compiler.' }

# The Unicode NSIS host is 32-bit even when it installs the x64 application.
function Build-InstallerUI {
    $vc = $env:VCToolsInstallDir
    if (!$vc) {
        $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
        $vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if (!$vs) { throw 'Install the Visual Studio C++ x86/x64 build tools.' }
        $toolsVersion = [IO.File]::ReadAllText("$vs\VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt").Trim()
        $vc = "$vs\VC\Tools\MSVC\$toolsVersion"
    }
    $bin = Join-Path $vc 'bin\Hostx64\x86'
    $sdk = $env:WindowsSdkDir
    if (!$sdk) { $sdk = Get-ItemPropertyValue 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -Name KitsRoot10 }
    $sdkVersion = ([string]$env:WindowsSDKVersion).TrimEnd('\')
    if (!$sdkVersion) {
        $sdkVersion = Get-ChildItem -LiteralPath "$sdk\Lib" -Directory |
            Where-Object { Test-Path -LiteralPath "$($_.FullName)\um\x86\kernel32.lib" } |
            Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1 -ExpandProperty Name
    }
    if (!$sdkVersion -or !(Test-Path -LiteralPath "$bin\cl.exe")) { throw 'Missing the x86 Windows SDK or MSVC compiler.' }
    $include = "$sdk\Include\$sdkVersion"
    $lib = "$sdk\Lib\$sdkVersion"
    $oldPath, $oldLib, $oldInclude = $env:Path, $env:LIB, $env:INCLUDE
    try {
        $env:Path = "$bin;$vc\bin\Hostx64\x64;$oldPath"
        $env:LIB = "$vc\lib\x86;$lib\um\x86;$lib\ucrt\x86"
        $env:INCLUDE = "$vc\include;$include\ucrt;$include\shared;$include\um;$include\winrt"
        $flags = @('/nologo', '/std:c++17', '/MT', '/O1', '/LD', '/utf-8', '/EHsc', '/DUNICODE', '/D_UNICODE',
                   "/I$($compiler.FullName)\Examples\Plugin", '/FeSunPigUI.dll', "$PSScriptRoot\installer-ui.cpp")
        & "$bin\cl.exe" @flags
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath 'SunPigUI.dll' -PathType Leaf)) {
            throw "Could not build SunPigUI.dll ($LASTEXITCODE)."
        }
    } finally {
        $env:Path, $env:LIB, $env:INCLUDE = $oldPath, $oldLib, $oldInclude
    }
}

$workRoot = (New-Item -ItemType Directory -Path $WorkDirectory -Force).FullName
$stageId = [Guid]::NewGuid().ToString('N')
$stage = (New-Item -ItemType Directory -Path (Join-Path $workRoot $stageId)).FullName
try {
Get-ChildItem -LiteralPath $source -File | Where-Object {
    $_.Extension -in '.nsi', '.nsh' -and $_.Name -notin 'process.nsh', 'utils.nsh'
} |
    Copy-Item -Destination $stage
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'installer-ui.nsh') -Destination $stage
$runtimeFile = Join-Path $stage 'webview2.nsh'
$runtime = [IO.File]::ReadAllText($runtimeFile)
$abort = 'Abort "$(webview2AbortError)"'
if ([regex]::Matches($runtime, [regex]::Escape($abort)).Count -ne 2) { throw 'Unexpected WebView2 error handlers.' }
$runtime = $runtime.Replace($abort, '!insertmacro SPFail "$(webview2AbortError)" 2')
[IO.File]::WriteAllText($runtimeFile, $runtime, [Text.UTF8Encoding]::new($true))
$scriptFile = Join-Path $stage 'installer.nsi'
$scriptText = [IO.File]::ReadAllText($scriptFile).Replace("`r`n", "`n")
# Keep the numeric version for Windows and the updater. Only the UI uses the release code.
$package = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'gen\package.json')) | ConvertFrom-Json
$releaseCode = [string]$package.label
$version = [regex]::Match($scriptText, '(?m)^!define VERSION "([0-9]+\.[0-9]+\.[0-9]+)"$').Groups[1].Value
if (!$version -or $version -cne $package.version -or $releaseCode -cnotmatch '\A[0-9]{2}[A-Z][0-9A-F]{3}(-r[1-9][0-9]*)?\z') {
    throw 'Invalid release code or version mismatch between gen/package.json and the NSIS template.'
}
# Tauri restores the unbundled executable after generating its NSIS installer.
# Give only the staged application the NSIS marker read by bundle_type().
$binary = [regex]::Match($scriptText, '(?m)^!define MAINBINARYSRCPATH "([^"]+)"').Groups[1].Value
if (!$binary -or !(Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'Cannot locate the application binary.' }
$stagedBinary = Join-Path $stage (Split-Path -Leaf $binary)
@"
from pathlib import Path
import sys
data = Path(sys.argv[1]).read_bytes()
marker = b"__TAURI_BUNDLE_TYPE_VAR_UNK"
if data.count(marker) != 1:
    raise SystemExit("Unexpected Tauri bundle marker")
Path(sys.argv[2]).write_bytes(data.replace(marker, b"__TAURI_BUNDLE_TYPE_VAR_NSS"))
"@ | python.exe -X utf8 - $binary $stagedBinary
if ($LASTEXITCODE) { throw 'Could not prepare the NSIS application binary.' }
$scriptText = $scriptText.Replace('!define MAINBINARYSRCPATH "' + $binary + '"', '!define MAINBINARYSRCPATH "' + $stagedBinary + '"')
$plugin = [regex]::Match($scriptText, '(?m)^!addplugindir "([^"]+\\x86-unicode)"').Groups[1].Value
if (!$plugin -or !(Test-Path -LiteralPath (Join-Path $plugin 'nsis_tauri_utils.dll'))) {
    throw 'Cannot locate the Tauri NSIS utilities.'
}
$pluginLine = '!addplugindir "' + $plugin + '"'
$scriptText = $scriptText.Replace($pluginLine, $pluginLine + "`n" + '!addplugindir /x86-unicode "' + $stage + '"')

# Keep Tauri's file list and runtime prerequisites. Reject unrecognized templates.
function Replace-SetupSection([string]$Start, [string]$End, [string]$Body) {
    $a = $script:scriptText.IndexOf($Start, [StringComparison]::Ordinal)
    $b = if ($a -ge 0) { $script:scriptText.IndexOf($End, $a + $Start.Length, [StringComparison]::Ordinal) } else { -1 }
    if ($a -lt 0 -or $b -lt 0) { throw "Unexpected Tauri installer section $Start" }
    $script:scriptText = $script:scriptText.Substring(0, $a) + $Body + "`n" + $script:scriptText.Substring($b)
}
Replace-SetupSection '; Installer pages, must be ordered' ';Languages' @"
!define SP_RELEASE_CODE "$releaseCode"
!include "installer-ui.nsh"
"@
$initEnd = "FunctionEnd`n`n; Sections run in the order"
if (!$scriptText.Contains($initEnd)) { throw 'Cannot find Tauri initialization.' }
$scriptText = $scriptText.Replace($initEnd, "  Call SPInitialize`n" + $initEnd)
$installStart = "Section Install`n  SetOutPath `$INSTDIR"
if (!$scriptText.Contains($installStart)) { throw 'Cannot locate the installation folder setup.' }
$scriptText = $scriptText.Replace($installStart, "Section Install`n  Call SPCheckInstallFolder`n  SetOutPath `$INSTDIR")
Replace-SetupSection '  ; Create start menu shortcut' '  ; Auto close this page' '  !insertmacro SPApplyOptions'
Replace-SetupSection '  ; Delete app data without user interaction' 'FunctionEnd' ''
Replace-SetupSection '  ; Delete app data if the checkbox' '  !ifmacrodef NSIS_HOOK_POSTUNINSTALL' '  DeleteRegValue HKCU "${MANUPRODUCTKEY}" "SetupOpenWith"'
$busy = '!insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"'
if ([regex]::Matches($scriptText, [regex]::Escape($busy)).Count -ne 2) { throw 'Unexpected process guard count.' }
$scriptText = $scriptText.Replace($busy, '!insertmacro SPWaitForExit')
$scriptText = $scriptText.Replace('!include "process.nsh"', '')
$scriptText = $scriptText.Replace('${StrCase}', '').Replace('${StrLoc}', '')
$scriptText = $scriptText.Replace($source + '\', $stage + '\')
foreach ($expected in @('Call RestorePreviousInstallLocation', '${GetOptions} $InstallerArgs "/R" $LaunchArgs',
                         '${GetOptions} $InstallerArgs "/ARGS" $LaunchArgs',
                         'nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$LaunchArgs"')) {
    if (!$scriptText.Contains($expected)) { throw "Missing updater behavior $expected" }
}
if ($scriptText -match 'RmShutdown|DeleteAppDataCheckbox|APP_ASSOCIATE|APP_UNASSOCIATE' -or
    !$scriptText.Contains('!define INSTALLMODE "currentUser"') -or
    !$scriptText.Contains('!define OUTFILE "nsis-output.exe"')) { throw 'Unsupported NSIS template.' }
[IO.File]::WriteAllText($scriptFile, $scriptText, [Text.UTF8Encoding]::new($true))
Push-Location -LiteralPath $stage
try {
    Build-InstallerUI
    & (Join-Path $compiler.FullName 'makensis.exe') /V2 "/DADDITIONALPLUGINSPATH=$plugin" $scriptFile
    if ($LASTEXITCODE -ne 0) { throw "makensis failed ($LASTEXITCODE)" }
    $result = Get-Item -LiteralPath (Join-Path $stage 'nsis-output.exe')
    if ($result.Length -lt 1024) { throw 'NSIS output is incomplete.' }
} finally { Pop-Location }
Copy-Item -LiteralPath $result.FullName -Destination $Installer -Force
} finally {
    $temp = Get-Item -LiteralPath $stage -Force
    if ($temp.PSIsContainer -and $temp.Parent.FullName -eq $workRoot -and $temp.Name -ceq $stageId -and
        !($temp.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $temp.FullName -Recurse -Force
    }
}
