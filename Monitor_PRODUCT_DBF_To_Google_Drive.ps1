# ============================================================================
# ScanCount Hidden PowerShell Watcher for MicroBiz product.dbf -> Google Drive
# Source:      "C:\Program Files (x86)\Microbiz\Business\product.dbf"
# Destination: "G:\My Drive\product.dbf"
#
# How it works:
#   - Automatically relaunches itself detached with -WindowStyle Hidden so
#     there is NO console window and NO taskbar icon.
#   - Monitors "product.dbf" every 5 seconds using shared-read MD5 hashing
#     (FileShare.ReadWrite) so it never locks or interferes with MicroBiz POS.
#   - Whenever "product.dbf" changes (even a 1-byte in-place quantity edit),
#     copies ONLY "product.dbf" to Google Drive.
#   - Logs activity to "$env:TEMP\ScanCount_ProductDBF_Sync.log".
# ============================================================================
param(
    [switch]$HiddenChild,
    [switch]$Once
)

# 1. Relaunch detached & completely hidden if not already in the hidden background process
if (-not $HiddenChild -and -not $Once) {
    $scriptPath = $MyInvocation.MyCommand.Definition
    if ($scriptPath -and (Test-Path -LiteralPath $scriptPath)) {
        Start-Process -FilePath "powershell.exe" `
            -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -HiddenChild" `
            -WindowStyle Hidden
        exit
    }
}

# Also hide console window via Win32 API as a fallback
try {
    $win32 = Add-Type -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
'@ -Name "Win32HideConsole" -Namespace "ScanCount" -PassThru -ErrorAction SilentlyContinue
    $consolePtr = $win32::GetConsoleWindow()
    if ($consolePtr -ne [IntPtr]::Zero) {
        [void]$win32::ShowWindow($consolePtr, 0) # 0 = SW_HIDE
    }
} catch {}

# 2. Prevent duplicate background watcher instances via a named Mutex
$mutexName = "Global\ScanCount_ProductDBF_HiddenWatcher"
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)
if (-not $createdNew -and -not $Once) {
    exit
}

$PosFilePath = "C:\Program Files (x86)\Microbiz\Business\product.dbf"
$SyncDir     = "G:\My Drive"
$PollSeconds = 5
$LogFile     = Join-Path $env:TEMP "ScanCount_ProductDBF_Sync.log"

function Write-SyncLog([string]$Message) {
    try {
        $stamp = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        Add-Content -LiteralPath $LogFile -Value "[$stamp] $Message" -Encoding UTF8 -ErrorAction SilentlyContinue
    } catch {}
}

function Resolve-GoogleDriveFolder([string]$PreferredDir) {
    $candidates = @(
        $PreferredDir,
        "G:\My Drive",
        (Join-Path $env:USERPROFILE "My Drive"),
        (Join-Path $env:USERPROFILE "Google Drive\My Drive"),
        (Join-Path $env:USERPROFILE "Google Drive")
    )
    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path -LiteralPath $dir)) {
            return $dir
        }
    }
    return $PreferredDir
}

function Get-SharedFileHash([string]$FilePath) {
    $stream = $null
    $md5 = $null
    try {
        # Open with FileShare.ReadWrite + Delete so MicroBiz POS is never blocked
        $stream = [System.IO.File]::Open(
            $FilePath,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
        )
        $md5 = [System.Security.Cryptography.MD5]::Create()
        $hashBytes = $md5.ComputeHash($stream)
        return [System.BitConverter]::ToString($hashBytes).Replace("-", "")
    } catch {
        return $null
    } finally {
        if ($md5) { $md5.Dispose() }
        if ($stream) { $stream.Dispose() }
    }
}

function Copy-PosFileToGoogleDrive([string]$SourceFile, [string]$TargetFolder) {
    try {
        if (-not (Test-Path -LiteralPath $TargetFolder)) {
            New-Item -ItemType Directory -Path $TargetFolder -Force | Out-Null
        }
        $fileName = [System.IO.Path]::GetFileName($SourceFile)
        $sourceDir = [System.IO.Path]::GetDirectoryName($SourceFile)
        $destFile = Join-Path $TargetFolder $fileName

        if (Test-Path -LiteralPath $destFile) {
            attrib.exe -R -H -S "$destFile" 2>$null
        }

        & robocopy.exe "$sourceDir" "$TargetFolder" "$fileName" /COPY:DT /IS /IT /A-:RSH /R:3 /W:1 /NP /NFL /NDL /NJH /NJS | Out-Null
        if ($LASTEXITCODE -lt 8) {
            Write-SyncLog "[SYNCED] Change detected in '$fileName' -> Copied to '$destFile'"
            return $true
        } else {
            Write-SyncLog "[ERROR] Robocopy exit code $LASTEXITCODE copying '$SourceFile' to '$destFile'"
            return $false
        }
    } catch {
        Write-SyncLog "[ERROR] Exception copying '$SourceFile': $($_.Exception.Message)"
        return $false
    }
}

$lastSyncedHash = ""
Write-SyncLog "Started hidden PowerShell watcher for '$PosFilePath'"

while ($true) {
    if (Test-Path -LiteralPath $PosFilePath) {
        $resolvedSyncDir = Resolve-GoogleDriveFolder $SyncDir
        $destFilePath = Join-Path $resolvedSyncDir ([System.IO.Path]::GetFileName($PosFilePath))
        $currentHash = Get-SharedFileHash $PosFilePath

        if ($currentHash) {
            $destExists = Test-Path -LiteralPath $destFilePath
            if (($currentHash -ne $lastSyncedHash) -or (-not $destExists)) {
                if (Copy-PosFileToGoogleDrive -SourceFile $PosFilePath -TargetFolder $resolvedSyncDir) {
                    $lastSyncedHash = $currentHash
                }
            }
        }
    } else {
        Write-SyncLog "[WARN] POS file not found at '$PosFilePath'"
    }

    if ($Once) {
        break
    }
    Start-Sleep -Seconds $PollSeconds
}
