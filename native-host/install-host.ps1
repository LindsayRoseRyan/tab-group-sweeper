# Registers the Chrome MV3 Native Messaging Host (`com.roseos.tab_group_sweeper`) in HKCU (no Admin required).
# Automatically detects the unpacked extension ID from Chrome Preferences + path SHA-256 derivation.

param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

$HostName = "com.roseos.tab_group_sweeper"
$HostDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtDir = Split-Path -Parent $HostDir

function Get-ChromePathDerivedId([string]$PathStr) {
  $bytes = [System.Text.Encoding]::Unicode.GetBytes($PathStr)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $hash = $sha.ComputeHash($bytes)
  $chars = New-Object char[] 32
  for ($i = 0; $i -lt 16; $i++) {
    $b = $hash[$i]
    $chars[$i * 2] = [char]([int][char]'a' + (($b -shr 4) -band 0x0F))
    $chars[$i * 2 + 1] = [char]([int][char]'a' + ($b -band 0x0F))
  }
  return -join $chars
}

$AllowedIds = New-Object System.Collections.Generic.HashSet[string]

if ($ExtensionId -and $ExtensionId.Length -eq 32) {
  [void]$AllowedIds.Add($ExtensionId.ToLower())
}

# 1. Derive Chrome's standard unpacked extension IDs for C:\... and c:\...
$ResolvedExtPath = (Resolve-Path $ExtDir).Path.TrimEnd('\')
[void]$AllowedIds.Add((Get-ChromePathDerivedId $ResolvedExtPath))
if ($ResolvedExtPath.Length -gt 1 -and $ResolvedExtPath[1] -eq ':') {
  $LowerDrive = $ResolvedExtPath.Substring(0, 1).ToLower() + $ResolvedExtPath.Substring(1)
  $UpperDrive = $ResolvedExtPath.Substring(0, 1).ToUpper() + $ResolvedExtPath.Substring(1)
  [void]$AllowedIds.Add((Get-ChromePathDerivedId $LowerDrive))
  [void]$AllowedIds.Add((Get-ChromePathDerivedId $UpperDrive))
}

# 2. Scan Chrome Preferences / Secure Preferences across profiles in case extension is already loaded
$ChromeUserData = Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data"
if (Test-Path $ChromeUserData) {
  $PrefFiles = Get-ChildItem -Path $ChromeUserData -Directory | Where-Object {
    $_.Name -eq "Default" -or $_.Name -like "Profile *"
  } | ForEach-Object {
    @(
      (Join-Path $_.FullName "Preferences"),
      (Join-Path $_.FullName "Secure Preferences")
    )
  } | Where-Object { Test-Path $_ }

  foreach ($pf in $PrefFiles) {
    try {
      $json = Get-Content $pf -Raw -Encoding UTF8 | ConvertFrom-Json
      $settings = $json.extensions.settings
      if ($settings) {
        foreach ($prop in $settings.PSObject.Properties) {
          $extPath = [string]$prop.Value.path
          if ($extPath -and ($extPath -ieq $ResolvedExtPath -or $extPath -like "*tool-tab-groups*")) {
            [void]$AllowedIds.Add($prop.Name.ToLower())
          }
        }
      }
    } catch {
      # Ignore locked or partial JSON
    }
  }
}

# 3. Write host.cmd launcher pinning exact node.exe path
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$LauncherPath = Join-Path $HostDir "host.cmd"
$LauncherContent = "@echo off`r`n`"$NodeExe`" `"%~dp0host.js`" %*`r`n"
[System.IO.File]::WriteAllText($LauncherPath, $LauncherContent, [System.Text.Encoding]::ASCII)

# 4. Write Native Messaging Host manifest JSON
$Origins = @($AllowedIds) | Sort-Object | ForEach-Object { "chrome-extension://$_/" }
$ManifestPath = Join-Path $HostDir "$HostName.json"
$ManifestObj = [ordered]@{
  name = $HostName
  description = "Tab Group Sweeper Native LevelDB Companion Host"
  path = $LauncherPath
  type = "stdio"
  allowed_origins = $Origins
}
$ManifestJson = $ManifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($ManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

# 5. Register under HKCU (current user, zero elevation required)
$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
if (-not (Test-Path $RegPath)) {
  New-Item -Path $RegPath -Force | Out-Null
}
Set-ItemProperty -Path $RegPath -Name "(Default)" -Value $ManifestPath

Write-Host "Registered Native Messaging Host: $HostName"
Write-Host "Manifest: $ManifestPath"
Write-Host "Allowed Origins:"
foreach ($o in $Origins) {
  Write-Host "  - $o"
}
