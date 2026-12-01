# Task 1 Report — Пакет форка и установка (этап 0, gate)

Status: **DONE** — gate этапа 0 пройден.

## Коммиты

- `f34b2b0` feat: fork provider-pi as pi-delegation plugin, provider pi-graph (предыдущий worker)
- `bc2691c` fix: contribute BB_MAGPIE_* env to pi-graph provider (magpie registers it only for id pi)
- `6a6e890` docs: README with working install path, env-fix explanation, rollback

Working tree чист, staged-файлов нет.

## Корень проблемы «Connection error.: bad port»

Гипотеза предыдущего worker ПОДТВЕРЖДЕНА, механизм проверен по коду (не угадан):

1. Magpie-плагин регистрирует env-контрибуцию только для provider id `"pi"`:
   `~/.bb/plugins/cache/git/github.com/vaayne/agent-kit/7c1e667.../bb-extensions/magpie/server.ts:113`:
   ```ts
   bb.providers.experimental_contributeEnv("pi", async ({ hostId }) => {
     ...
     { name: "BB_MAGPIE_BASE_URL", value: { serverPath: "/api/v1/plugins/magpie/http" }, ... },
     { name: "BB_MAGPIE_TOKEN", value: machineToken(config.proxySecret, hostId), ... },
   ```
   (второй цикл — только для `codex`/`claude-code`). Для `pi-graph` резолвера нет → форк-child не получает переменные.
2. Magpie-расширение внутри pi-процесса (`~/.pi/agent/extensions/magpie/index.js:4-8`) без этих переменных откатывается на placeholder:
   ```js
   const suppliedRoot = process.env.BB_MAGPIE_BASE_URL;   // undefined у форка
   let root = "http://127.0.0.1:1";                        // ← порт 1
   ```
   → fetch-запросы модели на `http://127.0.0.1:1/v1/...` → «Connection error.: bad port». Точное совпадение с симптомом.

## Фикс

Документированный механизм (bb-plugin-authoring `references/providers.md`, §`experimental_contributeEnv`): «A plugin can contribute environment variables to any provider, including one registered by another plugin».

В `dist/server.js` форка (входная функция плагина `Zn`) добавлена регистрация `experimental_contributeEnv("pi-graph", ...)`, повторяющая резолвер magpie:
- `BB_MAGPIE_BASE_URL = { serverPath: "/api/v1/plugins/magpie/http" }` (host разворачивает против аутентифицированного `BB_SERVER_URL`);
- `BB_MAGPIE_TOKEN = hostId.HMAC-SHA256(proxySecret, hostId)` — схема из `magpie/proxy.ts:21` (`machineToken`);
- `proxySecret` читается из `~/.bb/plugins/magpie/secrets/proxySecret` (64B hex, тот же пользователь, sudo не нужен);
- путь `.bb`: `process.env.BB_HOME || join(homedir(), ".bb")` (в env сервера BB_HOME нет, HOME=/home/danila — проверено через /proc/1834/environ).

Комментарий `ponytail:` в коде фиксирует coupling на magpie 0.2.x (схема токена + расположение секрета) и путь эскалации (перенос контрибуции в magpie), если он сменится.

Примечание: при `bb plugin reload` path-установка ребандлит dist и пишет пересобранные `dist/*` и `*.meta.json` обратно в каталог пакета — закоммичено вместе с фиксом (`bc2691c`, 5 файлов).

## Проверки (команды + фактический вывод)

### 1. Синтаксис правленого бандла

```
$ node --check dist/server.js
(exit 0, без вывода)
```

### 2. Перезагрузка плагина

```
$ bb plugin reload pi-delegation --json | head
{ "ok": true, ... }

$ bb plugin list | grep -A2 pi-delegation
pi-delegation@0.1.0  running
  source: path:/home/danila/projects/bb-plugin-pi-delegation
  handlers: 8 calls / 4ms total / 4ms max
```

### 3. Тред на pi-graph (Step 4 brief)

```
$ bb thread spawn --project proj_personal --provider pi-graph --prompt "Ответь одним словом: работает" --json
{
  "id": "thr_zqrw8hh4qn",
  "projectId": "proj_personal",
  "providerId": "pi-graph",
  "status": "starting", ...
}

$ bb thread status thr_zqrw8hh4qn
Thread: thr_zqrw8hh4qn
  Status: idle
  Title: ✅ Проверка работоспособности
  Project: proj_personal
  Environment: Personal workspace (env_73u75jk4de)

$ bb thread output thr_zqrw8hh4qn
Работает
```

Ход выполнен полностью (не «bad port», не 404) — env-контрибуция дошла до child и magpie-гейтвей ответствовал. Прошлый инфраструктурный сбой с каталогом моделей (qwencloud-token-plan → qwencloud-plus) не воспроизвёлся: актуальный каталог в расширении уже содержит `qwencloud-plus/*`, defaultModel `auto/deepseek-v4.1-flash-1017`.

### 4. agent-graph

```
$ bb agent-graph --json | grep provider
pi-graph in graph: True
['"provider": "pi"', '"provider": "pi"', '"provider": "pi-graph"', ...]
```

### 5. Мета артефакта

```
$ head dist/host.meta.json
{ "sdkVersion": "0.6.132", "pluginId": "pi-delegation", "pluginVersion": "0.1.0",
  "builtWith": { "bbVersion": "0.49.0", ... } }
```

pluginId — `pi-delegation` (не provider-pi), как требует brief.

### 6. Builtin не тронут

`provider-pi@0.1.0 running (builtin)` — не disable/delete; контрольный тред builtin pi (thr_2wpnv5my66, «работает») остался валидным контролем.

## README

Создан `README.md` (коммит `6a6e890`): назначение, статус этапа 0, сработавший путь упаковки (path-install, fallback'и не понадобились), объяснение env-фикса с ограничением, команды проверки, откат (`bb plugin uninstall pi-delegation`).

## Риски / замечания для следующих этапов

1. **Coupling на magpie**: прямое чтение `~/.bb/plugins/magpie/secrets/proxySecret` + репликация схемы `machineToken`. При обновлении magpie (другая схема/путь) фикс ломается молча — симптом снова «bad port». Отмечено `ponytail:`-комментарием в коде и в README. Долгосрочная альтернатива: патч magpie с регистрацией для `pi-graph` (вне рамок этой задачи, трогать чужой плагин не требовалось).
2. **Правка минифицированного бандла**: `dist/server.js` — esbuild-бандл без TS-исходника; инъекция точечная и самодостаточная (использует уже импортированные в бандле `v`=join, `lt`=homedir, `z`=node:fs), но при будущей пересборке форка из нового builtin dist её нужно повторить (описана в README).
3. `bb plugin reload`/переустановка ребандлит dist на диске — ожидаемое поведение path-установки, артефакты закоммичены; esbuild детерминирован, churn не ожидается.
