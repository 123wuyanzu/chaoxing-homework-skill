# Chaoxing homework helper: emulator screenshot / tap / text input.
# Usage (each PowerShell call is a fresh process, re-assign $a every time):
#   $a = "C:\Users\32158\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.user_skills\学习通作业\scripts\adb_cap.ps1"
#   & $a -Action cap -Out "E:\report\01.png"
#   & $a -Action tap -X 800 -Y 862
#   & $a -Action text -Text "Abcd1234Efgh5678"
#   & $a -Action size
param(
    [Parameter(Mandatory = $true)][ValidateSet('cap', 'tap', 'text', 'size', 'devices')][string]$Action,
    [string]$Out,       # output path for cap
    [int]$X,            # tap X (device pixels, not normalized)
    [int]$Y,            # tap Y (device pixels, not normalized)
    [string]$Text,      # text to input
    [string]$Adb = 'E:\leidian\LDPlayer\adb.exe'
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Adb)) { Write-Error "adb not found: $Adb (override with -Adb)"; exit 1 }

switch ($Action) {
    'cap' {
        if (-not $Out) { Write-Error 'Action=cap requires -Out'; exit 1 }
        & $Adb exec-out screencap -p > $Out
        if (Test-Path -LiteralPath $Out) {
            $sz = (Get-Item -LiteralPath $Out).Length
            Write-Output "saved: $Out ($sz bytes)"
        } else {
            Write-Error "screencap failed, no file at $Out"; exit 1
        }
    }
    'tap' {
        if ($X -le 0 -or $Y -le 0) { Write-Error 'Action=tap requires -X -Y (device pixels)'; exit 1 }
        & $Adb shell input tap $X $Y
    }
    'text' {
        if (-not $Text) { Write-Error 'Action=text requires -Text'; exit 1 }
        & $Adb shell input text $Text
    }
    'size' {
        & $Adb shell wm size
    }
    'devices' {
        & $Adb devices
    }
}
