# Task 5 Report: Завершение, жизненный цикл, ресинхронизация

Дата: 2026-12-01. Статус: **DONE_WITH_CONCERNS** (concerns — унаследованные
ограничения v1: synthetic turns в логе треда, workflow-parallel и
host-restart recovery отложены в фазу 2 по ruling'у контроллера; новых
отклонений нет).

## Коммиты

| SHA | Subject |
|---|---|
| `0c1f744` | feat: terminal states, vanished run dirs, close-session watcher disposal |
| `8d27783` | chore: re-bundled dist artifacts with the task-5 lifecycle patch |
| (этот файл) | docs: resync procedure, stage-1 verification results, task 5 report |

## Изменённые файлы

- `src/delegation-watcher.mjs`
  - **process-terminal.json** — терминал `failed`, если процесс runner'а вышел
    с ненулевым кодом или убит сигналом (`instances[].kind === "runner"`;
    структура из `pi-subagents/src/runs/background/process-terminal.ts`).
    Перекрывает `complete` из status.json, не срабатывает на exit 0.
  - **исчезнувший run-каталог** — `tick` сначала проверяет каталог; если он был
    при регистрации (или появился позже — `run.dirSeen`), а теперь исчез
    (retention pi-subagents), watcher тихо снимает run (`unregister`, без дельт
    и без исключений). Отсутствовавший с самого начала каталог по-прежнему
    терпится до появления (тест Task 4 не сломан).
  - комментарий к `__piDelegationDisposeThread` — теперь его вызывает и
    `closeThreadSession` (см. ниже).
- `scripts/patch-host.mjs`
  - `SESSION_CLOSE_MARKER = "pi-delegation-session-close-v1"`, `CLOSE_SESSION_CAPTURE`
    (структурный захват `closeThreadSession`) и `editCloseSession`: в начало
    функции закрытия сессии треда инжектится `__piDelegationDisposeThread(<arg>.threadId,
    "pi-delegation-session-close-v1")`. Это единственная точка, через которую
    проходят thread/stop с **обоими** intent'ами (`interrupt`/`release`),
    thread/discard, замена сессии и graceful shutdown (`session.ended` в tap
    покрывал только `interrupt`). Ноль совпадений = `anchor drift` (громкий
    отказ), повторный прогон идемпотентен (маркер-литерал переживает ребандл).
  - `--check` проверяет и этот маркер; сообщение `ok: … close-session disposal …`.
- `test/delegation-watcher.test.mjs` — +3 теста и ужесточённые ассерты
  (stopped → `failed` + summary; failed → `failed` + summary; process-terminal
  non-zero; удаление каталога после регистрации).
- `test/patch-host.test.mjs` — стаб `closeThreadSession` в синтетической базе,
  +2 теста (инжект dispose ровно один раз; drift при отсутствии функции).
- `scripts/resync.md` — НОВЫЙ: процедура ресинхронизации (рутинный re-patch и
  обновление BB, таблица «drift → что править», откат, фаза 2).
- `test/STAGE1-RESULTS.md` — НОВЫЙ: финальный прогон этапа 1 (а–ж) с фактическим
  выводом и id тредов.
- `dist/*` — пересобрано bb после `pristine → patch → install`.

## TDD evidence

RED (watcher, `node --test test/delegation-watcher.test.mjs`, после добавления
тестов и до реализации):

```
✖ process-terminal.json with a non-zero runner exit fails the delegation
  AssertionError [ERR_ASSERTION]: non-zero runner exit never closed the delegation
✖ a run dir removed after register detaches the watcher without a delta or a throw
  AssertionError [ERR_ASSERTION]: watcher kept polling a deleted run dir
ℹ tests 17  pass 15  fail 2
```

Ассерты по status.json (stopped/failed → `failed` + summary) проверены против
существующего поведения — они прошли сразу (Task 4 закрывал терминал, но не
проверял статус/сводку; stopped не был покрыт отдельным ассертом).

GREEN: `ℹ tests 17  pass 17  fail 0`.

RED (patch-host, после добавления тестов и стаба):

```
✖ closeThreadSession disposes the thread watcher once, before the session goes
  AssertionError [ERR_ASSERTION]: watcher disposal missing from closeThreadSession (thread/stop, shutdown)
✖ patchHost throws /anchor drift/ when closeThreadSession is missing
  AssertionError [ERR_ASSERTION]: Missing expected exception.
```

GREEN: `ℹ tests 25  pass 25  fail 0`. Полный прогон:
`node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs`
→ **54 tests, 54 pass, 0 fail** (после финальной ресинхронизации бандла).

Отдельная идемпотентность ребандла: первая версия `CLOSE_SESSION_CAPTURE`
требовала `{let` сразу после `{` и падала на уже пропатченном бандле (там стоит
`$A(e.threadId,"pi-delegation-session-close-v1")`); фикс — опциональная группа
с маркером-литералом и generic-именем функции (после ребандла имя minified).
Поймано тестами «patchHost is idempotent» и «real dist/host.js … idempotent».

