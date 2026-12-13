# NRC Sync Windows 배포 후보 빌드 + Defender 검사 (게시는 하지 않음)
# 같은 폴더의 "NRC Sync 빌드.bat"을 더블클릭해서 실행한다.
# 1) GitHub main 소스를 새로 받는다(git 불필요)  2) uv로 독립 Python 3.12 + requirements-build.txt 설치
# 3) 수집기 테스트  4) build_release.py로 후보 EXE 생성  5) Defender 사용자 지정 검사
# 결과는 이 폴더의 release-out\ 에 남는다. 탐지가 있으면 후보를 지우고 멈춘다. 격리 복원·예외 추가는 하지 않는다.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$work = Join-Path $env:LOCALAPPDATA 'NRCSyncBuild'
$out = Join-Path $here 'release-out'
New-Item -ItemType Directory -Force -Path $work, $out | Out-Null
Get-ChildItem $out -File -ErrorAction SilentlyContinue | Remove-Item -Force
$log = Join-Path $out 'build-log.txt'
Start-Transcript -Path $log -Force | Out-Null

function Step($text) { Write-Host ""; Write-Host "▶ $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host ""; Write-Host "❌ $text" -ForegroundColor Red; Set-Content -Path (Join-Path $out 'RESULT.txt') -Value "FAILED: $text" -Encoding UTF8; Stop-Transcript | Out-Null; exit 1 }

try {
  Step '1/5 최신 소스 받기 (GitHub main)'
  $zip = Join-Path $work 'main.zip'
  $src = Join-Path $work 'src'
  if (Test-Path $src) { Remove-Item $src -Recurse -Force }
  Invoke-WebRequest -UseBasicParsing 'https://codeload.github.com/prepaid1215/nr-manage/zip/refs/heads/main' -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $src -Force
  $client = Get-ChildItem $src -Directory | ForEach-Object { Join-Path $_.FullName 'v2\sync-client' } | Where-Object { Test-Path (Join-Path $_ 'build_release.py') } | Select-Object -First 1
  if (-not $client) { Fail '소스에서 v2\sync-client를 찾지 못했습니다.' }
  Get-Content (Join-Path $client 'sync_version.py')

  Step '2/5 빌드용 Python 환경 준비 (처음에는 몇 분 걸립니다)'
  $uvDir = Join-Path $work 'uv'
  $uv = Join-Path $uvDir 'uv.exe'
  if (-not (Test-Path $uv)) {
    $env:UV_INSTALL_DIR = $uvDir; $env:UV_NO_MODIFY_PATH = '1'
    Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
  }
  $venv = Join-Path $work 'venv'
  if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) {
    $ErrorActionPreference = 'Continue'; & $uv venv --seed --python 3.12 $venv; $nativeCode = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
    if ($nativeCode) { Fail 'Python 환경을 만들지 못했습니다.' }
  }
  $py = Join-Path $venv 'Scripts\python.exe'
  $ErrorActionPreference = 'Continue'
  & $py -m pip install --disable-pip-version-check -q -r (Join-Path $client 'requirements-build.txt')
  $nativeCode = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
  if ($nativeCode) { Fail '빌드 패키지를 설치하지 못했습니다.' }

  Step '3/5 수집기 테스트'
  Push-Location $client
  # PowerShell 5.1은 2>&1로 받은 파이썬 stderr(unittest 출력)를 오류로 보고 Stop에서 멈추므로 잠깐 Continue로 둔다.
  $ErrorActionPreference = 'Continue'
  $testOut = (& $py -m unittest discover -s tests 2>&1 | ForEach-Object { "$_" }) -join "`n"
  $testCode = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Pop-Location
  Set-Content -Path (Join-Path $out 'test-details.txt') -Value $testOut -Encoding UTF8
  Write-Host $testOut
  if ($testCode) { Fail '수집기 테스트가 실패했습니다. 빌드하지 않습니다(release-out\test-details.txt 참고).' }
  $testsPassed = 0
  if ($testOut -match 'Ran (\d+) tests') { $testsPassed = [int]$Matches[1] }

  Step '4/5 후보 EXE 빌드 (몇 분 걸립니다)'
  Push-Location $client
  $ErrorActionPreference = 'Continue'
  & $py build_release.py
  $nativeCode = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
  $buildCode = $nativeCode
  Pop-Location
  if ($buildCode) { Fail '빌드가 실패했습니다.' }
  $candidate = Join-Path $client 'build\candidate'
  $exe = Join-Path $candidate 'NRCSync.exe'
  if (-not (Test-Path $exe)) { Fail '후보 EXE가 없습니다(빌드 직후 Defender가 지웠을 수 있습니다). 배포하지 않습니다.' }

  Step '5/5 Defender 사용자 지정 검사'
  $scanStart = Get-Date
  $mp = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe'
  if (-not (Test-Path $mp)) { Fail 'Microsoft Defender(MpCmdRun)를 찾지 못했습니다.' }
  $ErrorActionPreference = 'Continue'; & $mp -SignatureUpdate | Out-Null; $ErrorActionPreference = 'Stop'
  $ErrorActionPreference = 'Continue'
  & $mp -Scan -ScanType 3 -File $exe -DisableRemediation
  $scanCode = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  $scanDone = Get-Date
  $detections = @(Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.InitialDetectionTime -ge $scanStart.AddMinutes(-30) -and ($_.Resources -join ' ') -like '*NRCSync*' })
  if ($scanCode -ne 0 -or $detections.Count -gt 0 -or -not (Test-Path $exe)) {
    Remove-Item $exe -Force -ErrorAction SilentlyContinue
    Fail "Defender 검사에서 탐지가 있었거나 검사가 끝나지 않았습니다(코드 $scanCode, 탐지 $($detections.Count)건). 배포하지 않습니다."
  }
  $status = Get-MpComputerStatus
  $manifest = Get-Content (Join-Path $candidate 'version.json') -Raw | ConvertFrom-Json
  $hash = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
  if ($hash -ne $manifest.sha256) { Fail '검사 후 해시가 빌드 기록과 다릅니다. 배포하지 않습니다.' }
  $security = [ordered]@{
    sha256 = $hash; bytes = (Get-Item $exe).Length; release = $manifest.release; collectorVersion = $manifest.collectorVersion
    scanner = 'Microsoft Defender Antivirus'; scanType = 'CustomScan'; scanCompletedAt = $scanDone.ToString('yyyy-MM-ddTHH:mm:sszzz')
    candidateDetections = 0; engineVersion = $status.AMEngineVersion; signatureVersion = $status.AntivirusSignatureVersion
    signatureLastUpdated = ([datetime]$status.AntivirusSignatureLastUpdated).ToString('yyyy-MM-ddTHH:mm:sszzz'); pythonTestsPassed = $testsPassed
  }
  ($security | ConvertTo-Json) + "`n" | Set-Content -Path (Join-Path $out 'security-check.json') -Encoding UTF8
  Copy-Item $exe, (Join-Path $candidate 'version.json'), (Join-Path $candidate 'build-packages.txt') -Destination $out -Force
  Set-Content -Path (Join-Path $out 'RESULT.txt') -Value "OK $($manifest.collectorVersion) $hash" -Encoding UTF8
  Write-Host ""
  Write-Host "✅ 빌드·검사 완료: $($manifest.collectorVersion) (탐지 0건). Claude에게 '빌드 끝났어'라고 알려 주세요." -ForegroundColor Green
} catch {
  Fail $_.Exception.Message
} finally {
  try { Stop-Transcript | Out-Null } catch {}
}
