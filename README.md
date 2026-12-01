# bb-plugin-pi-delegation

Экспериментальный форк встроенного провайдера Pi (`provider-pi`) для bb.
Плагин: `pi-delegation`, провайдер: `pi-graph` («Pi (delegation)»).
Цель проекта — показывать делегации pi-subagents в тредах bb (см.
`docs/superpowers/specs/2026-11-27-pi-delegation-bridge-design.md`).

## Статус (этап 0 — gate)

ПРОЙДЕН: пакет собран, плагин установлен и running, тред на `pi-graph`
выполняет ход через Magpie-гейтвей так же, как builtin `pi`.

## Сработавший путь упаковки

Path-установка из локального каталога с prebuilt `dist/` (копия
built-in dist из
`/opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/`):

```bash
bb plugin install /home/danila/projects/bb-plugin-pi-delegation
bb plugin list   # pi-delegation@0.1.0 running, source: path:...
```

Fallback'и (git-установка, TS-обёртки, sudo) НЕ понадобились. При path-установке
bb ребандлит dist и пишет пересобранные артефакты и `*.meta.json` обратно в
`dist/` — это нормально, коммитим их. `dist/host.meta.json` после сборки
содержит `pluginId: "pi-delegation"`.

## Решение env-проблемы («Connection error.: bad port»)

Корень: плагин magpie регистрирует `bb.providers.experimental_contributeEnv`
только для provider id `"pi"`. Форк с id `pi-graph` не получал
`BB_MAGPIE_BASE_URL` / `BB_MAGPIE_TOKEN`, и magpie-расширение внутри
pi-процесса откатывалось на placeholder `http://127.0.0.1:1` → «bad port».

Фикс: в `dist/server.js` (функция-вход плагина) форк сам регистрирует
`experimental_contributeEnv("pi-graph", ...)`, повторяя резолвер magpie:
`BB_MAGPIE_BASE_URL = { serverPath: "/api/v1/plugins/magpie/http" }`,
`BB_MAGPIE_TOKEN = hostId.HMAC-SHA256(proxySecret, hostId)`, где proxySecret
читается из `~/.bb/plugins/magpie/secrets/proxySecret` (тот же пользователь,
sudo не нужен). API документирован: «A plugin can contribute environment
variables to any provider, including one registered by another plugin»
(bb-plugin-authoring, references/providers.md).

Ограничение (ponytail): прямое чтение секрет-файла magpie и знание схемы
токена — coupling на magpie 0.2.x. Если magpie сменит схему/расположение,
фикс ломается молча (резолвер бросает → тред снова падает на «bad port»);
тогда переносить контрибуцию в сам magpie.

## Проверка

```bash
bb thread spawn --project proj_personal --provider pi-graph \
  --prompt "Ответь одним словом: работает" --json
bb thread output <thread-id>   # «Работает»
bb agent-graph --json          # тред с provider pi-graph
```

## Ресинхронизация

После правок `src/`/`scripts/` и после обновления BB бандл пересобирается по
процедуре `scripts/resync.md` (pristine → patch → install → `--check` → тесты).
Восстановление watcher'ов после рестарта хоста и workflow-parallel — фаза 2.

## Откат

```bash
bb plugin uninstall pi-delegation   # builtin provider-pi не затрагивается
```

Builtin `provider-pi` не отключать и не удалять — он остаётся рабочим
контролем.
