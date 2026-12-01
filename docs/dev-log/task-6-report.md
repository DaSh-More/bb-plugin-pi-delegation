# Task 6 — перехват provider id `pi` (этап 2)

Дата: 2026-12-01. Плагин `pi-delegation` теперь владеет провайдером id **`pi`**;
builtin `provider-pi` отключён. BB 0.49.0, SDK 0.6.132, magpie 0.2.1.

## Что сделано

1. `package.json`: `bb.experimental_providers[0]` → `id: "pi"`, `displayName: "Pi"`.
2. `dist/server.js`: runtime declaration `id:"pi-graph",displayName:"Pi (delegation)"`
   → `id:"pi",displayName:"Pi"`; удалена собственная
   `experimental_contributeEnv("pi-graph", …)` вместе с ponytail-комментарием
   (при id `pi` env даёт magpie, `server.ts:113` → `dist/server.js` magpie
   содержит `experimental_contributeEnv("pi"`). Удаление проверено `node --check`.
3. `README.md`: переписан под takeover — провайдер `pi`, окно переключения
   (disable builtin → install форка, выполнять вне pi-треда), обязательная
   env-проверка через `/proc/<pid>/environ`, откат
   (`bb plugin remove pi-delegation` → `bb plugin enable provider-pi`, порядок важен),
   отдельно отмечено, что треды этапа 1 на `pi-graph` после перехвата не
   запускаются (id больше не объявлен).

Коммиты:
- `0805a4b` feat: declare provider id pi (displayName Pi); drop dead magpie env
  contribution — `package.json`, `dist/server.js`, `README.md`.
- второй (dist-артефакты после ребандла при install) — см. конец отчёта.

## Переключение

```bash
bb plugin disable provider-pi && bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
```

Фактический вывод:

```
provider-pi@0.1.0  disabled
Installed:
pi-delegation@0.1.0  running
```

`bb plugin list`: `pi-delegation running`, `provider-pi disabled`.
`bb provider list --json`: `pi  pi-delegation  Pi  available=true`; id `pi-graph`
в списке отсутствует.

bb при install ребандлил `dist/` (app.js/host.js/host.js.map/host.meta.json —
`M` в git, коммитятся); правки `dist/server.js` (строковые литералы) пережили
ребандл: `id:"pi",displayName:"Pi"`, `experimental_contributeEnv` — 0 вхождений.
`node scripts/patch-host.mjs --check` → все маркеры на месте;
`node --test` 57/57 pass.

## Проверки (live)

### (1) Env reconcile — главное, что могло сломаться

`/proc/<pid>/environ` pi-child'а тестового треда (`thr_cyb2sm6j37`, PID 1828987):

```
BB_MAGPIE_BASE_URL=http://127.0.0.1:38886/api/v1/plugins/magpie/http
BB_MAGPIE_TOKEN=<set>
BB_THREAD_ID=thr_cyb2sm6j37
```

Форк-контрибуция удалена, env пришёл от magpie. Никакой «bad port».

### (2) Обычный ход на `pi`

`bb thread spawn --project proj_personal --provider pi --prompt "Ответь одним словом: работает"`
→ `thr_cyb2sm6j37`, `bb thread output` = `Работает` (модели отвечают).

### (3) Делегация видна живыми шагами

`thr_ap98sp5eng` (spawn на `pi`, async-сабагент `ls` + `sleep 40`),
`bb thread log thr_ap98sp5eng --json`:

```
seq=29 item/started  delegation da501f9d4a-i2 pending background=true
seq=31 item/delegation/progress  "0 steps done, 1 running"
seq=34 item/delegation/progress  "1 step done"
seq=41 item/delegation/progress  "1 step done, 1 running"
seq=54 item/delegation/progress  "2 steps done"
seq=56 item/delegation/completed completed summary="state: complete, turns: 3 …"
```

`bb agent-graph --thread thr_ap98sp5eng`:

