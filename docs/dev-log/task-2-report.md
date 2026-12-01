# Task 2 Report — Shapes-модуль и патч-инфраструктура

Status: **DONE**

## Коммиты

- `b3b9cdb` feat: delegation shape/run-binding/summary pure helpers (task 2, TDD)
- `9d26c4c` feat: anchor patch infrastructure with drift detection and idempotent marker
- `a466493` chore: apply pi-delegation-patch v1 to dist/host.js, re-bundled artifacts
- `01e1c9b` test: derive pristine patch base without git dependency

Working tree чист, staged-файлов нет.

## Файлы

- `src/delegation-shapes.mjs` — чистые функции без импортов (готовы к инлайну в бандл):
  `delegationShapeFromArgs`, `runBindingFromResult`, `summaryFromResult`, `summaryFromRun`.
  Label: явный `args.label` → иначе первые 60 символов `task` с обрезкой по границе слова + `…`;
  `background: args.async !== false`. Summary capped 2000. `runBindingFromResult` → null при
  `isError`/отсутствии `details.runId`/`details.asyncDir`.
- `scripts/patch-host.mjs` — `patchHost(source, watcherSource)` + CLI (`--check`).
  Якоря (по ruling контроллера, проверены на РЕАЛЬНОМ dist/host.js — count=1 каждый,
  короткие формы 3/4 вхождения — НЕ используются):
  - `case"tool_execution_start":{let`
  - `case"tool_execution_end":{let`
  Drift: 0 или >1 вхождение → `Error("anchor drift: ...")`. Идемпотентность: источник с
  маркером возвращается без изменений. Запись атомарная (tmp + rename).
- `test/delegation-shapes.test.mjs` (10 тестов), `test/patch-host.test.mjs` (6 тестов).

## TDD evidence

### RED (до реализации)

```
$ node --test test/delegation-shapes.test.mjs
✖ test/delegation-shapes.test.mjs — Cannot find module '.../src/delegation-shapes.mjs'
ℹ tests 1  ℹ pass 0  ℹ fail 1

$ node --test test/patch-host.test.mjs
✖ test/patch-host.test.mjs — Cannot find module '.../scripts/patch-host.mjs'
ℹ tests 1  ℹ pass 0  ℹ fail 1
```

### GREEN (после реализации)

```
$ node --test test/delegation-shapes.test.mjs test/patch-host.test.mjs
ℹ tests 16
ℹ pass 16
ℹ fail 0
```

Промежуточная итерация: после первого применения патча к dist/host.js тест
«patchHost keeps both anchors…» упал (on-disk файл уже нёс маркер → идемпотентный
возврат без инлайна watcher-заглушки). Фикс — тест сам конструирует pristine-базу
из on-disk файла (стрижет маркер-блок), без зависимости от git. `01e1c9b`.

## КЛЮЧЕВАЯ НАХОДКА: маркер vs ребандл

Первая версия маркера (`var __piDelegationPatch="…"` + блок-комментарий, дописанные
после `export{…}`) **НЕ пережила** `bb plugin install`: esbuild ребандла выбросил
неиспользуемый top-level var как dead code — `--check` показал `marker absent`.

Фикс: маркер — side-effectful присваивание `globalThis.__piDelegationPatch="pi-delegation-patch v1"`
внутри IIFE. После переустановки esbuild сохранил присваивание (скинул только обёртку IIFE и
комментарии): `--check` → `ok: anchors unique, marker present`, строка
`globalThis.__piDelegationPatch="pi-delegation-patch v1";` присутствует в ребандленном
dist/host.js (count=1). **Вывод для Task 3/4: инъекции в бандл должны быть
side-effectful/используемыми, иначе ребандл их вырежет.** Якоря `:{let` после
ребандла match'ат (структура сохраняется) — проверено `--check`.

## Step 5: применение патча + неу_regression

```
$ node scripts/patch-host.mjs
patched: .../dist/host.js (pi-delegation-patch v1)
$ node --check dist/host.js   # SYNTAX_OK
$ node scripts/patch-host.mjs
unchanged: ... already carries pi-delegation-patch v1   # идемпотентность на живом файле
$ bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
pi-delegation@0.1.0  running
  source: path:/home/danila/projects/bb-plugin-pi-delegation
$ node scripts/patch-host.mjs --check
ok: anchors unique, marker present
```

Env-фикс Task 1 пережил ребандл: `grep -c 'pi-graph' dist/server.js` → 3, `ponytail`-комментарий на месте.

Тред-контроль (как Task 1 step 4):

```
$ bb thread spawn --project proj_personal --provider pi-graph --prompt "Ответь одним словом: работает" --json
{ "id": "thr_5izgb6nm6k", "providerId": "pi-graph", ... }
$ bb thread status thr_5izgb6nm6k
  Status: idle
  Title: ✅ Проверка работоспособности
$ bb thread output thr_5izgb6nm6k
Работает
```

Поведение провайдера не изменилось (патч Task 2 — только маркер, case-блоки не тронуты).

## Watcher-заглушка

`src/delegation-watcher.mjs` на момент Task 2 не существует → CLI инлайнит пустую строку
(поведение: маркер без watcher-блока). Тест проверяет инлайн через `patchHost(src, stub)`
напрямую. Когда Task 3/4 создаст файл, CLI подхватит его автоматически (`existsSync`-ветка).

## Риски / замечания следующим этапам

1. **Ребандл сжирает мёртвый код** (см. находку) — все инъекции Task 3/4 делать
   используемыми (вызовы внутри case-блоков, а не top-level заглушки).
2. Тест `CLI --check exits 0` предполагает, что on-disk dist/host.js уже пропатчен
   и якоря целы; после ресинхронизации с новым builtin сначала `node scripts/patch-host.mjs`.
3. `patchHost` пока НЕ вставляет вызовы shapes/watcher в case-блоки — это Task 3/4;
   текущий патч — инфраструктура (маркер + drift-гейт).
4. Minified-имена внутри translator-блока (I5/x5/P/Sy/kn/mw в текущем бандле) после
   каждого ребандла МЕНЯЮТСЯ — Task 3 должен читать их из текущего файла, не хардкодить.
