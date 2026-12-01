# Task 4 Report: Watcher и живые шаги ребёнка

Дата: 2026-12-01. Статус: **DONE_WITH_CONCERNS** (concerns: задокументированные
ограничения — workflow-parallel вне v1 по спису, "interrupted" для child-шагов
в quiet gap, synthetic turns в thread log; отклонений от санкционированного
направления нет).

## Коммиты

| SHA | Subject |
|---|---|
| `6cf66e4` | test: RED for run-dir delegation watcher (child steps, cursor, terminal, parallel runs) |
| `3683117` | feat: run-dir delegation watcher translating child steps into nested item deltas |
| `8c0a024` | feat: treat subagent management actions as generic tool calls (delegationIsManagementCall) |
| `1761fcb` | feat: wire watcher into the host delta transport, narrow subagent classification (case-v3) |
| `cd1bde8` | fix: keep a synthetic background turn for live runs across quiet periods |
| `c5778bd` | feat: bounded synthetic turn (quiet window) so background runs never hold the thread busy |
| `b3cfbdf` | chore: re-bundled dist artifacts with the task-4 watcher patch |
| `e85eb54` | fix: dispose thread watchers on session end, clear timers when the last run leaves |
| `5a01f62` | docs: document the watcher register binding shape |
| (этот файл) | docs: task 4 report |

## Изменённые файлы

- `src/delegation-watcher.mjs` — НОВЫЙ реальный watcher: `createDelegationWatcher({emit, classify, pollIntervalMs, turnQuietMs, progressIntervalMs})`
  → `{register, unregister, dispose, observeHostDeltas}`; run-dir I/O через
  `process.getBuiltinModule("node:fs")` (модуль остаётся без import'ов кроме
  shapes — он инлайнится в бандл, где `require`/ESM-imports нежелательны),
  `fs.watch` + polling fallback (1000 мс), байтовый курсор `events.jsonl`
  (только целые строки, битые JSON-строки пропускаются), терминал по
  `subagent.run.completed` или `status.json` (state ∉ queued/running/paused,
  как `isTerminalAsyncState` в pi-subagents), summary через **`summaryFromRun`**,
  lifecycle `globalThis.__piDelegationRegistrations` (Map, очистка на
  unregister/dispose/терминале).
- `src/delegation-shapes.mjs` — `delegationIsManagementCall(args)` (args.action
  present → management). Сужение классификации.
- `scripts/patch-host.mjs` — case-v3: start-блок гейтит management-вызовы;
  end-блок передаёт `threadId` (контекст транслятора) и open-shape в register;
  tap `sendThreadDeltas` (`pi-delegation-observe-v1`); host wiring
  `__piDelegationSetHost({sendThreadDeltas, classify})`; `DEFS_MARKER` →
  `pi-delegation-defs v2`; `inlineModule` стрипает `import`-строки (defs живут
  в одной scope бандла, shapes инлайнятся первыми); `--check` проверяет taps и
  wiring; capture classifier/sendThreadDeltas структурный (`[\w$]`, `$` тоже).
- `test/delegation-watcher.test.mjs` — НОВЫЙ, 14 тестов (включая host-wiring
  lifecycle: `__piDelegationRegister` + `__piDelegationObserveDeltas` снимают
  watcher треда по `session.ended`).
- `test/patch-host.test.mjs` — 23 ассерта/теста (синтетический transport-стаб,
  eval start/end-инъекций, tap/wiring, management-гейт).
- `test/delegation-shapes.test.mjs` — +2 теста.
- `dist/*` — патч + ребандл bb (server.js НЕ тронут).

## TDD evidence

RED #1 (`6cf66e4`, до `3683117`):

```
import { createDelegationWatcher } from "../src/delegation-watcher.mjs";
SyntaxError: The requested module '../src/delegation-watcher.mjs' does not provide an export named 'createDelegationWatcher'
ℹ tests 1  pass 0  fail 1
```

GREEN #1 — 11 тестов watcher pass (после реализации; итоговый файл — 14 тестов). Далее TDD-итерации
(каждая — падающие тесты → фикс):

- RED «unregister and dispose stop emission» падал из-за повторной регистрации
  на том же run-каталоге (тест исправлен на два каталога);
- RED «an open host turn is reused… / boundary reclaims turn» после смены
  поведения synthetic turn (itemDeltas-фильтр + ассерт
  «turn.open не обгоняет boundary»);
- RED «a quiet child releases the synthetic turn…» до bounded-busy реализации.

Финальный прогон на патченном ребандленном host: `node --test` → **49 tests,
49 pass, 0 fail** (23 patch-host + 12 shapes + 14 watcher). `node scripts/patch-host.mjs --check` → `ok: anchors unique,
pi-delegation-patch v1, pi-delegation-defs v2, case edits pi-delegation-case-v3,
transport tap, host wiring present`.

## Проводка emit (найденный seam)

