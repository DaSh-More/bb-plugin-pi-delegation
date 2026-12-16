# holdTurn + mainRun idle — отчёт

Ветка `holdturn-mainrun`, база `5a092ca`. Задача: `.superpowers/sdd/2026-11-27-pi-delegation-bridge/holdturn-brief.md`.

Коммиты:

- `3707953` feat(watcher): hold the turn open with mainRun idle (claude-code holdTurnForBackgroundWork)
- `5ed09f8` chore: re-bundled dist artifacts (holdTurn mainRun idle)

Статус: **DONE**.

## 1. Что сделано

bounded-busy (`closeQuietTurn` по 5-секундной тишине → `turn.boundary` → шаги ребёнка
рендерятся «interrupted», граф теряет running-субагента) заменён на паттерн
claude-code `holdTurnForBackgroundWork`:

| claude-code (host.js) | мост (`src/delegation-watcher.mjs`) |
|---|---|
| `p(x)` holdTurnForBackgroundWork: `mainRunIdle ? [] : [{kind:"turn.mainRun",state:"idle"}]` | `holdMainRun()` — шлёт `turn.mainRun state:idle` (один раз) |
| `f(x,…)` resumeMainRun: `[{kind:"turn.mainRun",state:"running"}]` в том же ходе | `resumeMainRun()` — на host `turn.open` в удержанном ходе |
| задача жива → ход остаётся открытым, boundary не шлётся | host `turn.boundary` при живом run **выбрасывается** из батча, вместо него mainRun idle |
| задач нет → `turn.boundary completed` | `releaseHeldTurn(status)` в `settle`/`unregister` |

Проверенный по коду BB механизм (см. бриф, подтверждено повторно):

- `host-daemon/dist/start-host-daemon.js`: `case "turn.mainRun"` → `turn/mainRun/updated`
  с `scope: turn(currentTurnId)`, при `currentTurnId === undefined` дельта отбрасывается;
  `turn/mainRun/updated` имеет `policy: "turn"`.
- `server/dist/start-server.js`: `if (event.type === "turn/mainRun/updated" && event.state === "idle")
  followUps.push({kind:"queued-message-dispatch", wake:{kind:"thread-ready"}})` (строка ~224281);
  плюс `createQueuedMessageForThread` → `isActiveTurnMainRunIdle(deps, thread)` →
  немедленный `requestQueuedMessageDispatch` (то есть постановка в очередь при уже
  удержанном ходе тоже диспатчится, а не ждёт следующего события);
  `createAutomaticQueuedMessageGroupEligibility` пускает `thread-busy`-строку при
  `isActiveTurnMainRunIdle`.
- `daemon finishTurn` чистит открытые non-thread-attached items — поэтому `item.close`
  ребёнка обязан приходить в открытый ход; удержание это и даёт.
- `isThreadAttachedShape`: `delegation` с `background:true` — thread-attached, её close
  уходит `item/delegation/completed` thread-scope (карточка не зависит от хода).

### 1.1 Turn-менеджмент (итог)

- `turnOpen` + `held` (mainRun удержан idle) + `emittingSelf` (свои дельты проходят через
  тот же tap, повторно не наблюдают состояние). `run.syntheticTurn`, quiet-таймер,
  `scheduleSyntheticTurn`/microtask, `suppressSyntheticTurn` — удалены (`turnQuietMs` из API тоже).
- `openBackgroundTurn()` (`turn.open` + mainRun idle) — только когда у run нет хода вообще
  (`emitBatch`: `needsTurn && !turnOpen`).
- `observeHostDeltas(deltas)` теперь **трансформирует** батч и возвращает его:
  - `turn.open` → `resumeMainRun()` (если удержан) + наблюдение; ход остаётся тем же
    (ассемблер `ensureTurnOpen` при открытом ходе no-op, второй ход не создаётся);
  - `turn.boundary` при `runs.size > 0` → выбрасывается, вместо него mainRun idle;
    `turnOpen = true` выставляется по факту boundary (ход был открыт, даже если его
    `turn.open` watcher не видел);
  - остальное отдаётся как есть.
- `settle`: последний run → `releaseHeldTurn(status)`; `held` сбрасывается на любом
  `turn.open`, поэтому в живой родительский ход boundary не уходит (C1).
- `unregister` (деточ run-каталог исчез — retention): освобождает удержанный ход
  (`completed`), чтобы тред не висел «running» без содержимого. Это единственное
  изменение прежнего «detach молча»: удержание без run'ов — orphan.
- `observeDelta` дополнительно считает `provider.error` с `settlesTurn:true` закрытием хода
  (pi-host шлёт его на SDK-ошибку; ассемблер в этом случае делает `finishTurn`), иначе
  `turnOpen` остался бы true и поздние child-closes потерялись бы.
- `__piDelegationObserveDeltas` возвращает (возможно урезанный) батч; tap в патче
  присваивает его обратно в `sendThreadDeltas`.

### 1.2 Патч (`scripts/patch-host.mjs`)

- tap: `{<deltas>=__piDelegationObserveDeltas(<threadId>,<deltas>,"pi-delegation-observe-v2");<deltas>.length!==0&&…}`
  (было — вызов ради побочного эффекта).
