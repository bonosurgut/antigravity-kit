param(
  [switch]$WithHandoff,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Help) {
  Write-Host @'
Использование: powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 [-WithHandoff]

Удаляет плагины antigravity-ru-cockpit и finder-reveal и убирает добавленный
блок правила из %USERPROFILE%\.gemini\GEMINI.md (если он был добавлен через install.ps1).
Флаг -WithHandoff также удаляет скилл %USERPROFILE%\.gemini\config\skills\handoff.
'@
  exit 0
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HomeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
$GeminiDir = Join-Path $HomeDir '.gemini'
$PluginsDir = Join-Path $GeminiDir 'config\plugins'
$SkillsDir = Join-Path $GeminiDir 'config\skills'
$GeminiMd = Join-Path $GeminiDir 'GEMINI.md'
$SyncRuleScript = Join-Path $ScriptDir 'scripts\sync-gemini-rule.mjs'

foreach ($pluginName in @('antigravity-ru-cockpit', 'finder-reveal')) {
  $p = Join-Path $PluginsDir $pluginName
  if (Test-Path $p) {
    Remove-Item -LiteralPath $p -Recurse -Force
  }
}
Write-Host 'Удалены плагины antigravity-ru-cockpit и finder-reveal.'

if ($WithHandoff) {
  $handoffPath = Join-Path $SkillsDir 'handoff'
  if (Test-Path $handoffPath) {
    Remove-Item -LiteralPath $handoffPath -Recurse -Force
  }
  Write-Host 'Удалён скилл handoff.'
}

if ((Test-Path $GeminiMd) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  Copy-Item -LiteralPath $GeminiMd -Destination "$GeminiMd.bak-antigravity-kit-uninstall" -Force
  & node $SyncRuleScript uninstall $GeminiMd
}

Write-Host 'Удаление завершено. Перезапустите Antigravity.'
