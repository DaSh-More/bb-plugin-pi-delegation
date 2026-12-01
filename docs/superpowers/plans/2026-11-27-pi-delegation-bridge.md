# Pi Delegation Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сделать сабагенты pi-subagents видимыми в BB-тредах на провайдере pi: карточка делегации в ленте + живой узел с шагами ребёнка в Agent Graph.

**Architecture:** Форк встроенного provider-pi как path-плагин `pi-delegation`: текстовый патч minified dist/host.js (якорные правки двух case-блоков delta-транслятора + инлайн watcher-модуля), watcher читает run-каталоги pi-subagents и эмитит delegation/child-дельты. Поэтапно: provider id `pi-graph` для безопасной проверки, затем перехват id `pi` через отключение builtin.

**Tech Stack:** Node.js (node:test для юнитов, без фреймворков), JavaScript ESM, bb CLI 0.49.0 / plugin SDK 0.6.132, патч-скрипт на node:fs.

**Spec:** `docs/superpowers/specs/2026-11-27-pi-delegation-bridge-design.md` (в workspace треда thr_qtnbwj29aq; исполнитель читает оба документа).

## Global Constraints

- BB 0.49.0, plugin SDK 0.6.132; engines манифеста: `bb >=0.47`, `bbPluginSdk >=0.6.86`.
- Без sudo, без записи в `/opt/bb` (читать можно); без изменений в pi-subagents.
- Plugin id: `pi-delegation` (пакет `bb-plugin-pi-delegation`); provider id: `pi-graph` на этапах 0–1, `pi` на этапе 2.
- Репозиторий форка: `/home/danila/projects/bb-plugin-pi-delegation` (git init в Task 1).
- Юниты: `node --test`, фикстуры run-каталогов в `test/fixtures/`; никаких новых зависимостей.
- Патч идемпотентен и отказывает громко при drift (несовпадение якорей).
- Откат каждого этапа — одна команда (задокументирован в Task 6).
- Источник истины по run-каталогам: `/tmp/pi-subagents-uid-<uid>/async-subagent-runs/<runId>/` (`status.json`, `events.jsonl`, `output-0.log`, `process-terminal.json`).

## Review Focus

1. **Поздние child-события во время нового хода родителя:** `attach:"currentOrLast"` выберет текущий ход — дети обязаны вкладываться в старую делегацию по parentToolCallId, не теряться. Тест: Task 4, шаг 7.
2. **Retention удалил run-каталог посреди слежения:** ENOENT не должен ронять бридж или спамить ошибками; watcher тихо снимается. Тест: Task 5, шаг 2.
3. **Неудачный запуск subagent (error result, без details):** делегация закрывается как обычный вызов, без orphan-карточки и без watcher. Тесты: Task 2 шаг 1 (shapes: error → null) + Task 3 шаг 4 (интеграция: запуск с несуществующим агентом).
4. **Drift после обновления BB:** патч-скрипт отказывает с понятной ошибкой, а не патчит не то. Тест: Task 2, шаг 4.
5. **Несколько параллельных async-запусков в одном треде:** реестр watcher по callId, child-элементы не пересекаются между run. Тест: Task 4, шаг 4.

---

### Task 1: Пакет форка и установка (этап 0, gate)

**Files:**
- Create: `/home/danila/projects/bb-plugin-pi-delegation/package.json`
- Create: `/home/danila/projects/bb-plugin-pi-delegation/dist/` (копия built-in dist)
- Create: `/home/danila/projects/bb-plugin-pi-delegation/README.md` (назначение, статус этапа, откат)

**Interfaces:**
- Consumes: built-in пакет `/opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/` (только чтение).
- Produces: установленный плагин `pi-delegation` с провайдером `pi-graph`; рабочий путь установки, зафиксированный в README (какой fallback сработал).

- [ ] **Step 1: Создать репозиторий и скопировать пакет**

```bash
mkdir -p /home/danila/projects/bb-plugin-pi-delegation
cd /home/danila/projects/bb-plugin-pi-delegation && git init
cp -r /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist ./dist
cp -r /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/icons ./icons
```

- [ ] **Step 2: Написать манифест**

