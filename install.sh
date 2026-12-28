#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS_NAME="$(uname -s)"

if [[ "$OS_NAME" != "Darwin" ]]; then
  echo "Ошибка: install.sh предназначен для macOS (обнаружено: $OS_NAME). Для Windows используйте install.ps1." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Ошибка: не найден Node.js. Установите Node.js 18+ (например: brew install node) и повторите." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 18 )); then
  echo "Ошибка: требуется Node.js 18+, сейчас установлен $(node -v)." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Ошибка: не найден npm. Установите Node.js с npm и повторите." >&2
  exit 1
fi

GEMINI_DIR="${HOME}/.gemini"
PLUGINS_DIR="${GEMINI_DIR}/config/plugins"
SKILLS_DIR="${GEMINI_DIR}/config/skills"
GEMINI_MD="${GEMINI_DIR}/GEMINI.md"
RULE_FILE="${SCRIPT_DIR}/rules/finder-reveal-rule.md"

SKIP_RULE=0
SKIP_TESTS=0
for arg in "$@"; do
  case "$arg" in
    --no-rule) SKIP_RULE=1 ;;
    --no-tests) SKIP_TESTS=1 ;;
    -h|--help)
      cat <<'HELP'
Использование: ./install.sh [--no-rule] [--no-tests]

Устанавливает на macOS комплект antigravity-kit:
  1. Плагин antigravity-ru-cockpit (Session Cockpit: контекст 512k, квоты, авто-хэндофф)
  2. Плагин finder-reveal (интерактивная карточка файла с кнопкой «Показать в Finder» в чате)
  3. Скилл handoff (нужен кнопке Handoff Now в Session Cockpit)
  4. Блок правила для кнопки Finder и Session Cockpit в ~/.gemini/GEMINI.md (идемпотентно, с бэкапом)

Флаги:
  --no-rule    Не изменять ~/.gemini/GEMINI.md
  --no-tests   Не запускать автотесты после установки
HELP
      exit 0
      ;;
    *)
      echo "Неизвестный параметр: $arg (см. --help)" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$PLUGINS_DIR" "$SKILLS_DIR"

echo "==> 1/5 Копирую плагин antigravity-ru-cockpit..."
rsync -a --delete --exclude='.DS_Store' \
  "${SCRIPT_DIR}/plugins/antigravity-ru-cockpit/" \
  "${PLUGINS_DIR}/antigravity-ru-cockpit/"

echo "==> 2/5 Копирую плагин finder-reveal..."
rsync -a --delete --exclude='.DS_Store' --exclude='node_modules' \
  "${SCRIPT_DIR}/plugins/finder-reveal/" \
  "${PLUGINS_DIR}/finder-reveal/"

echo "==> 3/5 Копирую скилл handoff..."
rsync -a --delete --exclude='.DS_Store' --exclude='__pycache__' \
  "${SCRIPT_DIR}/skills/handoff/" \
  "${SKILLS_DIR}/handoff/"
chmod +x \
  "${SKILLS_DIR}/handoff/scripts/gather.sh" \
  "${SKILLS_DIR}/handoff/scripts/gather.mjs" \
  "${SKILLS_DIR}/handoff/scripts/index.mjs" \
  "${SKILLS_DIR}/handoff/scripts/index.py" 2>/dev/null || true

echo "==> 4/5 Устанавливаю зависимости и собираю UI для finder-reveal..."
(
  cd "${PLUGINS_DIR}/finder-reveal"
  if [[ -f package-lock.json ]]; then
    npm ci --no-audit --no-fund --silent
  else
    npm install --no-audit --no-fund --silent
  fi
  npm run build:ui --silent
)

if (( SKIP_TESTS == 0 )); then
  echo "==> Проверяю автотесты обоих плагинов..."
  node --test "${PLUGINS_DIR}/antigravity-ru-cockpit/tests/"*.test.mjs
  node --test "${PLUGINS_DIR}/finder-reveal/tests/"*.test.mjs
fi

if (( SKIP_RULE == 0 )); then
  echo "==> 5/5 Обновляю правило Finder Reveal в ${GEMINI_MD}..."
  if [[ -f "$GEMINI_MD" ]]; then
    cp "$GEMINI_MD" "${GEMINI_MD}.bak-antigravity-kit"
  fi
  node "${SCRIPT_DIR}/scripts/sync-gemini-rule.mjs" install "$GEMINI_MD" "$RULE_FILE"
else
  echo "==> 5/5 Пропущено обновление GEMINI.md (--no-rule)."
fi

# Если скрипт запущен внутри терминала Antigravity — сразу перечитаем MCP-серверы
if [[ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
  curl -sf -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{}' \
    "http://${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" >/dev/null 2>&1 || true
fi

cat <<'DONE'

Готово! Комплект antigravity-kit установлен на macOS.

Что дальше:
  1. Перезапустите Antigravity (или откройте новый чат), чтобы подхватились плагины и MCP-инструменты.
  2. Откройте боковую панель Session Cockpit: Toggle Overview Panel -> Plugins -> Session Cockpit.
  3. Проверьте кнопку Finder: попросите агента создать любой файл (например, .docx или .md) — прямо в чате появится карточка с синей кнопкой «Показать в Finder».
DONE
