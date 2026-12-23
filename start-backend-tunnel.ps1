param(
    [int]$Port = 8000,
    [switch]$UpdateMobileConfig,
    [switch]$SkipGitPush
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

$PythonExe = Join-Path $ProjectRoot "backend\venv\Scripts\python.exe"
$LocalCloudflared = Join-Path $ProjectRoot "tools\cloudflared.exe"
$MobileApiConfig = Join-Path $ProjectRoot "mobile\src\config\api.ts"
$DocsDir = Join-Path $ProjectRoot "docs"
$ActiveUrlJsonPath = Join-Path $DocsDir "active_url.json"
$TunnelLog = Join-Path $env:TEMP "otobus-metro-cloudflared-$PID.log"
$BackendLog = Join-Path $env:TEMP "otobus-metro-backend-$PID.log"

if (-not (Test-Path $PythonExe)) {
    Write-Host "[HATA] Python sanal ortami bulunamadi: $PythonExe" -ForegroundColor Red
    Write-Host "Once backend\venv kurup requirements.txt paketlerini yukleyin." -ForegroundColor Yellow
    exit 1
}

function Get-GitHubPagesUrl {
    try {
        $remoteUrl = (git remote get-url origin 2>$null | Out-String).Trim()
        if ($remoteUrl -match "github\.com[:/]([^/]+)/([^/.]+)(?:\.git)?$") {
            $owner = $Matches[1]
            $repo = $Matches[2]
            return "https://$owner.github.io/$repo/"
        }
    } catch {}
    return "https://yigitdansuk86-sudo.github.io/otob-s-metro-app/"
}

function Update-ActiveUrlAndPush {
    param([string]$TunnelUrl)

    try {
        New-Item -ItemType Directory -Force -Path $DocsDir | Out-Null

        $istanbulTz = [System.TimeZoneInfo]::FindSystemTimeZoneById("Turkey Standard Time")
        $istanbulNow = [System.TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow, $istanbulTz)
        $updatedDisplay = $istanbulNow.ToString("dd.MM.yyyy HH:mm:ss") + " (İstanbul)"
        $updatedIso = $istanbulNow.ToString("yyyy-MM-ddTHH:mm:sszzz")

        $payloadObj = [ordered]@{
            url          = $TunnelUrl
            updatedAt    = $updatedDisplay
            updatedAtIso = $updatedIso
        }
        $jsonText = ($payloadObj | ConvertTo-Json -Depth 3) + "`n"
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($ActiveUrlJsonPath, $jsonText, $utf8NoBom)
        Write-Host "[OK] docs\active_url.json guncellendi ($updatedDisplay)." -ForegroundColor Green

        if ($SkipGitPush) {
            return
        }

        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        if (-not $gitCmd) {
            Write-Host "[UYARI] git bulunamadi; docs\active_url.json GitHub'a gonderilemedi (backend calismaya devam ediyor)." -ForegroundColor Yellow
            return
        }

        Write-Host "[GIT] Yeni Cloudflare adresi GitHub'a gonderiliyor..." -ForegroundColor Cyan
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            & git add -- "docs/active_url.json" 2>&1 | Out-Null
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[UYARI] git add basarisiz oldu (backend calismaya devam ediyor)." -ForegroundColor Yellow
                return
            }

            & git diff --cached --quiet -- "docs/active_url.json"
            if ($LASTEXITCODE -ne 0) {
                $commitMsg = "chore: update active tunnel URL ($($istanbulNow.ToString('yyyy-MM-dd HH:mm')))"
                $commitOut = (& git commit --only "docs/active_url.json" -m $commitMsg 2>&1 | Out-String).Trim()
                if ($LASTEXITCODE -ne 0) {
                    Write-Host "[UYARI] git commit basarisiz oldu: $commitOut" -ForegroundColor Yellow
                    Write-Host "        Backend ve Cloudflare tuneli calismaya devam ediyor." -ForegroundColor DarkYellow
                    return
                }
            }

            $pushOut = (& git push origin HEAD 2>&1 | Out-String).Trim()
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[UYARI] GitHub push basarisiz oldu (internet/yetki hatasi olabilir):" -ForegroundColor Yellow
                Write-Host "        $pushOut" -ForegroundColor DarkYellow
                Write-Host "        Backend ve Cloudflare tuneli durdurulmadan calismaya devam ediyor." -ForegroundColor DarkYellow
                return
            }
        }
        finally {
            $ErrorActionPreference = $prevEap
        }

        Write-Host "[OK] GitHub guncellendi! Sabit adres yeni tunele yonlendiriyor." -ForegroundColor Green
    }
    catch {
        Write-Host "[UYARI] docs\active_url.json / GitHub guncellemesi sirasinda hata: $($_.Exception.Message)" -ForegroundColor Yellow
        Write-Host "        Backend ve Cloudflare tuneli calismaya devam ediyor." -ForegroundColor DarkYellow
    }
}