- Точка приёма дельт: `sendThreadDeltas(threadId, deltas)` →
  `{jsonrpc:"2.0",method:"thread/delta",params:{threadId,deltas}}` (в бандле
  `Kt`/`Et`; строка `deltas:[...t]` уникальна в host.js). Все дельты хоста
  проходят здесь, поэтому tap ставится в начало функции:
  `__piDelegationObserveDeltas(threadId,deltas,"pi-delegation-observe-v1")`.
- Watch-инстанс — один на thread (`watchersByThread`), emit =
  `sendThreadDeltas(threadId,[delta])`. Классификатор ребёнка — классификатор
  самого бандла (`Uf`/`pu`), проброшен через `__piDelegationSetHost(...)`
  в конце defs; захват имён структурный, при ребандле esbuild переименовывает
  их согласованно.
- Дельты: child `item.open {key:{providerItemId:"<runId>:<childCallId>",
  parentRef:callId}, item:<classified>, attach:"currentOrLast"}` и `item.close`
  с тем же ключом; делегация — `item.progress` со `snapshot:{type:"delegation",
  childRef,label,background,summary}` (thread-scoped `item/delegation/progress`)
  и финальный `item.close key {providerItemId:callId}` c `item` delegation
  `background:true` + `summary` (thread-scoped `item/delegation/completed`).
  Тексты/размышления ребёнка не стримятся.

## Ключевое ограничение BB → решение (ruling supervisor'а)

`item.close` не-`threadAttached` элементов без открытого хода ассемблер
**отбрасывает** (`@bb/provider-bridge-protocol/src/assembler/delta-assembler.ts`
`:1418-1433`; threadAttached только backgroundTask/delegation(background);
`attach` есть только у item.open). Значит поздние child-закрытия некуда
положить без хода. Решение (эскалировано, ruling: вариант 2 «bounded busy»):
synthetic background turn, который держится **только пока текут child-события**
и закрывается через `turnQuietMs` (5 с) тишины; открывается заново следующим
batch'ем, всегда закрывается на терминале run. Это claude-code-паттерн
(`buildClaudeTaskOpenDeltas`) с поправкой: фоновая работа не держит тред
busy. В quiet gap делегация продолжает получать thread-scoped progress
(интервал 10 с, `progressIntervalMs`), чтобы карточка показывала живой run.

## Интеграция (фактический вывод)

### Живые шаги (brief step 4, заменяет «тред idle» — ruling)

`thr_cf5jmntujj` (async worker: читает 5 файлов, затем `sleep 30`):

```
$ bb agent-graph --thread thr_cf5jmntujj --json    # во время активной пачки
thread running | 🤖 Запустить async-сабагента с з
turn done      | Запусти один async-сабагента (ag     ← собственный ход родителя завершён
subagent running | Read 5 files, sleep, summarize
tool done | Search / bash / File Read ×4 …

# конец run
subagent done | Read 5 files, sleep, summarize | children: 9
```

`bb thread log` той же сессии:
`item/started delegation:i3 pending` → `item/delegation/progress summary="N
steps done, M running"` (12 событий) → child `item/started/completed
toolCall… parent=<делегация i3>` ×9 → `item/delegation/completed status=completed
summary="state: complete, turns: 10\n…"`. Все turn'ы закрыты
(started=completed=2 в пределах активной фазы; финально ни одного открытого).

### Bounded busy: очередь пользователя не блокируется (главная проверка ruling'а)

`thr_q4nx8sisym` (child `sleep 60`), `bb thread queue create … "просто ответь ок"`
на t+14s:

```
t+7s  turns 4 completed 4 progressEvents 3
t+14s turns 4 completed 4 progressEvents 3
t+21s turns 4 completed 4 progressEvents 4
t+28s turns 4 completed 4 progressEvents 5
t+35s turns 4 completed 4 progressEvents 5
t+42s turns 4 completed 4 progressEvents 6
t+49s turns 5 completed 4 progressEvents 8    ← queued message стартовал новый ход
t+56s turns 6 completed 6 progressEvents 10
```

