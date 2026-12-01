# Этап 1 — финальный прогон (тесты а–ж спека)

Дата: 2026-12-01. Бандл: BB 0.49.0, SDK 0.6.132, плагин `pi-delegation`
(провайдер `pi-graph`) после ресинхронизации `pristine → patch → install`
(`node scripts/patch-host.mjs --check` → все маркеры на месте) и полного
`node --test` (54/54).

Сырые логи тредов сняты `bb thread log <id> --json`; графы — `bb agent-graph`.

## (а) async-делегация открыта как work row delegation

`thr_akt2u55g6m`, `bb thread log thr_akt2u55g6m --json`:

```
delegation OPEN seq=37 turn=dac19ca53a-t1 id=dac19ca53a-i4
  childRef=call_c5d996469fcc4a938487eea0 bg=True label=Read 5 files then sleep
```

Событие `item/started`, `item.type="delegation"`, `background=true` — Agent Graph
строит из него узел `subagent` и work row `workKind: delegation`.

## (б) живой subagent-узел с child steps, пока ребёнок работает

`thr_akt2u55g6m` в 09:37:42 (ребёнок в `sleep 30`):

```
○ 🚀 Запуск async-сабагента на чтение файлов  — pi-graph
└─ ✓ Запусти один async-сабагента (agent worker) с задачей: проч…  — 2 steps
   ├─ ✓ File Read  — /home/danila/.pi/agent/npm/…/SKILL.md
   └─ ■ Read 5 files then sleep  — Subagent · 7 steps
      ├─ ✓ bash  — ls -la /home/danila/.pi/agent
      ├─ ✓ File Read  — /home/danila/.pi/agent/AGENTS.md
      ...
      └─ ■ bash  — sleep 30
```

Повтор на финальном бандле, `thr_es4ir9s2br` в 09:43:08:

```
└─ ✓ Запусти один async-сабагента (agent worker) с задачей: выпо…  — 2 steps
   ├─ ✓ File Read  — …/skills/pi-subagents/SKILL.md
   └─ ● Sleep 20 then summary  — Subagent · 1 steps
      └─ ● bash  — start=$(date +%s.%N); sleep 20; code=$?; …
```

## (в) completed с отчётом после завершения

`thr_akt2u55g6m`, `item/delegation/completed`:

```
seq=83 scope=thread status=completed
summary="state: complete, turns: 8\nfig; one entry, `horizon` launched via
`/usr/lib/horizon-launcher/horizon-launcher mcp`.\n- `/home/danila/.pi/agent/pi-fff.json`…"
```

`thr_es4ir9s2br` (финальный бандл):

```
delegation COMPLETED seq=73 scope=thread status=completed summary="state: complete, turns: 3\nTask: Goal: run a shell command…"
```

## (г) собственный ход родителя не затронут, tool-поток не задвоен

`thr_akt2u55g6m`, ходы: `turn/started 13`, `turn/completed 53` (ход родителя),
дальше 54–76 — отдельные (synthetic) ходы под child-события.

```
turn/started 13 → item/started reasoning i1, fileRead i2, delegation i4, agentMessage i5 → turn/completed 53
```

Родительская пачка закрыта до первого child-события; собственные шаги (reasoning,
File Read, ответ) — на месте. Задвоения нет: у каждого child-элемента ровно одна
пара open/close, дублей и «сирот» нет:

```
child opens 7 closes 7 dupes [] unclosed []
```

(`thr_es4ir9s2br`: `child opens 2 closes 2 dupes [] unclosed []`.)

## (д) поздние child-элементы вкладываются в делегацию по parentToolCallId

`thr_udv8qj6s7m`. Ход родителя t1 (spawn) закрыт на seq 37; пользовательское
сообщение открыло новый ход t9, в котором родитель сам выполнил `bash`
(`commandExecution i16`, без parent), и туда же пришли поздние child-события,
вложенные по `parentToolCallId` = id делегации `daff01e0a4-i12`:

