# Fix wave 1 — final whole-branch review findings

Дата: 2026-12-02. База: `014624f` (ревью `0730d53..014624f`, assessment
"With fixes"). Один проход: C1 + M1 + M3, затем один resync.

## Что исправлено

### C1 (CRITICAL) — stale synthetic-turn ownership

`src/delegation-watcher.mjs`, `observeDelta` (`turn.open` branch): сброс
`syntheticTurn` у всех runs + `clearQuietWindow()`.

```js
if (delta.kind === "turn.open") {
  turnOpen = true;
  for (const run of runs.values()) run.syntheticTurn = false;
  clearQuietWindow();
  return;
}
```

Кто открыл ход — тот им и владеет. Follow-up пользователя во время работы
ребёнка теперь не может быть закрыт ни quiet-окном (`closeQuietTurn` guard
`some(run.syntheticTurn)` больше не срабатывает на стухших флагах), ни `settle`
последнего run. Собственный synthetic turn watcher'а безопасен: `openSyntheticTurn`
ставит флаги и re-arm quiet-окно ПОСЛЕ `send({kind:"turn.open"})`, т.е. после
того, как `observeDelta` их сбросил. После закрытия host-хода
`observeDelta(turn.boundary)` → `scheduleSyntheticTurn()` снова открывает
synthetic turn, так что background-прогресс не теряет turn home (это
дополнительно закреплено существующим тестом "the host turn boundary hands the
live run a synthetic turn of its own" и новым тестом на item.close после
follow-up).

### M1 (MINOR) — runnerCrashed переопределял genuine completion

`tick()`: crash proof применяется только при `terminal === undefined`, т.е.
ловит stale live status и больше не переворачивает `completed → failed` в
узком окне после `subagent.run.completed`.

```js
if (terminal === undefined && runnerCrashed(fs, run)) terminal = "failed";
```

### M3 (MINOR hygiene)

- `src/delegation-watcher.mjs`: комментарий у `__piDelegationDisposeThread` —
  второй аргумент (`"pi-delegation-session-close-v1"`) это sentinel для
  regex-идемпотентности патча, JS его игнорирует намеренно.
- `scripts/resync.md` section A: cross-reference на альтернативный pristine
  источник (`/opt/bb/.../builtin-plugins/provider-pi/dist/host.js`) для
  rebase robustness.

## TDD evidence

### RED (тесты против до-фиксового `src/`, воспроизведено из `HEAD:src`)

```
$ git show HEAD:src/delegation-watcher.mjs > /tmp/redcheck/src/delegation-watcher.mjs
$ node --test /tmp/redcheck/test/delegation-watcher.test.mjs
✖ the quiet window never closes a host turn opened after the synthetic turn
✖ settling a run after the host opened a turn leaves that turn open
✖ a completed event is not overridden by a later-dead runner
ℹ tests 20  ℹ pass 17  ℹ fail 3

✖ the quiet window never closes a host turn opened after the synthetic turn
  AssertionError [ERR_ASSERTION]: the quiet window closed the parent's live turn
    actual: [ { kind: 'turn.boundary', status: 'completed' } ],
    expected: [],
✖ settling a run after the host opened a turn leaves that turn open
  AssertionError [ERR_ASSERTION]: settle reported a boundary into the parent's live turn
    actual: [ { kind: 'turn.boundary', status: 'completed' } ],
    expected: [],
✖ a completed event is not overridden by a later-dead runner
  AssertionError [ERR_ASSERTION]: the crash proof overrode a genuine completion
    actual: 'failed',
    expected: 'completed',
```

Первый прогон этих же трёх тестов на рабочем `src/` до правки дал те же три
падения (идентичный вывод).

### GREEN (после правок `src/`)

```
$ node --test test/delegation-watcher.test.mjs
ℹ tests 20  ℹ pass 20  ℹ fail 0
```

Новые тесты (`test/delegation-watcher.test.mjs`):

1. `the quiet window never closes a host turn opened after the synthetic turn` —
   synthetic turn → `observeHostDeltas([{kind:"turn.open"}])` → несколько
   quiet-окон → нет `turn.boundary`; следующий child `item.close` проходит в
   host-ходе, второй synthetic turn не открывается.
2. `settling a run after the host opened a turn leaves that turn open` —
   synthetic turn → host `turn.open` → `subagent.run.completed` → delegation
   close `completed`, `turn.boundary` нет.
3. `a completed event is not overridden by a later-dead runner` — `completed`
   event + `process-terminal.json` с exitCode 2 → делегация остаётся `completed`.

## Resync

```
$ git show 01e1c9b:dist/host.js > dist/host.js
$ node scripts/patch-host.mjs
patched: dist/host.js (pi-delegation-patch v1 + pi-delegation-defs v2)
$ node --check dist/host.js
ok
$ bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
Installed: pi-delegation@0.1.0  running
$ node scripts/patch-host.mjs --check
ok: anchors unique, pi-delegation-patch v1, pi-delegation-defs v2, case edits
pi-delegation-case-v3, transport tap, close-session disposal, host wiring present
$ node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
ℹ tests 57  ℹ pass 57  ℹ fail 0
```

Инъекции выжили ребандл (по одному вхождению каждого сентинела в `dist/host.js`):
`pi-delegation-patch v1` 1, `pi-delegation-defs v2` 1, `pi-delegation-case-v3` 1,
`pi-delegation-observe-v1` 1, `pi-delegation-session-close-v1` 1.
Обе правки видны в собранном бандле (minified, структурно):
`turn.open` branch → `d=!0;for(let U of u.values())U.syntheticTurn=!1;I();return`
и `ee===void 0&&AW(l,P)&&(ee="failed")`.

`dist/host.js` регенерирован (pristine → patch → ребандл bb), не hand-edit.
`dist/server.js` не тронут (Task 6 отдельно). `bb plugin list`:
`pi-delegation@0.1.0 running`, `provider-pi@0.1.0 running (builtin)`.

### Smoke: провайдер pi-graph работает

```
$ bb thread spawn --project proj_personal --provider pi-graph \
    --model magpie/auto/deepseek-v4.1-flash-1017 --prompt "Reply with the single word: ok"
thr_sxf4dfz2pp
$ bb thread output thr_sxf4dfz2pp
ok
$ bb plugin logs pi-delegation -n 40
(пусто — ни error, ни warn)
```

## Изменённые файлы

- `src/delegation-watcher.mjs` — C1 reset, M1 guard, M3 комментарий.
- `test/delegation-watcher.test.mjs` — 3 регрессионных теста (C1 ×2, M1).
- `scripts/resync.md` — M3 cross-ref pristine-источника.
- `dist/host.js`, `dist/host.js.map`, `dist/app.js`, `dist/host.meta.json` —
  ребандл bb после re-patch.

## Остаточные риски

- Quiet-окно и settle теперь не закрывают host-ход — это и требовалось; но если
  host откроет ход поверх synthetic и оставит его открытым навсегда (не наш
  сценарий: BB закрывает свои ходы), synthetic turn не вернётся до
  `turn.boundary`. Поведение идентично claude-code background-task паттерну.
- `runnerCrashed` больше не «исправляет» `completed`; run, чей ребёнок упал уже
  после `subagent.run.completed`, отобразится completed — по семантике
  completion-событие авторитетно.