# cloudflared ikili dosyasini bul veya yoksa indir
$CloudflaredExe = $null
if (Test-Path $LocalCloudflared) {
    $CloudflaredExe = $LocalCloudflared
} else {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) {
        $CloudflaredExe = $cmd.Source
    } else {
        Write-Host "[BILGI] cloudflared bulunamadi, resmi surum indiriliyor..." -ForegroundColor Cyan
        New-Item -ItemType Directory -Force -Path (Join-Path $ProjectRoot "tools") | Out-Null
        Invoke-WebRequest `
            -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" `
            -OutFile $LocalCloudflared `
            -UseBasicParsing
        $CloudflaredExe = $LocalCloudflared
    }
}

$backendProc = $null
$tunnelProc = $null

try {
    # 1. Backend sunucusunu 0.0.0.0:<Port> uzerinde baslat
    $existingListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($existingListener) {
        Write-Host "[BILGI] $Port portu zaten dinleniyor (mevcut backend kullanilacak)." -ForegroundColor Yellow
    } else {
        Write-Host "[1/3] FastAPI backend baslatiliyor (0.0.0.0:$Port)..." -ForegroundColor Cyan
        $backendProc = Start-Process `
            -FilePath $PythonExe `
            -ArgumentList "-m", "uvicorn", "main:app", "--app-dir", "backend", "--host", "0.0.0.0", "--port", "$Port" `
            -WorkingDirectory $ProjectRoot `
            -RedirectStandardOutput $BackendLog `
            -RedirectStandardError ($BackendLog + ".err") `
            -NoNewWindow `
            -PassThru

        $backendReady = $false
        for ($i = 0; $i -lt 30; $i++) {
            if ($backendProc.HasExited) {
                throw "Backend beklenmedik sekilde kapandi. Log: $BackendLog"
            }
            try {
                $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 2
                if ($resp.StatusCode -eq 200) {
                    $backendReady = $true
                    break
                }
            } catch {
                Start-Sleep -Milliseconds 500
            }
        }

        if (-not $backendReady) {
            throw "Backend $Port portunda zamaninda hazir olmadi."
        }
        Write-Host "[OK] Backend hazir: http://0.0.0.0:$Port" -ForegroundColor Green
    }

    # 2. Cloudflare Quick Tunnel baslat
    Write-Host "[2/3] Cloudflare Quick Tunnel aciliyor..." -ForegroundColor Cyan
    $tunnelErrLog = $TunnelLog + ".err"
    $tunnelProc = Start-Process `
        -FilePath $CloudflaredExe `
        -ArgumentList "tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate" `
        -WorkingDirectory $ProjectRoot `
        -RedirectStandardOutput $TunnelLog `
        -RedirectStandardError $tunnelErrLog `
        -NoNewWindow `
        -PassThru

    $publicUrl = $null
    for ($i = 0; $i -lt 60; $i++) {
        if ($tunnelProc.HasExited) {
            throw "Cloudflare Tunnel beklenmedik sekilde kapandi."
        }
        $combined = ""
        if (Test-Path $TunnelLog) { $combined += (Get-Content $TunnelLog -Raw -ErrorAction SilentlyContinue) }
        if (Test-Path $tunnelErrLog) { $combined += (Get-Content $tunnelErrLog -Raw -ErrorAction SilentlyContinue) }

        if ($combined -match "https://[a-z0-9-]+\.trycloudflare\.com") {
            $publicUrl = $Matches[0]
            break
        }
        Start-Sleep -Milliseconds 500
    }

    if (-not $publicUrl) {
        throw "Cloudflare HTTPS adresi alinamadi."
    }

    # 3. docs/active_url.json guncelle ve GitHub'a gonder (hata olursa backend durmaz!)
    Write-Host "[3/3] Sabit yonlendirme adresi guncelleniyor..." -ForegroundColor Cyan
    Update-ActiveUrlAndPush -TunnelUrl $publicUrl

    if ($UpdateMobileConfig -and (Test-Path $MobileApiConfig)) {
        $content = Get-Content $MobileApiConfig -Raw -Encoding UTF8
        $updated = $content -replace "const DEFAULT_BACKEND_URL = '[^']+';", "const DEFAULT_BACKEND_URL = '$publicUrl';"
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($MobileApiConfig, $updated, $utf8NoBom)
        Write-Host "[OK] mobile\src\config\api.ts otomatik guncellendi." -ForegroundColor Green
    }

    $pagesUrl = Get-GitHubPagesUrl

    Write-Host ""
    Write-Host "==================================================================" -ForegroundColor Green
    Write-Host "  CANLI BACKEND + CLOUDFLARE TUNNEL + SABIT LINK HAZIR" -ForegroundColor Green
    Write-Host "==================================================================" -ForegroundColor Green
    Write-Host "  SABIT TELEFON LINKI : $pagesUrl" -ForegroundColor Magenta
    Write-Host "  Guncel Tunel Adresi : $publicUrl" -ForegroundColor White
    Write-Host "  Health Testi        : $publicUrl/health" -ForegroundColor Cyan
    Write-Host "  Ornek Hat (15B)     : $publicUrl/hat/15B/otobusler" -ForegroundColor Cyan
    Write-Host "------------------------------------------------------------------" -ForegroundColor DarkGray
    Write-Host "  Durdurmak icin Ctrl+C tuslarina basin." -ForegroundColor DarkGray
    Write-Host "==================================================================" -ForegroundColor Green
    Write-Host ""

    while (-not $tunnelProc.HasExited) {
        if ($backendProc -and $backendProc.HasExited) {
            Write-Host "[UYARI] Backend sureci durdu." -ForegroundColor Red
            break
        }
        Start-Sleep -Seconds 1
    }
}
finally {
    Write-Host "`nSurecler kapatiliyor..." -ForegroundColor Yellow
    if ($tunnelProc -and -not $tunnelProc.HasExited) {
        Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($backendProc -and -not $backendProc.HasExited) {
        Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -Force -ErrorAction SilentlyContinue $TunnelLog, ($TunnelLog + ".err"), $BackendLog, ($BackendLog + ".err")
    Write-Host "Temiz sekilde durduruldu." -ForegroundColor Green
}