`package.json`: имя `bb-plugin-pi-delegation`, version 0.1.0, private, type module, engines из Global Constraints; `bb`: name "Pi Delegation [Experimental]", description, branding.icon "./icons/pi.svg", `experimental_providers: [{kind:"agent", id:"pi-graph", displayName:"Pi (delegation)"}]`, server/app/host указывают на `./dist/server.js`, `./dist/app.js`, `./dist/host.js`. Зависимости: убрать все workspace:* (bundle самодостаточен, SDK externalized); оставить пустой `dependencies: {}`. Секцию scripts/prepare:bundled убрать.

- [ ] **Step 3: Установить и проверить загрузку**

Run: `bb plugin install /home/danila/projects/bb-plugin-pi-delegation`
Expected: установка проходит (path-сборка из dist-точек входа), `bb plugin list` показывает `pi-delegation` running.
Если сборка падает — fallback'и по спеку в порядке: (а) git-установка из локального репозитория (`git add -A && git commit`, затем `bb plugin install git:file:///home/danila/projects/bb-plugin-pi-delegation` — проверить точный синтаксис через `bb plugin install --help`); (б) минимальная TS-обёртка `host.ts` = re-export dist/host.js, аналогично server/app; (в) СТОП-доклад владельцу, если без sudo не обойтись. Зафиксировать сработавший путь в README.

- [ ] **Step 4: Проверить провайдер вживую**

