param(
  [switch]$NoRule,
  [switch]$NoTests,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Help) {
  Write-Host @'
Использование: powershell -ExecutionPolicy Bypass -File .\install.ps1 [-NoRule] [-NoTests]

Устанавливает на Windows комплект antigravity-kit:
  1. Плагин antigravity-ru-cockpit (Session Cockpit: контекст 512k, квоты, авто-хэндофф)
  2. Плагин finder-reveal (интерактивная карточка файла с кнопкой "Показать в Проводнике" в чате)
  3. Скилл handoff (нужен кнопке Handoff Now в Session Cockpit)
  4. Блок правила для кнопки Проводника и Session Cockpit в %USERPROFILE%\.gemini\GEMINI.md (идемпотентно, с бэкапом)

Флаги:
  -NoRule    Не изменять %USERPROFILE%\.gemini\GEMINI.md
  -NoTests   Не запускать автотесты после установки
'@
  exit 0
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'Ошибка: не найден Node.js. Установите Node.js 18+ (например: winget install OpenJS.NodeJS.LTS) и повторите.'
  exit 1
}

$NodeVersion = (& node -v).Trim()
$NodeMajor = [int](& node -p 'process.versions.node.split(".")[0]').Trim()
if ($NodeMajor -lt 18) {
  Write-Error "Ошибка: требуется Node.js 18+, сейчас установлен $NodeVersion."
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Error 'Ошибка: не найден npm. Установите Node.js с npm и повторите.'
  exit 1
}

$HomeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
$GeminiDir = Join-Path $HomeDir '.gemini'
$PluginsDir = Join-Path $GeminiDir 'config\plugins'
$SkillsDir = Join-Path $GeminiDir 'config\skills'
$GeminiMd = Join-Path $GeminiDir 'GEMINI.md'
$RuleFile = Join-Path $ScriptDir 'rules\finder-reveal-rule.md'
$SyncRuleScript = Join-Path $ScriptDir 'scripts\sync-gemini-rule.mjs'

New-Item -ItemType Directory -Force -Path $PluginsDir, $SkillsDir | Out-Null

