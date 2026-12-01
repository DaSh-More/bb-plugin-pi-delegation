# Task 3 Report: Открытие делегации, привязка к run, foreground-карточка

Дата: 2026-12-01. Статус: **DONE_WITH_CONCERNS** (concerns = задокументированная
вынужденная сверка brief↔реальность + наблюдения за management-action вызовами;
продуктовых отклонений от spec/Q6 нет).

## Коммиты

| SHA | Subject |
|---|---|
| `69163b9` | test: RED for subagent delegation case-block edits and inlined definitions |
| `ff6688d` | feat: subagent delegation open + run binding + foreground completed card |
| `5f75eec` | chore: apply delegation case-block patch to dist/host.js, re-bundled artifacts |
| `a0797dd` | test: RED for foreground summary without run binding, case-edits versioning |
| `4fe0c68` | fix: foreground delegation summary gated on isError (foreground receipts lack asyncDir); version case edits |
| `6b397fd` | chore: re-apply case-v2 delegation patch from pristine base, re-bundled artifacts |
| (этот файл) | docs: task 3 report |

Итерация v1 (`ff6688d`/`5f75eec`) реализовала brief step 2 буквально; интеграция
показала, что foreground-квитанции не содержат `details.asyncDir` (см. «Ключевая
находка»), поэтому v2 (`a0797dd`→`4fe0c68`→`6b397fd`) скорректировала ветвление.
Обе итерации — TDD.

## Изменённые файлы

- `scripts/patch-host.mjs` — case-правки start/end блоков, инлайн shapes+watcher,
  `DEFS_MARKER`, `CASE_EDITS_VERSION`, drift-детекция устаревших правок.
- `src/delegation-watcher.mjs` — НОВЫЙ: заглушка `__piDelegationRegister(binding,
  toolCallId, caseVersion)` (side-effect push в `globalThis.__piDelegationRegistrations`,
  чтобы esbuild не инлайнил/не вырезал; Task 4 заменит тело на реальный watcher).