```
110 turn/started daff01e0a4-t9
112 item/completed toolCall daff01e0a4-i14 parent=daff01e0a4-i12
117 item/started   toolCall daff01e0a4-i15 parent=daff01e0a4-i12
118 item/started   commandExecution daff01e0a4-i16 parent=None      ← собственный bash родителя
119 turn/completed daff01e0a4-t9
```

Раньше по этому же треду: child-элемент открыт в одном ходе, а закрыт в другом
(`seq=40 turn=t2` → `seq=76 turn=t5`) — границы делегации расширены до границ
детей, элемент не потерян и не задвоен (`child opens 3 closes 3 dupes [] unclosed []`).

## (е) single-run multi-step — плоским списком под одной делегацией

`thr_akt2u55g6m`: 7 child-шагов под одной делегацией (`bash`, 6× `File Read`,
`bash sleep 30`), `thr_es4ir9s2br` — 2 шага. Группировка по шагам агента —
фаза 2; workflow-parallel (multi-child через workflow-скрипт) в v1 не покрыт
по спису (см. task-4-report).

## (ж) foreground — завершённая карточка с summary, без watcher

`thr_22fwxp3quf`, `bb thread log --json`:

```
seq=25 item/started   delegation dab400b644-i2 pending  bg=False
seq=26 item/completed delegation dab400b644-i2 failed   bg=False  summary=null
seq=28 item/started   delegation dab400b644-i3 pending  bg=False
seq=33 item/completed delegation dab400b644-i3 completed bg=False
       summary="Run fan-out: 1/64 used, 63 remaining\nРезультат: 2 + 2 …"
progress events: 0
```

Делегация открывается и закрывается внутри хода родителя, summary — из результата
ребёнка, `item/delegation/progress` не эмитится (watcher не создаётся), child-шагов
нет. Ошибочный запуск (`i2`, `isError`) закрывается `failed` без summary.

## Дополнительно: остановка треда с активным ребёнком (шаг 3 задачи 5)

`thr_4cztrrqkhs` (финальный бандл), ребёнок `sleep 45` работает:

```
09:44:21  └─ ● Sleep 45 then summarize — Subagent · 1 steps
09:44:25  bb thread stop thr_4cztrrqkhs → {"ok": true}
09:45:07  run завершился: status.json state=complete, endedAt=1796118307649
09:45:20  bb plugin logs pi-delegation | wc -l → 0
          thread log: 31 событие, последнее seq=45 item/delegation/progress
```

Watcher снят вместе с сессией (closeThreadSession): после остановки ни одной
новой дельты (в т.ч. после завершения run) и ни одной строки error/warn в логах
плагина. Так же проверено на `thr_n65ke6yfrv` (ребёнок `sleep 180`): stop в
09:39:12 → 0 строк логов, лог треда замер на seq 53.

## Команды прогона (финальный бандл)

```bash
git show 01e1c9b:dist/host.js > dist/host.js
node scripts/patch-host.mjs && node --check dist/host.js
bb plugin install /home/danila/projects/bb-plugin-pi-delegation --yes
node scripts/patch-host.mjs --check      # ok: anchors unique, … close-session disposal …
node --test test/delegation-shapes.test.mjs test/delegation-watcher.test.mjs test/patch-host.test.mjs
# → ℹ tests 54  pass 54  fail 0
bb thread spawn --project proj_personal --provider pi-graph --title "Task5 SE" --prompt "…" --json
bb agent-graph --thread <id>            # узел subagent с child steps
bb thread log <id> --json               # item/started delegation, item/delegation/completed
bb thread stop <id>; bb plugin logs pi-delegation
```

Треды прогона: `thr_akt2u55g6m` (а, б, в, г, е), `thr_udv8qj6s7m` (д),
`thr_22fwxp3quf` (ж), `thr_es4ir9s2br` (повтор б/в на финальном бандле),
`thr_4cztrrqkhs`, `thr_n65ke6yfrv` (остановка с активным ребёнком).