Тред idle в quiet gap (все turn'ы закрыты), сообщение пользователя стартует,
не дожидаясь конца run. Лог `thr_q4nx8sisym` (seq): t2 = synthetic-ход с первым
child-шагом → quiet close → **t4 = новый ход родителя («ок»), открыт пока ребёнок
спит** → t6 = synthetic-ход с поздними child-событиями: `item/completed
toolCall:i4 parent=i3`, `item/started toolCall:i7 parent=i3`,
`item/delegation/completed summary="state: complete, turns: 3…"`.
Дети вложены в делегацию по `parentToolCallId`, не потеряны и не задвоены
(по одному open/close на шаг), границы делегации расширены до границ детей.

### Foreground / management

`delegationIsManagementCall` (unit-тесты + eval инъекции) — `action:"guide"` /
`list` / `status` / `models` остаются generic tool, реальный запуск
(`task`/`agent`, без `action`) — delegation. Foreground-путь Task 3 не тронут
(тесты patch-host зелёные, включая `foreground success closes with summary`).

### Выживание после ребандла (`bb plugin reload pi-delegation`, esbuild minify+keepNames)

В ребандленном `dist/host.js`: `"pi-delegation-case-v3"` ×1,
`pi-delegation-defs v2` ×1, `pi-delegation-observe-v1` ×1, `__piDelegationPatch`
×1; keepNames-аннотации: `delegationShapeFromArgs`, `delegationIsManagementCall`,
`runBindingFromResult`, `summaryFromResult`, **`summaryFromRun`**, `createDelegationWatcher`,
`__piDelegationRegister`, `__piDelegationObserveDeltas`, `__piDelegationSetHost`
— по 1 каждой (требование 1: `summaryFromRun` вернулась в бандл, т.к. watcher её
вызывает). Case-блоки после ребандла:

```
start: …P.data.toolName==="subagent"&&!lW(P.data.args)&&(N=sW(P.data.toolCallId,P.data.args))…
end:   if(P.data.toolName==="subagent"&&ue&&ue.type==="delegation")if(ue.background){let Ug=uW(P.data.result);
       if(Ug)return kW({...Ug,shape:ue},P.data.toolCallId,T.threadId,"pi-delegation-case-v3"),[]}…
tap:   function Et(e,t){_W(e,t,"pi-delegation-observe-v1"),t.length!==0&&Lg({…deltas:[...t]…})}
wiring: SW({sendThreadDeltas:Et,classify:pu})
```

`bb plugin logs pi-delegation` — 0 строк error/warn. Провайдер `pi-graph` работает
(все интеграционные треды — ходы, инструменты, settlement). Финальный smoke после
последней ресинхронизации (`thr_cijqwiszkd`, child `sleep 8`): child `item/started
toolCall pending parent` → `item/completed completed parent` → `item/delegation/completed
summary="state: complete, turns: 2…"` → все turn'ы закрыты (started=completed),
0 строк error/warn в логах плагина.

## Отклонения / наблюдения / риски

1. **Synthetic turn** — санкционированное решение (варианты 1/2 эскалированы,
   ruling: bounded busy). Следствия в треде: короткие «Automatic turn» на каждую
   пачку child-событий; в quiet gap child-шаги рендерятся как `interrupted` (BB
   рендерит pending-элементы закрытого хода так) — известное косметическое
   ограничение; делегация-карточка в это время живая (thread-scoped progress).
2. **Workflow-parallel не покрыт (fase 2 по спису).** В pi-subagents 0.90
   multi-child запуски идут workflow-скриптом: корневой run-dir содержит только
   `subagent.workflow.*`/`subagent.child-status`, а tool-события детей лежат в
   отдельных run-каталогах. Поэтому параллельный prompt даёт делегацию с
   progress/completed, но без child-шагов. Попытка переключить окружение на
   `disabledFeatures:["workflow-scripts"]` успеха не дала (модель всё равно
   вызвала workflow-скрипт); пользовательский
   `~/.pi/agent/extensions/subagent/config.json` удалён — окружение восстановлено
   (файла не было изначально). Вместо этого «2+ шага под одной делегацией»
   доказаны: (а) 9 child-шагов плоским списком в `thr_cf5jmntujj`; (б) unit-тест
   «parallel runs keep their own parentRef and provider id prefixes» (два
   одновременных run с разными callId/runId на одном thread).
3. **Тайминги synthetic turn** — `turnQuietMs` 5 с, `progressIntervalMs` 10 с
   захардкожены константами модуля (конфигурируемы в фабрике, но не через
   плагин-конфиг). Если станет шумно/тихо — это точки настройки.
4. **ENOENT-терпимость** полная (stat/read/watch в try/catch, ретрай по polling);
   unit-тест «missing run dir is tolerated until it appears».
5. `dist/app.css`/`app.js` переписаны ребандлом bb (обычный write-back), как и в
   Task 3; `dist/server.js` (env-фикс Task 1) не тронут.
6. Восстановление watcher'ов после рестарта хоста (`.active-runs/`) не
   реализовано — по спису «builder's call», отложено (текущий бридж живёт в
   daemon-процессе и переживает idle; рестарт хоста/перезагрузка плагина
   снимает watcher'ы, незакрытые делегации остаются pending).

## Next step

Task 5: ENOENT/retention-тест, очистка на thread/stop и shutdown (`session.ended`
в tap уже снимает watcher'ы треда), плюс решение по восстановлению из
`.active-runs/`. Механика ресинхронизации после правок watcher/shapes:
`git show 01e1c9b:dist/host.js > dist/host.js` → `node scripts/patch-host.mjs` →
`bb plugin reload pi-delegation` → `node scripts/patch-host.mjs --check` →
`node --test` (без аргументов-каталогов: node v23 quirk).