- `test/patch-host.test.mjs` — 18 тестов (6 Task 2 сохранены, 12 новых: строковые
  ассерты brief step 1 + eval-тесты сгенерированной инъекции на реальных payload'ах).
- `test/fixtures/pristine-translator.txt` — НОВЫЙ: замороженный pristine-срез
  translator-switch (1492 B) из ребандленного host до Task 3; синтетический baseHost
  для юнитов (post-rebundle host текстово «распатчить» назад невозможно).
- `dist/host.js` (+ `.map`, `app.js`, `host.meta.json`) — патч скриптом + ребандл bb.
- `dist/server.js` НЕ тронут (env-фикс Task 1). `src/delegation-shapes.mjs` НЕ изменён.

## Реализация (инъекции)

Якоря Task 2 без изменений (`case"tool_execution_start":{let` / `…"end":{let`,
count=1). Минифицированные имена НЕ хардкодятся: захватываются структурным regex
(`\w+` + backreference на стабильные `.data.toolName/.args/$?.cwd`), несовпадение →
громкий `anchor drift`. Идемпотентность case-правок — по строковому литералу
`"subagent"` в блоке (0 вхождений в pristine; литералы переживают минификацию).

**Start-блок** (перед `return` — перезапись shape до сохранения в реестр и item.open):

```js
if(A.data.toolName==="subagent")z=delegationShapeFromArgs(A.data.toolCallId,A.data.args);
```

**End-блок** (v2, перед `return[`; `xe` — итоговый shape из реестра открытых
элементов, режим по его флагу `background`, не по тексту квитанции):

```js
if(A.data.toolName==="subagent"&&xe&&xe.type==="delegation"){
  if(xe.background){
    let __piBinding=runBindingFromResult(A.data.result);
    if(__piBinding){__piDelegationRegister(__piBinding,A.data.toolCallId,"pi-delegation-case-v2");return[]}
  }else if(!A.data.isError){
    xe={...xe,summary:summaryFromResult(A.data.result)}
  }
}
```

Матрица поведения: background+binding → register + `return[]` (делегация остаётся
открытой, close не эмитится); foreground+успех → summary на close-дельте (assembler:
`buildDelegationItem` читает `shape.summary` → turn-scoped `item/completed` с
summary); binding null (ошибка запуска, `details:{}`) → fall-through на обычный
close (failed-делегация, без watcher, без orphan — Review Focus 3); не-subagent →
не трогается. Foreground summary гейтится на `!isError`, а не на binding — см.
«Ключевая находка».

**Definitions**: shapes-модуль и watcher инлайнятся TOP-LEVEL (не IIFE — иначе
case-блоки их не видят), `export ` стрипается (`/^export /gm`); функции вызываются
case-блоками → referenced → переживают tree-shaking. Сентинели: `globalThis.
__piDelegationPatch="pi-delegation-patch v1"` (Task 2, не дублируется если уже
впечен) + `globalThis.__piDelegationDefs="pi-delegation-defs v1"` (гейт definitions
— отделён от PATCH_MARKER, т.к. переходный host Task 2 имел marker без shapes).

**Версионирование case-правок**: `"pi-delegation-case-v2"` передаётся строковым
3-м аргументом в `__piDelegationRegister` (литерал переживает минификацию). Блок с
`"subagent"`, но без текущей версии → `anchor drift: … older version — restore
pristine dist/host.js and re-run the patch` (громко, не молча). Ресинхронизация
при изменении формы инъекций: `git show <pristine-commit>:dist/host.js > dist/host.js`
→ `node scripts/patch-host.mjs` → `bb plugin reload pi-delegation`.

## Ключевая находка (вынужденная сверка brief↔реальность)

Эмпирически (pi-child сессия `~/.bb/pi-bridge-sessions/pi_acd57964-….jsonl`,
pi-subagents 0.90.0): **foreground-квитанция НЕ содержит `details.asyncDir`** —
`details = {mode:"single", runId, results:[{finalOutput:"42",…}], artifacts,
mission, totalChildUsage, …}`; `asyncDir`/`asyncId` есть только у async-квитанций
(`src/runs/background/async-execution.js:2185`). `runBindingFromResult` (Task 2,
принята) требует runId+asyncDir → для foreground binding ВСЕГДА null → буквальная
логика brief step 2 («binding null → обычный close») лишила бы foreground-карточку
summary, что противоречит brief step 3 expected и spec («foreground … закрывается
с summary из результата (details.results / текст)», решение владельца Q6).
Сверка без изменения продукта: ошибка запуска детектируется по `isError`
(у реальных ошибок запуска `details:{}` + `isError:true`), binding остаётся
гейтом background-регистрации. Подтверждено eval-тестами на реальных payload'ах
и живой интеграцией (ниже). Сообщено supervisor'у progress-update'ом.

## TDD evidence

RED #1 (после `69163b9`, до `ff6688d`) — 6 тестов Task 2 зелёные, 7 новых красные:

```
✔ anchors are unique … ✔ patchHost keeps both anchors … ✔ idempotent ×2 ✔ drift ×1
✖ start block opens a delegation shape for subagent
✖ end block binds the run: foreground summary, background register
✖ definitions are inlined top-level with exports stripped
✖ case edits are applied exactly once (subagent sentinel)
✖ the real watcher module defines the register stub and gets inlined
✖ real dist/host.js is patched or patchable, and the result is idempotent
✖ patchHost throws /anchor drift/ when start-block inner structure drifts
ℹ tests 13  pass 6  fail 7
```

GREEN #1: 13/13. RED #2 (после `a0797dd`, до `4fe0c68`) — ровно 3 новых красных:

```
✖ end injection: foreground success closes with summary (no binding required)
✖ end injection: background success registers the watcher and stays open   (version arg)
✖ case edits of an older version throw /anchor drift/ instead of silently staying
ℹ tests 18  pass 15  fail 3
```

GREEN #2 (финал, на ребандленном host): `node --test` → **28 tests, 28 pass, 0 fail**
(18 patch-host + 10 delegation-shapes). Примечание: `node --test test/` (аргумент-
каталог) в node v23 падает MODULE_NOT_FOUND-quirk'ом — использовать `node --test`
(без аргументов) или явные пути файлов.

## Выживание после ребандла (bb plugin reload, esbuild minify:true keepNames:true)

`bb plugin reload pi-delegation` → `{"ok":true,…,"status":"running"}`. В
ребандленном `dist/host.js`:

- `"subagent"` ×2 (оба блока), `"pi-delegation-case-v2"` ×1, `__piDelegationDefs`
  ×1, `__piDelegationPatch` ×1;
- keepNames-аннотации: `"delegationShapeFromArgs"`, `"runBindingFromResult"`,
  `"summaryFromResult"`, `"__piDelegationRegister"`, `"labelFromArgs"`, `"cap"` — ×1
  каждая (`summaryFromRun` вырезана как неиспользуемая — вернётся, когда watcher
  Task 4 начнёт её вызывать);
- START (имена переминифицированы A→O, z→M, структура intact):
  `O.data.toolName==="subagent"&&(M=Q5(O.data.toolCallId,O.data.args)),w(b(T,…),{shape:M,…})`
  — перезапись shape ДО сохранения в реестр ✓;
- END: `if(O.data.toolName==="subagent"&&ue&&ue.type==="delegation")if(ue.background)
  {let Ug=tW(O.data.result);if(Ug)return rW(Ug,O.data.toolCallId,"pi-delegation-case-v2"),[]
  }else O.data.isError||(ue={...ue,summary:nW(O.data.result)});` — esbuild свернул
  else-if, семантика идентична ✓;
- повторный `node scripts/patch-host.mjs` → `unchanged` (идемпотентно на
  ребандленном host) ✓; `--check` → `ok: anchors unique, marker present, defs
  present, case edits present` ✓; юниты 28/28 на ребандленном host ✓.

## Интеграция (brief steps 3–4, фактический вывод)

### Step 3 — foreground (тест ж): `thr_pxr98c2s9w`

Prompt (verbatim brief): «Вызови subagent с async:false, agent worker, task: верни
число 42. Дождись результата и заверши ход». Модель сделала 3 subagent-вызова
(первый — реальная ошибка запуска модели из-за stale model-registry конфига среды,
второй — management-action `guide`, третий — успешный foreground):

```
$ bb thread log thr_pxr98c2s9w --json | jq …
{seq:27, item/started,   i2,  status:pending,   bg:false}
{seq:28, item/completed, i2,  status:failed,    bg:false}   ← ошибка запуска: details:{}, isError:true
{seq:35, item/started,   i4,  status:pending,   bg:true}    ← action:"guide" (details.mode:"management")
{seq:36, item/delegation/completed, i4, status:completed, bg:true, scope:thread}  ← binding null → fall-through
{seq:98, item/started,   i15, status:pending,   bg:false}
{seq:109,item/completed, i15, status:completed, bg:false, scope:turn,
         summary:"Run fan-out: 1/64 used, 63 remaining\n42\n\nThe task is a pure answer request…"}
```

`bb agent-graph --thread thr_pxr98c2s9w --json`:

```
{i2: error, output:null} {i4: done} {i15: done, output:"Run fan-out: …\n42\n…"}
```

Expected brief step 3 — **ВЫПОЛНЕНО**: завершённая delegation-карточка (i15) со
summary, содержащим результат ребёнка («42»); узел kind "subagent" status done с
output=summary; watcher не создавался (binding null на всех трёх вызовах →
`__piDelegationRegister` не вызывалась; fs.watch отсутствует by construction —
заглушка); `bb plugin logs pi-delegation` — 0 строк error/warn/fail. Обычный
tool-поток не затронут: commandExecution ×6, fileRead, reasoning, agentMessage —
как до патча (проверка spec «г»). Между seq 98→109 идут `item/toolCall/progress`
— это update-потек РОДИТЕЛЬСКОГО tool-вызова (текст квитанции «(running…)»),
не шаги ребёнка (Q6: live-шагов у foreground нет).

### Step 4 — async-открытие: `thr_e33dgaus8p`

Prompt (verbatim brief): «Запусти async-сабагента worker с задачей: перечисли файлы
в /tmp и верни список. Заверши ход, не дожидась».

```
{seq:36, item/started, i5, status:pending, bg:true, label:"List /tmp files"}
— completed-события НЕТ: делегация открыта, close не эмитирован (return[])
```

Квитанция в pi-child сессии (`pi_e8f020da-….jsonl`): `details:{runId:"f24ff8fa-…",
asyncDir:"/tmp/pi-subagents-uid-1000/async-subagent-runs/f24ff8fa-…", mode:"single"}`
→ binding НЕ null → ветка register+`return[]` (единственный путь без close-дельты —
прямое свидетельство вызова заглушки). Run-каталог ребёнка: `status.json`
`{runId:"f24ff8fa-…", state:"running"→позже "complete", turnCount:13, toolCount:12,
sessionId:"…pi_e8f020da-….jsonl"}` — ребёнок реально работал и завершился; карточка
остаётся открытой (pending) — закроет watcher Task 4. Ребёнок НЕ виден как шаги ✓.
Graph-узел i5 после конца хода отображается "interrupted" — так BB-граф рендерит
background-делегацию без progress/completed-потока после конца хода; work row в
thread log при этом открыт (running) — соответствует expected brief («статус
running»). Живой статус в графе появится с progress-событиями Task 4.

### Step 4 — ошибка запуска (Review Focus 3): тот же тред, 2-й prompt

«Вызови subagent с agent: несуществующий-агент, task: тест» (доставлен через
`bb thread queue create` → авто-send по idle):

```
toolResult: isError, details:{}, text:"Unknown agent: несуществующий-агент…"
{seq:57, item/started,              i9, status:pending, bg:true, label:"тест"}
{seq:58, item/delegation/completed, i9, status:failed,  bg:true, scope:thread}
```

Graph: `{i9: error}`. Expected — **ВЫПОЛНЕНО** по варианту brief «или delegation
со статусом failed»: карточка закрыта (не orphan в running), watcher не
зарегистрирован (binding null), ошибок в логах плагина нет.

## Отклонения / наблюдения / риски

1. **Foreground summary гейтится `!isError`, не binding** — вынужденная сверка
   (см. «Ключевая находка»); поведение = spec + Q6 + expected step 3. Краткое
   уведомление supervisor'у отправлено (progress_update).
2. **Management-вызовы subagent (action:"guide"/"list" и т.п.) тоже открывают
   delegation-карточку** (toolName тот же; async не указан → background:true;
   binding null → сразу закрывается completed, thread-scoped). Не ломает ничего
   (карточка закрыта, watcher нет), но семантически это не делегация. Brief не
   исключает action-вызовы; сужение классификации (напр. по `details.mode===
   "management"` или наличию `args.task/agent`) — кандидат на решение владельца
   в Task 4/фазе 2, здесь НЕ делал (нет мандата).
3. `summaryFromRun` вырезана ребандлом как неиспользуемая — вернётся автоматически,
   когда Task 4 начнёт её вызывать (keepNames/tree-shaking симметричны).
4. Ресинхронизация при смене формы инъекций = restore pristine dist из git +
   re-patch (см. «Версионирование»); устаревшие правки детектируются громко.
5. Первая foreground-ошибка запуска в обоих тредах — «Unknown subagent model
   'magpie/qwencloud-token-plan/…'» — артефакт model-конфига среды, НЕ патча
   (повторный вызов модели без явного model-параметра успешен). Заодно дала
   настоящий кейс Review Focus 3.
6. `dist/app.js` переписан ребандлом (нормальный write-back path-установки по
   README) — закоммичен вместе с артефактами.

## Next step

Task 4: реальный watcher вместо заглушки `__piDelegationRegister` (fs.watch +
polling `status.json`/`events.jsonl` run-каталога, байтовый курсор, трансляция
child-событий с `providerItemId=<runId>:<childCallId>`, `parentRef=callId`,
thread-scoped progress/completed, summary через `summaryFromRun`, очистка на
shutdown/ENOENT). Механика ресинхронизации (любая замена watcher/shapes после
ребандла): restore pristine `dist/host.js` из git (`git show 01e1c9b:dist/host.js
> dist/host.js`) → `node scripts/patch-host.mjs` → `bb plugin reload pi-delegation`
→ bump `CASE_EDITS_VERSION`/`DEFS_MARKER` только если меняется форма инъекций или
нужна громкая детекция устаревших артефактов (in-place доинлайн новых definitions
в ребандленный host НЕ работает: старые копии переименованы минификатором и всё
ещё referenced, новые легли бы мёртвым кодом).