function Copy-CleanTree {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Destination,
    [string[]]$ExcludeDirs = @('.git', 'node_modules', '__pycache__'),
    [string[]]$ExcludeFiles = @('.DS_Store', 'Thumbs.db', 'Desktop.ini')
  )

  if (Test-Path $Destination) {
    try {
      Remove-Item -LiteralPath $Destination -Recurse -Force
    } catch {
      throw "Не удалось очистить $Destination (возможно, файл занят запущенным Antigravity). Закройте Antigravity и повторите установку. Подробности: $($_.Exception.Message)"
    }
  }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null

  $srcRoot = (Resolve-Path -LiteralPath $Source).Path.TrimEnd('\', '/')
  Get-ChildItem -LiteralPath $srcRoot -Recurse -Force | ForEach-Object {
    $rel = $_.FullName.Substring($srcRoot.Length).TrimStart('\', '/')
    if (-not $rel) { return }
    $parts = $rel -split '[\\/]'
    foreach ($part in $parts) {
      if ($ExcludeDirs -contains $part) { return }
    }
    if (-not $_.PSIsContainer -and ($ExcludeFiles -contains $_.Name)) { return }

    $target = Join-Path $Destination $rel
    if ($_.PSIsContainer) {
      New-Item -ItemType Directory -Force -Path $target | Out-Null
    } else {
      $parent = Split-Path -Parent $target
      if (-not (Test-Path $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
      }
      Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
  }
}

$CockpitDest = Join-Path $PluginsDir 'antigravity-ru-cockpit'
$FinderDest = Join-Path $PluginsDir 'finder-reveal'
$HandoffDest = Join-Path $SkillsDir 'handoff'

Write-Host '==> 1/5 Копирую плагин antigravity-ru-cockpit...'
Copy-CleanTree -Source (Join-Path $ScriptDir 'plugins\antigravity-ru-cockpit') -Destination $CockpitDest

Write-Host '==> 2/5 Копирую плагин finder-reveal...'
Copy-CleanTree -Source (Join-Path $ScriptDir 'plugins\finder-reveal') -Destination $FinderDest

Write-Host '==> 3/5 Копирую скилл handoff...'
Copy-CleanTree -Source (Join-Path $ScriptDir 'skills\handoff') -Destination $HandoffDest

Write-Host '==> 4/5 Устанавливаю зависимости и собираю UI для finder-reveal...'
Push-Location $FinderDest
try {
  if (Test-Path (Join-Path $FinderDest 'package-lock.json')) {
    & npm ci --no-audit --no-fund --silent
  } else {
    & npm install --no-audit --no-fund --silent
  }
  if ($LASTEXITCODE -ne 0) {
    throw "npm ci/install завершился с кодом $LASTEXITCODE"
  }

  & npm run build:ui --silent
  if ($LASTEXITCODE -ne 0) {
    throw "npm run build:ui завершился с кодом $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

if (-not $NoTests) {
  Write-Host '==> Проверяю автотесты обоих плагинов...'
  $CockpitTests = @(Get-ChildItem -LiteralPath (Join-Path $CockpitDest 'tests') -Filter '*.test.mjs' | ForEach-Object { $_.FullName })
  if ($CockpitTests.Count -gt 0) {
    & node --test @CockpitTests
    if ($LASTEXITCODE -ne 0) {
      throw "Автотесты antigravity-ru-cockpit завершились с ошибкой (код $LASTEXITCODE)"
    }
  }

  $FinderTests = @(Get-ChildItem -LiteralPath (Join-Path $FinderDest 'tests') -Filter '*.test.mjs' | ForEach-Object { $_.FullName })
  if ($FinderTests.Count -gt 0) {
    & node --test @FinderTests
    if ($LASTEXITCODE -ne 0) {
      throw "Автотесты finder-reveal завершились с ошибкой (код $LASTEXITCODE)"
    }
  }
}

if (-not $NoRule) {
  Write-Host "==> 5/5 Обновляю правило Проводника и Session Cockpit в $GeminiMd..."
  if (Test-Path $GeminiMd) {
    Copy-Item -LiteralPath $GeminiMd -Destination "$GeminiMd.bak-antigravity-kit" -Force
  }

  & node $SyncRuleScript install $GeminiMd $RuleFile
  if ($LASTEXITCODE -ne 0) {
    throw "Не удалось обновить $GeminiMd (код $LASTEXITCODE)"
  }
} else {
  Write-Host '==> 5/5 Пропущено обновление GEMINI.md (-NoRule).'
}

if ($env:ANTIGRAVITY_CSRF_TOKEN) {
  try {
    $LsAddr = if ($env:ANTIGRAVITY_LS_ADDRESS) { $env:ANTIGRAVITY_LS_ADDRESS } else { 'localhost:5387' }
    Invoke-RestMethod -Method Post `
      -Uri "http://$LsAddr/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
      -Headers @{ 'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN } `
      -ContentType 'application/json' `
      -Body '{}' `
      -TimeoutSec 5 | Out-Null
  } catch {
    # Игнорируем ошибку, если локальный сервер Antigravity сейчас недоступен
  }
}

Write-Host @'

Готово! Комплект antigravity-kit установлен на Windows.

Что дальше:
  1. Перезапустите Antigravity (или откройте новый чат), чтобы подхватились плагины и MCP-инструменты.
  2. Откройте боковую панель Session Cockpit: Toggle Overview Panel -> Plugins -> Session Cockpit.
  3. Проверьте кнопку Проводника: попросите агента создать любой файл (например, .docx или .md) — прямо в чате появится карточка с синей кнопкой "Показать в Проводнике".
'@