- `DEFS_MARKER` → `pi-delegation-defs v3` (изменился инлайненный watcher; старый
  установленный хост должен быть обнаружен);
  `OBSERVE_MARKER` → `pi-delegation-observe-v2` (изменилась вставка tap'а).
- `assertNoStaleDefs`: хост с чужим `pi-delegation-defs vN` → `anchor drift: host carries
  inlined definitions … restore pristine dist/host.js` — иначе `appendDefinitions`
  вставил бы вторую копию модулей рядом со старой.
- `scripts/resync.md`: новые маркеры + предупреждение про stale defs.

### 1.3 host wiring

`watcherFor()` создаёт watcher с `hostTurnOpen: true`: регистрация происходит на
`tool_execution_end` инструмента `subagent`, то есть внутри уже открытого хода, чей
`turn.open` watcher не видел. Без этого первый же батч child-шагов открывал «свой»
`turn.open` и сразу mainRun idle — premature idle, пока родитель ещё работал.

## 2. TDD

RED (новые тесты против **старого** watcher'а из `HEAD`, `git show HEAD:src/delegation-watcher.mjs`):

```
node --test test/delegation-watcher.test.mjs
ℹ tests 21   ℹ pass 14   ℹ fail 7
✖ late child items open in a held background turn released at run terminal
✖ the host turn boundary is held open while the child runs (no close)
✖ a quiet child keeps the turn open and only frees the input
✖ a run dir removed after register detaches the watcher and releases its turn
✖ a host main run in the held turn takes it back and stays open (C1)
✖ a host turn boundary re-holds the turn after the follow-up run ends
✖ host deltas pass through untouched while no run is live
```

GREEN (после реализации, финальный бандл):

```
node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
ℹ tests 61   ℹ pass 61   ℹ fail 0
```

Было 57 на базе (`12 shapes + 20 watcher + 25 patch-host`; `git archive 5a092ca` → 57/57).
Стало 61: watcher 20 → 23, patch-host 25 → 26, shapes 12 без изменений.

Watcher-тесты (23): 1 прежний split («host turn boundary hands a synthetic turn» →
«boundary is held open»), «quiet window releases the turn» → «quiet child keeps the turn
open», два C1-теста объединены в один, detach-тест теперь ждёт release хода, плюс новые:
«host deltas pass through untouched while no run is live», «a boundary holds a turn the
watcher never saw open», «a watcher started inside a host turn attaches to it», «a host turn
boundary re-holds the turn after the follow-up run ends». Остальные (terminal
failed/stopped, ENOENT, process-terminal crash, dispose, параллельные runs, прогресс,
partial line, byte cursor, host wiring, M1) не тронуты и зелёные.

Patch-host: + «the tap must feed the watcher's returned batch to the transport»,
+ «patchHost refuses a host carrying older inlined definitions».

## 3. Resync (pristine → patch → install → check → tests)

```
git show 01e1c9b:dist/host.js > dist/host.js
node scripts/patch-host.mjs
  patched: dist/host.js (pi-delegation-patch v1 + pi-delegation-defs v3)
node --check dist/host.js
bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
  pi-delegation@0.1.0  running
node scripts/patch-host.mjs --check
  ok: anchors unique, pi-delegation-patch v1, pi-delegation-defs v3,
      case edits pi-delegation-case-v3, transport tap, close-session disposal, host wiring present
node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
  ℹ tests 61  pass 61  fail 0
```

Ребандл (`bb plugin install`) сохранил маркеры и присваивающий tap:
`~/.bb/plugin-host-artifacts/pi-delegation/6cc25c0e…/host.mjs` содержит
`function w(){d||x({kind:"turn.mainRun",state:"idle"})}` и
`t=__piDelegationObserveDeltas(e,t,"pi-delegation-observe-v2")`.

`dist/server.js` не трогался; `/opt/bb` — только чтение; `pi-subagents` не менялся.

## 4. Live (pi-треды, BB 0.49.0, провайдер `pi`)

Живые треды: `thr_iruw7ad6kg` (первый прогон, ещё до hostTurnOpen),
`thr_xg6pc3zyjf` (финальный бандл). Модели: родитель `magpie/qwencloud-plus/qwen4-max`,
ребёнок — per-run `model: magpie/qwencloud-plus/qwen3.8-flash`.

Оговорка по окружению: `~/.pi/agent/settings.json` → `subagents.defaultModel =
"polzaai/deepseek/deepseek-v4.1-flash"` после magpie-миграции не резолвится в реестре Pi,
поэтому дефолтный `worker` падал («Unknown subagent model …»). Конфиг Pi не правился —
модель передана per-run параметром `model`.

### 4.1 RUNNING в idle (финальный прогон, `thr_xg6pc3zyjf`)

`bb thread log thr_xg6pc3zyjf --json`, ход `daa4ff009f-t1`:

```
 59 item/started    t1  delegation (bg=true, pending)
 70 item/started    t1  agentMessage          ← «subagent launched», конец main run
 76 turn/mainRun/updated t1 state=idle        ← boundary родителя удержан (turn/completed НЕТ)
 78 item/started    t1  toolCall bash "sleep 90"   ← шаг ребёнка в ТОМ ЖЕ ходе
```

Статус треда в тихой фазе — `active`; `bb agent-graph --thread thr_xg6pc3zyjf`:

```
● holdturn live 7  — pi
└─ ● Запусти ровно один async-сабагент ОДНИМ вызовом tool subage…  — 1 step
   └─ ● sleep 90 then DONE  — Subagent · 1 steps
      └─ ● bash  — sleep 90
```

(`●` = running; до правки шаг и субагент в тишине показывались `■`/interrupted.)

### 4.2 Свободный ввод: queued prompt диспатчится в тихой фазе

Сразу после idle (seq 76): `bb thread queue create thr_xg6pc3zyjf "Ответь … QUEUED-DISPATCHED"`
→ `state: waiting, waitingOn {kind:"thread-busy"}`; через ~8с `bb thread queue list` — пусто
(строки нет), в треде:

```
 80 client/turn/requested  thread
 81 turn/input/accepted    t1     ← ввод принят в УДЕРЖАННЫЙ ход
 82 turn/mainRun/updated   t1 state=running   ← resumeMainRun
 85…100 reasoning + agentMessage «QUEUED-DISPATCHED»
103 turn/mainRun/updated   t1 state=idle      ← снова удержан, ребёнок ещё идёт
```

То есть сообщение не ждало конца run'а ребёнка (он длился ещё ~80с) — диспатч по mainRun idle.

### 4.3 Завершение: completed + ход закрыт

```
111 item/delegation/progress thread '1 step done'
112 item/completed   t1 toolCall bash
114 item/delegation/completed thread delegation status=completed
    summary='state: complete, turns: 2\nTask: выполни bash: sleep 90; …'
115 turn/completed   t1 completed              ← удержанный ход освобождён
116 turn/started     t2                        ← native wake асинхронного pi-subagents
```

Тред `idle`, граф: `✓ … Subagent · 1 steps / ✓ bash — sleep 90`; `bb plugin logs pi-delegation`
— пусто (ни error, ни warn). child opens 1 / closes 1, ходов ровно два (t1 — работа
родителя+ребёнка, t2 — wake), дублей/сирот нет.

### 4.4 Промежуточный прогон (`thr_iruw7ad6kg`, без hostTurnOpen)

Тот же цикл, но стартовая (родительская) пачка успела закрыться до регистрации watcher'а:
`82 turn/completed t8` → `83 turn/started t9` (synthetic) → `84 mainRun idle` →
`89 input/accepted t9` → `90 mainRun running` → `115 mainRun idle` →
`122 delegation completed` → `123 turn/completed t9`. Поведение корректное и до
`hostTurnOpen`; после него удержание идёт в родительском ходе (4.1).

## 5. Остаточные риски

- Удержанный ход, который никто не освободит, если процесс ребёнка живёт вечно
  (pi-subagents сам оборвёт run по своим лимитам) — тред будет «running» с mainRun idle;
  ввод при этом свободен, и следующий пользовательский ход закроет ход. Это цена паттерна
  claude-code (там так же).
- `turn.mainRun` эмитит только мост (pi-host его не шлёт). Если сессия умирает между
  `mainRun idle` и закрытием, `session.ended`/`closeThreadSession` (уже существующие пути)
  закрывают ход и помечают открытые items interrupted.
- Двойной `turn.boundary` от хоста (теоретически) оставит `turnOpen=true` при уже закрытом
  ходе в ассемблере: следующий item.open прикрепится к `currentOrLast` (lastTurnId), а наш
  release-по-settle ассемблер отбросит как boundary без хода. Деградация мягкая, но это
  «не гадаем» — проверить при первом реальном двойном boundary.
- `docs/dev-log/deferred-minors.md` («bounded busy synthetic turn … принято») и
  `docs/dev-log/final-review.md` (C1) описывают прежнее поведение — исторические записи,
  не правились; этот отчёт фиксирует их отмену.
- `dist/app.css` пересобран `bb plugin install` (как и раньше) — коммитится вместе с dist.

## 6. Self-review

- Scope: изменены только `src/delegation-watcher.mjs`, `scripts/patch-host.mjs`,
  `scripts/resync.md`, два тест-файла, `dist/*` (ребандл). `dist/server.js`,
  `/opt/bb`, pi-subagents — нет.
- Никаких новых зависимостей, новых публичных API, спекулятивных настроек.
  `turnQuietMs` удалён вместе с поведением; `hostTurnOpen` — единственная новая опция
  (нужна wiring'у).
- Инъекции переживают ребандл: маркеры — строковые литералы, minified-имена
  (`classify`, `sendThreadDeltas`, `closeThreadSession`) захватываются структурно;
  проверено `--check` на ребандленном `dist/host.js` и в установленном артефакте.
- Тесты: 61/61, включая все прежние регрессии (terminal failed/stopped, ENOENT,
  process-terminal crash, parallel runs, partial line, host wiring, dispose).
- Ветка `holdturn-mainrun`, рабочее дерево чистое, ничего не застейджено.