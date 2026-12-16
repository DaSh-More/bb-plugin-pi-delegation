# Resync после обновления BB (и после правок моста)

Форк: плагин `pi-delegation`, провайдер `pi`. Патч — текстовые правки
`dist/host.js` из `scripts/patch-host.mjs` по уникальным якорям. При
`bb plugin install` bb **ребандлит** dist (esbuild, minify+keepNames): имена
идентификаторов меняются, строковые литералы переживают сборку. Поэтому все
маркеры патча — строковые литералы (`pi-delegation-patch v1`,
`pi-delegation-defs v3`, `pi-delegation-case-v3`, `pi-delegation-observe-v2`,
`pi-delegation-session-close-v1`), а minified-имена (`classify`,
`sendThreadDeltas`, `closeThreadSession`) захватываются структурно на каждом
прогоне.

Правило: **никогда не патчить уже пересобранный `dist/host.js`**. В нём стоит
`pi-delegation-defs v3`, и `patchHost` не переинлайнит `src/` — правки watcher/
shapes в бандл не попадут (`patchHost` падает с `anchor drift: host carries
inlined definitions ...`). Всегда восстанавливать pristine-базу и патчить заново.

## A. Рутинный re-patch (изменился `src/` или `scripts/`, BB тот же)

```bash
cd /home/danila/projects/bb-plugin-pi-delegation
git show 01e1c9b:dist/host.js > dist/host.js   # pristine-база BB 0.49.0 (без case-правок)
# альтернатива при rebase без 01e1c9b в истории (и другие BB-версии):
#   cp /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist/host.js dist/host.js
#   (свежий builtin-бандл, читать из /opt/bb можно; section B описывает смену версии)
node scripts/patch-host.mjs                    # якоря + case-правки + tap + close-session + defs
node --check dist/host.js
bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes   # ребандл + рестарт
node scripts/patch-host.mjs --check            # все маркеры на месте, якоря уникальны
node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
git status --short                             # dist/* пересобран bb — коммитим
```

`--check` печатает `ok: anchors unique, pi-delegation-patch v1, pi-delegation-defs v3,
case edits pi-delegation-case-v3, transport tap, close-session disposal, host wiring present`.
Любой отсутствующий маркер — не патчить поверх, а повторить с шага `git show`.

## B. Обновление BB (сменился builtin `provider-pi`)

1. Зафиксировать новые версии:

   ```bash
   bb --version
   cat /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist/host.meta.json
   ```

2. Новая pristine-база — свежий builtin-бандл (только `host.js`; `dist/server.js`
   не трогать — в нём env-фикс magpie, см. README):

   ```bash
   cp /opt/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/provider-pi/dist/host.js dist/host.js
   node scripts/patch-host.mjs
   ```

3. Ненулевой exit с `anchor drift: ...` — бандл изменился, обновить захваты в
   `scripts/patch-host.mjs` под новый код (сообщение называет, что не нашлось):

   | drift | что править |
   |---|---|
   | `start/end anchor ... found N (expected 1)` | `ANCHORS` (`case"tool_execution_start":{let`, `case"tool_execution_end":{let`), затем `START_CAPTURE`, `END_CAPTURE_EVENT/SHAPE/CONTEXT` |
   | `translator block structure changed` | те же capture-регэкспы: имена переменных/вызовов внутри case-блоков |
   | `delta transport (sendThreadDeltas) matched N` | `SEND_DELTAS_CAPTURE` (сигнатура `function f(t,d){d.length!==0&&send({jsonrpc…,method,params:{threadId:t,deltas:[...d]}})`) |
   | `closeThreadSession matched N times` | `CLOSE_SESSION_CAPTURE` (функция закрытия сессии треда: `Vv`/`Ie`-подобные lookup'ы + `.closing=!0`) |

4. Обновить фикстуру юнит-тестов из нового бандла и прогнать тесты до зелёного:

   ```bash
   # test/fixtures/pristine-translator.txt — копия switch-блока tool_execution_start…end
   # из нового host.js (транслятор без наших правок, minified-имена как есть)
   node --test test/patch-host.test.mjs
   ```

5. Доустановить и проверить как в разделе A (install → `--check` → тесты).

6. Повторить интеграционную проверку этапа 1 (рецепт — `test/STAGE1-RESULTS.md`):
   свежий тред `pi`, async-сабагент, `bb agent-graph`, `bb thread log --json`
   (delegation open/progress/completed, child-элементы с `parentToolCallId`),
   foreground-сабагент (карточка с summary, без watcher), остановка треда с
   активным ребёнком (`bb thread stop`) → `bb plugin logs pi-delegation` без
   строк error/warn.

Откат: `git checkout -- dist && bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes`.

## Фаза 2 (осознанно не реализовано)

- **Восстановление watcher'ов после рестарта хоста** по `.active-runs/`
  (sessionId в `status.json`): мост живёт в daemon-процессе и переживает idle
  тредов, рестарт хоста снимает watcher'ы, и незакрытые делегации остаются
  `pending`. Recovery — enhancement, не требование этапа 1.
- **Workflow-parallel** (multi-child запуски через workflow-скрипты): корневой
  run-dir содержит только `subagent.workflow.*`, tool-события детей — в отдельных
  run-каталогах. В v1 делегация получает progress/completed без child-шагов;
  группировка по шагам/лейнам — фаза 2.