## Ресинхронизация (фактический прогон)

```
$ git show 01e1c9b:dist/host.js > dist/host.js
$ node scripts/patch-host.mjs
patched: dist/host.js (pi-delegation-patch v1 + pi-delegation-defs v2)
$ node --check dist/host.js   → OK
$ bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
Installed: pi-delegation@0.1.0  running
$ node scripts/patch-host.mjs --check
ok: anchors unique, pi-delegation-patch v1, pi-delegation-defs v2, case edits pi-delegation-case-v3, transport tap, close-session disposal, host wiring present
```

После ребандла (esbuild minify+keepNames) в `dist/host.js`:
`"pi-delegation-case-v3"` ×1, `pi-delegation-defs v2` ×1, `pi-delegation-observe-v1` ×1,
`pi-delegation-session-close-v1` ×1, `__piDelegationPatch` ×1,
`process-terminal.json` ×1; case-блок:

```
async function en(e){$A(e.threadId,"pi-delegation-session-close-v1");let t=Vv.get(e.threadId);…
end: …if(le.background){let Ru=bW(A.data.result);if(Ru)return zW({...Ru,shape:le},A.data.toolCallId,T.threadId,"pi-delegation-case-v3"),[]}…
tap: function Ot(e,t){RW(e,t,"pi-delegation-observe-v1"),…}
wiring: sendThreadDeltas:Ot,classify:vu
```

`$A` — инлайненный `__piDelegationDisposeThread` (`c($A,"__piDelegationDisposeThread")`),
т.е. инжект в `closeThreadSession` резолвится в реальную функцию.

## Интеграция (этап 1, а–ж) — кратко

Полные фактические выводы: `test/STAGE1-RESULTS.md`. Треды: `thr_akt2u55g6m`
(а, б, в, г, е), `thr_udv8qj6s7m` (д), `thr_22fwxp3quf` (ж), `thr_es4ir9s2br`
(повтор б/в на финальном бандле).

- (а) `item/started` delegation `background=true`, childRef = callId;
- (б) subagent-узел с child steps в реальном времени (2 независимых прогона);
- (в) `item/delegation/completed` status=completed + summary (`state: complete, turns: N`);
- (г) ход родителя закрыт до child-событий, свои шаги на месте; `opens == closes`,
  дублей и незакрытых нет;
- (д) поздние child-элементы легли **в открытый ход нового сообщения родителя**
  вместе с его собственным `commandExecution`, вложены по `parentToolCallId`;
- (е) multi-step одного запуска — плоский список под одной делегацией (7 и 2 шага);
- (ж) foreground: `background=false`, completed с summary, `item/delegation/progress`
  = 0 (watcher не создаётся), ошибочный запуск → failed без summary.

Шаг 3 дополнительно: `bb thread stop` с активным ребёнком (`thr_4cztrrqkhs`,
`sleep 45`; `thr_n65ke6yfrv`, `sleep 180`) → после остановки ни одной новой
дельты (в т.ч. после фактического завершения run), `bb plugin logs pi-delegation`
= 0 строк error/warn.

## Риски / ограничения

1. **Synthetic turns** (унаследовано от Task 4): в quiet gap child-шаги
   рендерятся как `interrupted`, карточка делегации живёт на thread-scoped progress.
   Точки настройки — `turnQuietMs` (5 с) / `progressIntervalMs` (10 с).
2. **Host-restart recovery** (`.active-runs/`) — по ruling'у контроллера
   отложено в фазу 2; задокументировано в `scripts/resync.md` и здесь.
3. **Workflow-parallel** (multi-child) — фаза 2 по спису; v1 даёт progress/completed
   без child-шагов.
4. process-terminal правило намеренно узкое: только ненулевой exit/сигнал
   runner'а. «Свежий» process-terminal с exit 0 при `state: running` в status.json
   не считается терминалом (гонка записи статуса), run дождётся status.json.
5. Удаление run-каталога после регистрации снимает watcher **без** закрытия
   карточки делегации (по брифу — «тихо снимается»): карточка останется pending,
   если pi-subagents retention унёс каталог до терминала. На практике retention
   трогает только терминальные run'ы.
6. `dist/app.js`/`app.css` пересобираются bb при install (как в Task 3/4);
   `dist/server.js` (env-фикс magpie) не тронут.

## Self-review

- Scope: только watcher-терминалы/ENOENT, cleanup на закрытии сессии, patch-скрипт,
  два документа и пересобранный dist. pi-subagents, `dist/server.js`, манифест не
  менялись (констрейнт выполнен), sudo не использовался.
- Все новые ветки покрыты юнит-тестами; интеграция продублирована на финальном
  бандле после ресинхронизации.
- `git status` чистый, ничего не в staged.