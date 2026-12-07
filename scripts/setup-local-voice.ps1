param(
    [string]$DataRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$SourceRoot = $PSScriptRoot,
    [switch]$NoPause
)

$ErrorActionPreference = "Stop"
$Venv = Join-Path $DataRoot ".venv"
$VenvPython = Join-Path $Venv "Scripts\python.exe"
# numpy<2 has no prebuilt package for anything newer than 3.12.
$UsableVersions = @("3.9", "3.10", "3.11", "3.12")

# The app looks for this exact marker and shows the text after it (see
# setupFailureReason in core/local-voice-service.js).
trap {
    [Console]::Error.WriteLine("VOICE SETUP FAILED: $($_.Exception.Message)")
    if (-not $NoPause) { Read-Host "Press Enter to close" }
    exit 1
}

# "3.12" for a Python that runs; "" for one that is missing, is the Microsoft
# Store stub, or is a py launcher without that version.
function Get-PythonVersion([string]$Command, [string[]]$Arguments) {
    if (-not (Get-Command $Command -ErrorAction SilentlyContinue)) { return "" }
    # Under "Stop", Windows PowerShell turns anything a program writes to a
    # redirected error stream into a fatal NativeCommandError. A missing
    # version is an answer here, not a failure.
    $ErrorActionPreference = "Continue"
    try {
        $Version = & $Command @Arguments -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
    } catch { return "" }
    if ($LASTEXITCODE -ne 0) { return "" }
    return "$Version".Trim()
}

function Find-Python {
    $Candidates = @(
        @{ Command = "py"; Arguments = @("-3.12") },
        @{ Command = (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"); Arguments = @() },
        @{ Command = (Join-Path $env:ProgramFiles "Python312\python.exe"); Arguments = @() },
        @{ Command = "python"; Arguments = @() }
    )
    foreach ($Candidate in $Candidates) {
        if ($UsableVersions -contains (Get-PythonVersion $Candidate.Command $Candidate.Arguments)) { return $Candidate }
    }
    return $null
}

New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null

Write-Host ""
Write-Host "JARVIS LOCAL VOICE SETUP" -ForegroundColor Yellow
Write-Host "No API key, subscription, or credits are required." -ForegroundColor Gray
Write-Host ""

$Python = Find-Python
if (-not $Python) {
    Write-Host "Installing Python 3.12..." -ForegroundColor Cyan
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        # winget's exit code is not checked: it is also non-zero when 3.12 is
        # already there. Looking for Python again is the real test.
        winget install --id Python.Python.3.12 -e --accept-package-agreements --accept-source-agreements
        $Python = Find-Python
    }
    if (-not $Python) {
        throw "Python 3.12 could not be installed automatically. Get it from python.org/downloads/release/python-31210, then run this again. Any other Python you have can stay."
    }
}
$PythonCommand = $Python.Command
$PythonArgs = $Python.Arguments

Write-Host "Creating the private JARVIS voice environment..." -ForegroundColor Cyan
if ($UsableVersions -contains (Get-PythonVersion $VenvPython @())) {
    # Repairing a good environment. Not checked: a running voice engine locks
    # files here, and the steps below work regardless.
    & $PythonCommand @PythonArgs -m venv $Venv
} else {
    & $PythonCommand @PythonArgs -m venv --clear $Venv
    if ($LASTEXITCODE -ne 0) { throw "The voice environment could not be created. Close JARVIS, open it and run this again." }
}

Write-Host "Installing free local voice components..." -ForegroundColor Cyan
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r (Join-Path $SourceRoot "local-voice-requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "The free voice components could not be installed. Check your internet connection, then run this again." }

# This script serves both editions and cannot know the assistant's name,
# so the copy stays neutral.
Write-Host "Downloading the wake-word and speech models..." -ForegroundColor Cyan
& $VenvPython (Join-Path $SourceRoot "local_voice.py") --prepare
if ($LASTEXITCODE -ne 0) { throw "The speech models could not be downloaded. Check your internet connection, then run this again." }

Write-Host ""
Write-Host "LOCAL VOICE IS READY." -ForegroundColor Green
Write-Host "Restart the app, then say your wake phrase." -ForegroundColor White
Write-Host ""
if (-not $NoPause) { Read-Host "Press Enter to close" }
