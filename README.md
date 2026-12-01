# bb-plugin-pi-delegation

Экспериментальный форк встроенного провайдера Pi (`provider-pi`) для bb.
Плагин: `pi-delegation`, провайдер: **`pi`** (тот же id, что у builtin, —
форк *перехватывает* id, поэтому все pi-треды владельца идут через него).
Цель проекта — показывать делегации pi-subagents в тредах bb (см.
`docs/superpowers/specs/2026-11-27-pi-delegation-bridge-design.md`).

## Статус (этап 2 — takeover)

ПРОЙДЕН: `provider-pi` отключён, `pi-delegation` владеет id `pi`; провайдер
«Pi» в пикере отдаёт форк, pi-треды выполняют ход через Magpie-гейтвей, а
async-делегации видны в треде живыми шагами.

## Сработавший путь упаковки

Path-установка из локального каталога с prebuilt `dist/` (копия
built-in dist из
`/opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/`):

```bash
bb plugin install /home/danila/projects/bb-plugin-pi-delegation
bb plugin list   # pi-delegation@0.1.0 running, source: path:...
```

При path-установке bb ребандлит dist и пишет пересобранные артефакты и
`*.meta.json` обратно в `dist/` — это нормально, коммитим их. Правки с
**строковыми литералами** (`id:"pi"`, `displayName:"Pi"`) переживают бандл;
minified-имена — нет.

## Env: почему форк больше ничего не контрибьютит

Плагин `magpie` регистрирует `bb.providers.experimental_contributeEnv("pi", …)`
по id провайдера. Пока форк жил под id `pi-graph`, env
(`BB_MAGPIE_BASE_URL` / `BB_MAGPIE_TOKEN`) до него не доходил, и magpie-расширение
внутри pi-процесса падало на «Connection error.: bad port» — форк тогда
контрибьютил env сам (чтение `plugins/magpie/secrets/proxySecret`).

С этапа 2 форк объявлен как `pi`, поэтому env приходит от magpie штатно;
собственная `experimental_contributeEnv` из `dist/server.js` удалена как мёртвая.
Обязательная проверка после установки — env реально в дочернем процессе:

```bash
ps -eo pid,args | grep -i 'pi.*bridge'      # найти pi-процесс форка
tr '\0' '\n' < /proc/<pid>/environ | grep MAGPIE
```

Пусто → magpie не загружен/не зарегистрировал контрибуцию; тогда вернуть свою
контрибуцию в `dist/server.js` с target `"pi"` (magpie свою при этом тоже
отдаёт — один и тот же env, дубль безвреден, но следи за порядком).

## Окно переключения (важно)

Между `bb plugin disable provider-pi` и `bb plugin install …` провайдера `pi`
не существует: **новые ходы в pi-тредах не запускаются**. Окно — секунды,
выполнять **вне pi-треда** (из терминала или из треда другого провайдера):

```bash
bb plugin disable provider-pi && bb plugin install /home/danila/projects/bb-plugin-pi-delegation
bb plugin list   # pi-delegation running, provider-pi disabled
```

Существующие pi-треды при этом не удаляются и продолжают работать на форке.
Треды, созданные на этапе 1 под id `pi-graph`, после перехвата не запускаются
(id больше не объявлен) — это тестовые треды этапа 1.

## Проверка

```bash
bb thread spawn --project proj_personal --provider pi \
  --prompt "Ответь одним словом: работает" --json
bb thread output <thread-id>       # «Работает»
bb agent-graph --json              # тред с provider pi
```

Делегация: запустить в pi-треде async-сабагента, затем

```bash
bb thread log <thread-id> --json   # workKind: delegation, шаги ребёнка
bb agent-graph --thread <thread-id> --json   # subagent-узел
```

## Ресинхронизация

После правок `src/`/`scripts/` и после обновления BB бандл пересобирается по
процедуре `scripts/resync.md` (pristine → patch → install → `--check` → тесты).
Восстановление watcher'ов после рестарта хоста и workflow-parallel — фаза 2.

## Откат (takeover не удался или нужно вернуть builtin)

```bash
bb plugin remove pi-delegation        # снять форк, освобождает id pi (`remove|uninstall`, сабкоманды `delete` нет)
bb plugin enable provider-pi          # вернуть builtin Pi
```

Порядок важен: пока форк установлен, id `pi` занят. После отката pi-треды
работают на builtin как раньше (делегации просто не видны).
Обратное включение — снова `disable provider-pi` + `install <путь>` (см. «Окно
переключения»).

## Структура репозитория

- `package.json` — манифест плагина (`bb.experimental_providers`, id `pi`).
- `dist/` — пропатченный бандл провайдера (`host.js`/`server.js`/`app.js` + meta); коммитится, path-install читает его.
- `src/` — исходники инъекций: `delegation-shapes.mjs` (чистые хелперы), `delegation-watcher.mjs` (watcher run-каталогов pi-subagents).
- `scripts/` — `patch-host.mjs` (якорный патч `dist/host.js` + drift-детекция), `resync.md` (процедура ресинхронизации).
- `test/` — `node --test` юниты + фикстуры; `STAGE1-RESULTS.md` (прогон а–ж).
- `icons/` — иконка провайдера.
- `docs/superpowers/` — спек и план проекта.
- `docs/dev-log/` — отчёты задач, ревью-вердикты, ledger (история разработки).

## Разработка

Патч — текстовые правки minified `dist/host.js` по уникальным структурным якорям
(`case"tool_execution_start":{let` / `case"tool_execution_end":{let`); minified-имена
захватываются regex и не хардкодятся; сентинели — строковые литералы (переживают
esbuild-ребандл). Инъекции должны быть используемыми: esbuild вырезает
неиспользуемый top-level код.

```bash
node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
node scripts/patch-host.mjs --check
```

После правок `src/` — ресинхронизация по `scripts/resync.md`: restore pristine →
patch → install → `--check` → тесты. Восстановление watcher'ов после рестарта
хоста и workflow-parallel multi-child — фаза 2.

## Происхождение и лицензия

Локальный экспериментальный форк встроенного провайдера `provider-pi` из bb
(BB 0.49.0, plugin SDK 0.6.132). `dist/` содержит производный минифицированный
бандл bb; права на исходный код bb остаются за bb. Форк предназначен для
личного/локального использования и не предназначен для распространения как
самостоятельный open-source плагин. Патч-исходники (`src/`, `scripts/`) —
оригинальная работа проекта.