```
○ 🤖 Запуск одного async-сабагента  — pi
├─ ✓ Запусти ровно одного async-сабагента (agent worker) …  — 1 step
│  └─ ✓ Выполни ровно эти шаги …  — Subagent · 2 steps
│     ├─ ✓ bash  — ls -la /home/danila/.pi/agent
│     └─ ✓ bash  — sleep 40
└─ ✓ Automatic turn  — 0 steps
```

(в JSON-выводе этой версии agent-graph поля `workKind` нет; делегация
представлена узлом `subagent` с child-step'ами — как в этапе 1.)

Главное подтверждение перехвата (по сообщению контроллера): родительский тред
владельца `thr_qtnbwj29aq` (provider `pi`) работал во время переключения — на форке.

### (4) Extension-UI form — CONCERN, не подтверждено

Временный pi-extension (`tool_result` hook → `ctx.ui.select(...)`, лог в
`/tmp/form-check.log`) на треде `thr_a5kfmxdghn`:

```
hasUI=true hook fired
answer=undefined
```

`ctx.hasUI=true` (мост поднят), но select вернулся `undefined` мгновенно и
`bb thread interactions list` остался пустым; попытка с `bb thread open` (чтобы
приложение было подписано на interaction-запросы) до конца не проверена —
остановлена по указанию контроллера (не спавнить/гонять тестовые треды).

Код моста (`dist/host.js`, coordinator `createExtensionUiCoordinator`):
валидный `select` → `sendInteractionRequest(... kind:"provider-pi/extension-ui")`,
а `catch` → `respond(..., {cancelled:true})`. Мгновенный `undefined` =
ответ `cancelled` — то есть запрос не дошёл до подписанного клиента
(приложение/панель треда), а не ошибка формы: логика и имя канала
унаследованы от builtin байт-в-байт (обе стороны — `provider-pi/extension-ui`).

Что осталось проверить (рекомендация ревьюеру/следующей задаче): открыть
тред в BB-приложении (панель активна), дёрнуть форму и убедиться, что она
рендерится, а `bb thread interactions respond <id> <thread>` её закрывает.
Временный extension удалён из `~/.pi/agent/extensions` (и из workspace),
следов не осталось.

## Откат — команды валидны, реальный цикл не выполнялся

По ruling'у контроллера proactive remove+enable+re-takeover не делался (лишние
окна downtime). Проверено по `--help`: `bb plugin remove|uninstall <id>`,
`bb plugin enable <id>`; обе задокументированы в README:

```bash
bb plugin remove pi-delegation     # освобождает id pi
bb plugin enable provider-pi       # возвращает builtin
```

Порядок обязателен: пока форк установлен, id `pi` занят.

## Известные ограничения / concerns

1. **18 тредов этапа 1 на `pi-graph`** (`thr_sxf4dfz2pp`, `thr_jix97rk39t`, …)
   после перехвата не запускаются: id `pi-graph` больше не объявлен. Это
   тестовые треды этапа 1; при необходимости их можно удалить или на время
   вернуть вторую декларацию провайдера.
2. **Extension-UI form** — см. п.4 выше: канал унаследован, но живой прогон
   формы не завершён.
3. Тестовые треды `thr_cyb2sm6j37`, `thr_ap98sp5eng`, `thr_a5kfmxdghn` оставлены
   в архиве проектов (runtimes остановлены) — можно удалить.

## Валидация

```
node --check dist/server.js                      ok
node scripts/patch-host.mjs --check              ok: anchors unique, … host wiring present
node --test test/*.test.mjs                      57 pass / 0 fail
bb plugin list                                   pi-delegation running, provider-pi disabled
bb provider list                                 pi → pluginId pi-delegation, available
/proc/1828987/environ                            BB_MAGPIE_BASE_URL + BB_MAGPIE_TOKEN set
bb thread output thr_cyb2sm6j37                  «Работает»
bb thread log thr_ap98sp5eng                     delegation open/progress ×6/completed
bb agent-graph --thread thr_ap98sp5eng           subagent · 2 steps
```