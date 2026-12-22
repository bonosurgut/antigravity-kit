# Antigravity Kit (macOS & Windows)

Готовый кроссплатформенный набор плагинов и скилла для **Google Antigravity** на **macOS** и **Windows**:

1. **Session Cockpit (`plugins/antigravity-ru-cockpit`)** — боковая панель для macOS и Windows:
   - живой индикатор заполнения контекста (`512k`), счётчик автосжатий и «Рентген контекста» (`Rules / You / AI / Files/Tools`);
   - остаток квот подписки (`5h / 7d`) по пулам **Gemini** и **Claude** со временем сброса;
   - радар субагентов (активные и завершённые помощники с группировкой по моделям);
   - кнопка **Handoff Now** и автопереход в новую чистую сессию того же проекта (включая исправленный MCP-сервер `handoff` под лимит длины имени инструмента Antigravity 64 символа, стабильные хуки, PowerShell-поиск локального сервера и поддержку кириллицы/пробелов в путях на Windows).
2. **Finder / Explorer Reveal (`plugins/finder-reveal`)** — встроенная интерактивная карточка (`MCP App`) прямо в ленте чата для любого созданного файла или артефакта:
   - синяя кнопка **«Показать в Finder»** на macOS (`open -R`) или **«Показать в Проводнике»** на Windows (`explorer.exe /select,<путь>`) — подпись выбирается автоматически под ОС;
   - кнопка **«Открыть»** (только для безопасных документов, картинок, медиа и папок внутри домашней папки пользователя — скрипты и исполняемые файлы `.sh`, `.exe`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.msi` напрямую не запускаются);
   - кнопка **«Копировать путь»**;
   - адаптируется под светлую и тёмную тему Antigravity.
3. **Скилл `handoff` (`skills/handoff`)** — быстрая эстафета контекста за 3 хода в `plans/handoffs/`, `docs/handoffs/` или `docs/superpowers/handoffs/`, которую использует кнопка **Handoff Now** (кроссплатформенные скрипты `gather.mjs` и `index.mjs` на Node.js — на Windows не требуются `bash` и `python3`).

---

## Требования

- **macOS** или **Windows 10 / 11**
- **Google Antigravity**
- **Node.js 18+** и **npm** (проверить: `node -v`)
- **Git** (проверить: `git --version`)

---

## Быстрая установка (одна команда)

### macOS (Terminal)

```bash
git clone https://github.com/bonosurgut/antigravity-kit.git ~/antigravity-kit \
  && cd ~/antigravity-kit \
  && ./install.sh
```

### Windows (PowerShell)

```powershell
git clone https://github.com/bonosurgut/antigravity-kit.git "$env:USERPROFILE\antigravity-kit"
cd "$env:USERPROFILE\antigravity-kit"
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### Что сделает установщик (`install.sh` / `install.ps1`)
1. Скопирует плагины в `~/.gemini/config/plugins/{antigravity-ru-cockpit,finder-reveal}` (на Windows: `%USERPROFILE%\.gemini\config\plugins\...`) и скилл в `~/.gemini/config/skills/handoff`.
2. Установит зависимости `finder-reveal` (`npm ci`) и соберёт встроенный интерфейс карточки (`ui/dist/card.html`).
3. Прогонит все **19 автотестов** обоих плагинов (`10` тестов Cockpit + `4` теста Subagents Radar + `5` тестов Finder/Explorer Reveal).
4. Аккуратно допишет в `~/.gemini/GEMINI.md` (на Windows: `%USERPROFILE%\.gemini\GEMINI.md`) правила для карточки файла и одноразовой кнопки `[Session Cockpit](sidecar://antigravity-ru-cockpit/cockpit/)` внизу первого ответа каждого нового чата (с резервной копией `GEMINI.md.bak-antigravity-kit`; повторный запуск не создаёт дублей).

После установки **перезапустите Antigravity** (или откройте новый чат).

> Если вы не хотите автоматически менять `GEMINI.md`, запустите установщик с флагом `--no-rule` (macOS) или `-NoRule` (Windows) и скопируйте текст правила из [`rules/finder-reveal-rule.md`](rules/finder-reveal-rule.md) вручную.

---

## Как пользоваться

- **Открыть Session Cockpit:** в окне Antigravity нажмите **Toggle Overview Panel → Plugins → Session Cockpit** (или в чате кликните по ссылке `[Session Cockpit](sidecar://antigravity-ru-cockpit/cockpit/)`).
- **Перейти в чистый чат при заполнении памяти:** нажмите **Handoff Now** в панели Session Cockpit (или напишите `/handoff`).
- **Открыть созданный файл в Finder / Проводнике:** когда агент создаёт итоговый документ (`.docx`, `.pdf`, `.xlsx`, `.zip`, картинку, отчёт), прямо в чате появляется карточка с кнопкой **«Показать в Finder»** (macOS) или **«Показать в Проводнике»** (Windows).

---

## Обновление

**macOS:**
```bash
cd ~/antigravity-kit && git pull && ./install.sh
```

**Windows (PowerShell):**
```powershell
cd "$env:USERPROFILE\antigravity-kit"
git pull
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

---

## Удаление

**macOS:**
```bash
cd ~/antigravity-kit && ./uninstall.sh
```
*(Добавить флаг `--with-handoff`, если нужно также удалить скилл `handoff`.)*

**Windows (PowerShell):**
```powershell
cd "$env:USERPROFILE\antigravity-kit"
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```
*(Добавить флаг `-WithHandoff`, если нужно также удалить скилл `handoff`.)*

---

> Репозиторий ранее назывался `antigravity-macos-kit` и был переименован в `antigravity-kit` после добавления полноценной поддержки Windows (старые ссылки GitHub перенаправляются автоматически).
