# JOYUAN Annotator - Windows One-Line Installer / Updater
# Usage: irm https://raw.githubusercontent.com/joyuan-coder/joyuan-annotator/main/scripts/install.ps1 | iex

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$Repo = "joyuan-coder/joyuan-annotator"
$PluginRoot = Join-Path $env:USERPROFILE ".gemini\config\plugins\joyuan-annotator"

Write-Host "==> Installing / updating JOYUAN Annotator from GitHub Releases..." -ForegroundColor Cyan

function Get-ProxyUrl {
    if (-not [string]::IsNullOrWhiteSpace($env:HTTPS_PROXY)) { return $env:HTTPS_PROXY.Trim() }
    if (-not [string]::IsNullOrWhiteSpace($env:ALL_PROXY))   { return $env:ALL_PROXY.Trim() }
    try {
        $ie = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
        if ($ie -and $ie.ProxyEnable -eq 1 -and -not [string]::IsNullOrWhiteSpace($ie.ProxyServer)) {
            $srv = "$($ie.ProxyServer)".Trim()
            if ($srv -match 'https=([^;]+)') { $srv = $Matches[1] }
            elseif ($srv -match '^([^;=]+)$') { $srv = $Matches[1] }
            if ($srv -and $srv -notmatch '^https?://') { $srv = "http://$srv" }
            if ($srv) { return $srv }
        }
    } catch {}
    return ""
}

$proxyUrl = Get-ProxyUrl
$reqParams = @{
    Uri        = "https://api.github.com/repos/$Repo/releases/latest"
    Headers    = @{ "User-Agent" = "joyuan-annotator-installer"; "Accept" = "application/vnd.github+json" }
    TimeoutSec = 15
}
if ($proxyUrl) { $reqParams.Proxy = $proxyUrl }

$rel = Invoke-RestMethod @reqParams
$tag = [string]$rel.tag_name
$asset = $rel.assets | Where-Object { $_.name -like "joyuan-annotator-*.zip" } | Select-Object -First 1
if (-not $asset) {
    throw "No release archive found on latest GitHub release ($tag)."
}

$tmpDir = Join-Path $env:TEMP ("joyuan_annotator_install_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
    $zipPath = Join-Path $tmpDir "release.zip"
    $dlParams = @{
        Uri        = $asset.browser_download_url
        OutFile    = $zipPath
        Headers    = @{ "User-Agent" = "joyuan-annotator-installer" }
        TimeoutSec = 60
    }
    if ($proxyUrl) { $dlParams.Proxy = $proxyUrl }
    Invoke-WebRequest @dlParams -UseBasicParsing

    Expand-Archive -Path $zipPath -DestinationPath $tmpDir -Force
    $srcPkg = Join-Path $tmpDir "joyuan-annotator"
    if (-not (Test-Path (Join-Path $srcPkg "plugin.json"))) {
        throw "Invalid archive layout: plugin.json missing."
    }

    New-Item -ItemType Directory -Path $PluginRoot -Force | Out-Null
    Copy-Item -Path (Join-Path $srcPkg "*") -Destination $PluginRoot -Recurse -Force
    $pycache = Join-Path $PluginRoot "dist\__pycache__"
    if (Test-Path $pycache) { Remove-Item $pycache -Recurse -Force -ErrorAction SilentlyContinue }

    Write-Host "[OK] JOYUAN Annotator $tag installed to: $PluginRoot" -ForegroundColor Green
    Write-Host "     (Your local config in ~/.gemini/plugin_data/joyuan-annotator/config.json is preserved.)" -ForegroundColor Gray
} finally {
    Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

$pyCmd = Get-Command python -CommandType Application -ErrorAction SilentlyContinue
if ($pyCmd) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    & $pyCmd.Source -c "import PIL" 2>$null
    $pilOk = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prev
    if (-not $pilOk) {
        Write-Host "[WARN] Python Pillow not found. Run: pip install pillow" -ForegroundColor Yellow
    }
} else {
    Write-Host "[WARN] Python 3.9+ with Pillow is required at runtime: pip install pillow" -ForegroundColor Yellow
}

Write-Host "Done! Restart Antigravity to load the updated plugin." -ForegroundColor Cyan