Run: `bb thread spawn --project proj_personal --provider pi-graph --prompt "Ответь одним словом: работает" --json` (точный синтаксис через `bb thread spawn --help`; environment — personal workspace).
Expected: тред создаётся, ход выполняется, `bb thread output <id>` содержит ответ; `bb agent-graph --json` показывает тред с провайдером pi-graph. Мета: `dist/host.meta.json` после сборки содержит pluginId `pi-delegation` (не provider-pi).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: fork provider-pi as pi-delegation plugin, provider pi-graph"
```

---

### Task 2: Shapes-модуль и патч-инфраструктура

**Files:**
- Create: `src/delegation-shapes.mjs`
- Create: `scripts/patch-host.mjs`
- Test: `test/delegation-shapes.test.mjs`, `test/patch-host.test.mjs`

**Interfaces:**
- Consumes: `dist/host.js` форка (копия built-in), якоря `case"tool_execution_start":` и `case"tool_execution_end":` (уникальные строки в delta-трансляторе).
- Produces:
  - `delegationShapeFromArgs(toolCallId: string, args: object) → {type:"delegation", childRef: string, label: string, background: boolean}`
  - `runBindingFromResult(result: unknown) → {runId: string, asyncDir: string, mode: string} | null`
  - `summaryFromResult(result: unknown) → string`
  - `summaryFromRun(status: object|null, outputTail: string) → string`
  - `patchHost(source: string, watcherSource: string) → string` (бросает Error с текстом "anchor drift" при несовпадении якорей; идемпотентен: повторный вызов на уже патченном источнике возвращает его без изменений)
  - CLI: `node scripts/patch-host.mjs` патчит `dist/host.js` на месте (инлайн `src/delegation-watcher.mjs` + правки case-блоков; маркер `/* pi-delegation-patch v1 */`).

- [ ] **Step 1: Написать падающие тесты shapes**

`test/delegation-shapes.test.mjs` (node:test + assert):
- `delegationShapeFromArgs("call-1", {task:"посчитай файлы", label:"Счёт", async:true})` → childRef "call-1", label "Счёт", background true.
- Без label: label = первые 60 символов task; `async:false` → background false; отсутствие async → background true.
- `runBindingFromResult({content:[{type:"text",text:"Async: worker [abc]"}], details:{mode:"single", runId:"abc", asyncDir:"/tmp/x/abc", asyncId:"abc"}})` → {runId:"abc", asyncDir:"/tmp/x/abc", mode:"single"}.
- `runBindingFromResult({content:[...]})` без details → null; error-result → null.
- `summaryFromResult` извлекает текст content; `summaryFromRun({state:"completed",turnCount:3}, "хвост лога")` содержит хвост; null-status → непустая строка-заглушка.

Run: `node --test test/delegation-shapes.test.mjs`
Expected: FAIL (модуль не существует).

- [ ] **Step 2: Реализовать shapes**

`src/delegation-shapes.mjs`: чистые функции без импортов кроме node:fs/path (не нужны). Тело — извлечение полей по сигнатурам выше; label обрезается по границе слова, summary ограничен 2000 символов.

Run: `node --test test/delegation-shapes.test.mjs`
Expected: PASS.

- [ ] **Step 3: Написать падающие тесты патч-скрипта**

`test/patch-host.test.mjs`:
- `patchHost` на копии реального `dist/host.js` (читать из форка) находит оба якоря, результат содержит маркер и оба якоря сохранены.
- Идемпотентность: `patchHost(patched, w) === patched`.
- Drift: источник с вырезанным якорем → throw /anchor drift/.
- Инлайн watcher: результат содержит源码 watcher-модуля (маркер функции `createDelegationWatcher`).

Run: `node --test test/patch-host.test.mjs`
Expected: FAIL.

- [ ] **Step 4: Реализовать патч-скрипт**

`scripts/patch-host.mjs`: читает dist/host.js, проверяет уникальность каждого якоря (ровно 1 вхождение; 0 или >1 → "anchor drift"), вставляет вызовы shapes/watcher в case-блоки (сами правки — Task 3/4; сейчас — инфраструктура + маркер + инлайн модуля-заглушки watcher, если файл есть), пишет атомарно (tmp+rename). CLI-режим: `node scripts/patch-host.mjs [--check]` (`--check` — только drift-проверка, exit 1 при drift).

Run: `node --test test/patch-host.test.mjs`
Expected: PASS.

- [ ] **Step 5: Применить патч и проверить неу_regression**

Run: `node scripts/patch-host.mjs && bb plugin install /home/danila/projects/bb-plugin-pi-delegation` (переустановка пути), затем ход в pi-graph треде как в Task 1 step 4.
Expected: провайдер работает как до патча (поведение ещё не меняется).

- [ ] **Step 6: Commit**

```bash
git add src scripts test && git commit -m "feat: delegation shapes + anchor patch infrastructure with drift detection"
```

---

### Task 3: Открытие делегации, привязка к run, foreground-карточка

**Files:**
- Modify: `scripts/patch-host.mjs` (правки case-блоков)
- Modify: `dist/host.js` (через патч-скрипт, не вручную)
- Test: `test/patch-host.test.mjs` (дополнить), интеграционная проверка в pi-graph треде.

**Interfaces:**
- Consumes: `delegationShapeFromArgs`, `runBindingFromResult`, `summaryFromResult` (Task 2); якорные case-блоки `tool_execution_start`/`tool_execution_end` в host.js.
- Produces: патченный транслятор: subagent → delegation item open на start; на end — foreground close с summary либо регистрация watcher (заглушка register до Task 4: патч вызывает `__piDelegationRegister(binding, callId)`, которую Task 4 заменит на watcher).

- [ ] **Step 1: Дополнить тесты патча**

В `test/patch-host.test.mjs`: патченный источник содержит `delegationShapeFromArgs` в блоке start и `runBindingFromResult` в блоке end; маркер `__piDelegationRegister` присутствует.
Run: `node --test test/patch-host.test.mjs` → FAIL (новые ассерты).

- [ ] **Step 2: Реализовать правки case-блоков в патч-скрипте**

Патч вставляет в `case"tool_execution_start":` перед существующей классификацией: если toolName === "subagent" → shape = delegationShapeFromArgs(toolCallId, args), остальной путь item.open без изменений. В `case"tool_execution_end":` для subagent: binding = runBindingFromResult(result); режим определяется по флагу background уже открытого shape (транслятор хранит его в реестре открытых элементов — найти по коду), не по тексту квитанции: background true → `__piDelegationRegister(binding, toolCallId)`; background false → item.close с summary = summaryFromResult(result). Ошибка запуска (binding null) → обычный close без делегации-специфики (Review Focus 3). Точные имена минифицированных переменных внутри case-блоков исполнитель определяет по коду (они локальны для блока); патч-скрипт проверяет их наличие как часть якорной проверки.

Run: `node --test test/patch-host.test.mjs` → PASS.

- [ ] **Step 3: Интеграционная проверка foreground (тест ж спека)**

Применить патч, переустановить плагин. В pi-graph треде (prompt): «Вызови subagent с async:false, agent worker, task: верни число 42. Дождись результата и заверши ход».
Run: `bb thread log <id> --json` → найти work row workKind "delegation" со status completed и summary, содержащим результат ребёнка; `bb agent-graph --thread <id> --json` → узел kind "subagent" status done.
Expected: завершённая карточка делегации есть, watcher не создавался (нет висящих fs.watch — проверяется по отсутствию ошибок в логах плагина).

- [ ] **Step 4: Интеграционная проверка async-открытия и ошибки запуска (часть теста а, Review Focus 3)**

В pi-graph треде: «Запусти async-сабагента worker с задачей: перечисли файлы в /tmp и верни список. Заверши ход, не дожидась».
Run: `bb thread log <id> --json` → work row workKind "delegation", background true, статус running (или completed к моменту проверки).
Expected: делегация открыта; ребёнок не виден как шаги (Task 4), но карточка есть.
Затем prompt: «Вызови subagent с agent: несуществующий-агент, task: тест». Expected: ошибка запуска, work row закрыт как обычный вызов (или delegation со статусом failed), без висящего watcher и без orphan-карточки в running.

- [ ] **Step 5: Commit**

```bash
git add scripts test dist && git commit -m "feat: subagent delegation open + run binding + foreground completed card"
```

---

### Task 4: Watcher и живые шаги ребёнка

**Files:**
- Create: `src/delegation-watcher.mjs`
- Modify: `scripts/patch-host.mjs` (замена заглушки register на watcher, проводка emit)
- Test: `test/delegation-watcher.test.mjs`, `test/fixtures/run-a/` (фикстура run-каталога)

**Interfaces:**
- Consumes: `delegationShapeFromArgs`/`summaryFromRun` (Task 2); run-каталог pi-subagents; delta-потребитель host.js (функция приёма дельт — определить по коду при проводке, шаг 5).
- Produces:
  - `createDelegationWatcher({emit: (delta: object) => void, classify?: (toolName: string, args: unknown) => object, pollIntervalMs?: number}) → {register(binding: {runId, asyncDir, mode}, callId: string): void, unregister(callId: string): void, dispose(): void}`
  - `classify` — инъекция классификатора: патч пробрасывает существующий классификатор bundle (как требует спек), юниты используют упрощённый default (bash → command, edit/write → fileChange, прочее → tool).
  - Дельты watcher: child item.open/item.close `{key:{providerItemId:"<runId>:<childCallId>", parentRef:callId}, attach:"currentOrLast", item:<classified shape>}`; делегация completed — item.close по key providerItemId=callId с item delegation background:true и summary.
  - Патч: `__piDelegationRegister` = watcher.register; emit проброшен в delta-потребитель бриджа.

- [ ] **Step 1: Написать падающие тесты watcher**

`test/delegation-watcher.test.mjs` (node:test, фикстуры во временных каталогах):
- register + дописывание `events.jsonl` (строки tool_execution_start/end с toolName bash) → emit получает item.open с providerItemId "<runId>:<callId>", key.parentRef = callId, attach "currentOrLast", затем item.close.
- Курсор: повторный тик не эмитит старые события повторно.
- Терминал: `subagent.run.completed` в events.jsonl → item.close делегации с summary; watcher снимается (повторные события не эмитятся).
- Параллельные run (Review Focus 5): два register с разными callId/runId, события каждого → свои parentRef, без пересечений.
- unregister прекращает эмиссию; dispose снимает все watcher.

Run: `node --test test/delegation-watcher.test.mjs`
Expected: FAIL.

- [ ] **Step 2: Реализовать watcher**

`src/delegation-watcher.mjs`: fs.watch на asyncDir/status.json/events.jsonl + polling fallback (интервал по умолчанию 1000 мс); байтовый курсор events.jsonl (читать только новые строки, JSON.parse построчно, битые строки пропускать); классификация child tool_execution_start/end через параметр classify (default — упрощённый: bash → command, edit/write → fileChange, прочее → tool; патч пробрасывает классификатор bundle); тексты/размышления игнорировать. ENOENT-терпимость (Review Focus 2) — тест в Task 5.

Run: `node --test test/delegation-watcher.test.mjs`
Expected: PASS.

- [ ] **Step 3: Проводка emit в патч-скрипте**

Определить в host.js точку приёма дельт (функция, которую вызывает delta-транслятор для отправки событий в bridge; искать по потреблению массива дельт рядом с case-блоками). Патч создаёт watcher на уровне сессии бриджа и пробрасывает emit туда; `__piDelegationRegister` заменяется на watcher.register. Проверка проводки: `node --test test/patch-host.test.mjs` (ассерт наличия createDelegationWatcher в патченном источнике) + переустановка плагина.

- [ ] **Step 4: Интеграционный тест живых шагов (тесты б, г, е)**

В pi-graph треде async-запуск (как Task 3 step 4, задача подлиннее: «прочитай 5 файлов в /home/danila/.pi/agent и верни сводку»). Пока ребёнок работает:
Run: `bb agent-graph --thread <id> --json`
Expected: узел kind "subagent" status running, внутри child tool nodes; ход родителя завершён (тред idle), обычный tool-поток родителя не задвоен. Параллельный запуск: prompt «Запусти subagent workflow parallel с двумя задачами worker», проверить один delegation-узел с шагами обоих (плоский список).

- [ ] **Step 5: Интеграционный тест поздних элементов (тест д, Review Focus 1)**

Запустить async-ребёнка с задачей ≥30 секунд; дождаться конца хода родителя; начать новый ход родителя (prompt «просто ответь ок»); пока новый ход открыт, ребёнок дописывает события.
Run: `bb thread log <id> --json` после завершения обоих.
Expected: child-элементы вложены в делегацию первого хода (parentToolCallId), не потеряны и не задвоены; границы делегации расширены до границ детей.

- [ ] **Step 6: Commit**

```bash
git add src scripts test && git commit -m "feat: live child steps via run-dir watcher with late-item attachment"
```

---

### Task 5: Завершение, жизненный цикл, ресинхронизация

**Files:**
- Modify: `src/delegation-watcher.mjs` (терминальные статусы stopped/failed, ENOENT)
- Create: `scripts/resync.md`
- Test: `test/delegation-watcher.test.mjs` (дополнить)

**Interfaces:**
- Consumes: watcher (Task 4), `summaryFromRun` (Task 2).
- Produces: полная lifecycle-обработка; процедура ресинхронизации после обновления BB; финальный прогон верификации этапа 1 (тесты а–ж спека).

- [ ] **Step 1: Тесты терминальных статусов**

Дополнить watcher-тесты: status.json state "failed"/"stopped" → item.close делегации со статусом failed и summary; process-terminal.json с ненулевым кодом → failed.
Run: `node --test test/delegation-watcher.test.mjs` → FAIL.

- [ ] **Step 2: Тест ENOENT (Review Focus 2) + реализация**

Тест: register, затем удаление каталога фикстуры → watcher тихо снимается, emit не вызывается с ошибками, dispose не бросает. Реализовать ENOENT-обработку в watcher (и fs.watch error → тихое снятие с polling-попыткой один раз).
Run: `node --test test/delegation-watcher.test.mjs` → PASS.

- [ ] **Step 3: Очистка на thread/stop и shutdown**

Патч: вызвать watcher.dispose на сигналах остановки сессии/треда в host.js (найти обработчик thread/stop / session shutdown по коду; ассерт в patch-host.test.mjs на наличие вызова). Проверка: после остановки pi-graph треда с активным ребёнком в логах плагина нет ошибок watcher.

- [ ] **Step 4: Написать scripts/resync.md**

Процедура: после обновления BB — `node scripts/patch-host.mjs --check` против нового built-in dist (скопировать свежий dist в форк, проверить drift); при drift — обновить якоря в патч-скрипте, прогнать тесты, переустановить плагин, повторить интеграционные тесты Task 4. Одна страница, команды точно.

- [ ] **Step 5: Финальный прогон этапа 1 (тесты а–ж)**

Прогнать все интеграционные проверки Task 3–4 на свежем pi-graph треде, собрать вывод в `test/STAGE1-RESULTS.md` (команды + фактический вывод).
Expected: все пункты а–ж спека подтверждены.

- [ ] **Step 6: Commit**

```bash
git add src scripts test && git commit -m "feat: terminal states, lifecycle cleanup, resync procedure; stage 1 verified"
```

---

### Task 6: Перехват provider id pi (этап 2)

**Files:**
- Modify: `package.json` (experimental_providers id: pi-graph → pi, displayName "Pi")
- Modify: `dist/server.js` (runtime declaration id:"pi-graph"→"pi", displayName "Pi (delegation)"→"Pi"; reconcile env-контрибуцию — см. Step 1)
- Modify: `README.md` (откат, окно переключения)

> **Amendment (final review I1):** provider id захардкожен в runtime declaration dist/server.js (не только package.json). Env-контрибуция форка сейчас target "pi-graph"; при перехвате id "pi" magpie сам контрибьютит env для "pi" → форк-копия становится избыточной/конфликтной. Rollback-команда: `bb plugin remove` (НЕ `delete` — такого сабкоманда нет; remove|uninstall).

**Interfaces:**
- Consumes: проверенный форк этапа 1.
- Produces: все pi-треды работают на форке и видят делегацию; задокументированный откат.

- [ ] **Step 1: Подготовить переключение**

В манифесте заменить provider id на `pi`, displayName "Pi". В dist/server.js: runtime declaration id "pi-graph"→"pi", displayName→"Pi". Env-контрибуция: при id "pi" magpie регистрирует contributeEnv("pi") сам → удалить собственную contributeEnv-инъекцию форка (она для "pi-graph"), чтобы не дублировать/конфликтовать; ПРОВЕРИТЬ что magpie-env доходит до форк-child (BB_MAGPIE_BASE_URL/TOKEN в env pi-процесса) после перехвата — если нет, вернуть контрибуцию target "pi" и проверить отсутствие конфликта двойной регистрации. Commit. В README описать окно: между disable builtin и install форка pi-треды не работают; переключение выполнять вне pi-треда (терминал или тред другого провайдера).

- [ ] **Step 2: Переключить (выполнять вне pi-треда)**

```bash
bb plugin disable provider-pi
bb plugin install /home/danila/projects/bb-plugin-pi-delegation
bb plugin list   # pi-delegation running, provider-pi disabled
```

Expected: `bb agent-graph --json` показывает существующие pi-треды; провайдер pi в пикере — от форка.

- [ ] **Step 3: Проверить существующие треды**

В этом треде (thr_qtnbwj29aq) или flight-informer (thr_4ibxmskaws): запустить async-сабагента.
Run: `bb thread log <id> --json`, `bb agent-graph --thread <id> --json`.
Expected: делегация с живыми шагами видна в существующем треде; обычный ход работает (модели, инструменты). Дополнительно (final review rec 3): проверить что extension-UI question forms pi работают под форком (канал "provider-pi/extension-ui" унаследован от builtin, stage 1 не тестировал) — spawn pi-graph/pi тред с вопросом requiring form, убедиться что форма рендерится/отвечает.

- [ ] **Step 4: Проверить откат**

```bash
bb plugin remove pi-delegation        # снять форк (освобождает id pi); remove|uninstall, НЕ delete
bb plugin enable provider-pi          # вернуть builtin
```

Проверить ход в pi-треде на builtin (модели, инструменты работают). Затем повторить Step 2 (финальное состояние — форк на id pi). Зафиксировать обе процедуры в README.

- [ ] **Step 5: Commit**

```bash
git add package.json dist/server.js README.md && git commit -m "feat: take over provider id pi; rollback documented"
```

---

## После плана (не задачи билда)

- Фича-реквест в BB со ссылкой на патч как референс (параллельное действие спека).
- Фаза 2 (не в этом плане): nested workflow children, группировка parallel/chain по шагам, восстановление watcher после рестарта хоста.
