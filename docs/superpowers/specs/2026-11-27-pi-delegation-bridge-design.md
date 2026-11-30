# Pi Delegation Bridge — дизайн-док

Дата: 2026-11-27
Статус: на утверждение владельцу (builder-check пройден, Q6 решён)

## Intent и why

Сабагенты pi-subagents в BB-тредах на провайдере pi невидимы: запуск выглядит
как обычный вызов инструмента, ребёнок работает в отдельном процессе, а тред
«оживает» только на completion-уведомлении. Владелец хочет видеть работающего
ребёнка так же, как в claude-code/codex тредах: карточка делегации в ленте и
живой узел сабагента с его шагами в Agent Graph.

Причина пробела (доказана по коду): схема событий `item/delegation/progress` /
`item/delegation/completed` и политики очередности уже есть в provider-pi
(общий модуль SDK provider-bridge), но хост pi не конструирует delegation
нигде (0 конструкций против 1–2 у claude-code/codex/acp). Классификатор
`classifyPiToolUse` знает только bash → command, edit/write → fileChange,
read → image; всё прочее, включая `subagent`, — generic tool. Pi core не имеет
нативной делегации; сабагенты — стороннее расширение pi-subagents, чьи дети
живут вне потока сессии родителя (отдельный pi-процесс, файловое слежение).

Решение: форк встроенного плагина provider-pi как path-плагин с новым plugin
id, патч хоста-транслятора, затем перехват provider id `pi` через отключение
builtin (встроенные плагины можно отключать, выбор сохраняется между
релизами; при выгрузке кода provider id освобождается).

## Goals

- Все pi-треды (существующие и новые) показывают делегацию pi-subagents:
  карточка delegation в ленте треда + узел subagent в Agent Graph с шагами
  ребёнка в реальном времени и отчётом по завершении.
- Без sudo, без правки /opt/bb; легитимная форма плагина.
- Нулевые изменения в pi-subagents: транслятор — чистый потребитель его файлов.
- Откат за одну команду на каждом этапе.

## Non-goals (v1)

- Live-шаги ребёнка для foreground-запусков (async: false): ход родителя
  заблокирован, watcher не нужен; foreground получает завершённую карточку
  делегации без live-шагов (решение владельца по Q6).
- Nested children workflow-скриптов (runs.lanes, nested routes) — фаза 2.
- Управление детьми из BB (steer/stop) — только видимость.
- Стриминг текста/размышлений ребёнка — только вызовы инструментов.
- Апстриминг в BB — отдельное параллельное действие (фича-реквест со ссылкой
  на наш патч как референс), не часть этого билда.

## Anti-goals

- Сломать существующие pi-треды (модели, форки, settlement, инжект инструментов).
- Задвоить события ребёнка в ленте родителя как пользовательские сообщения.
- Патч, который молча переживает обновление BB и ломается: ресинхронизация
  должна быть явной процедурой.

## Constraints (проверенные факты)

- BB 0.49.0, plugin SDK 0.6.132 (host.meta.json встроенного provider-pi).
- Plugin id = имя пакета минус префикс `bb-plugin-`; зарезервированы точные id
  bundled-плагинов и префикс `bb--`. Форк `bb-plugin-pi-delegation` → id
  `pi-delegation` — свободен.
- Provider id объявляется в манифесте `bb.experimental_providers`;
  «a plugin cannot shadow an existing provider» — пока builtin загружен,
  зарегистрировать `pi` нельзя. `bb plugin disable provider-pi` выгружает код
  («Built-in plugins can be disabled, but not deleted»; явный выбор
  сохраняется между релизами).
- Path-установка пересобирает плагин из исходников при установке; committed
  dist заменяется сборкой. Исходников TS у встроенного провайдера нет
  (sourcemap без sourcesContent), только minified dist (host.js ~576 KB,
  app.js, server.js). Зависимости манифеста — workspace:* (вне монорепозитория
  не резолвятся). Это главный технический риск; решается спаайком на этапе 0.
- /opt/bb принадлежит root; sudo-патч отклонён владельцем как основной путь.
- Run-каталог ребёнка: `/tmp/pi-subagents-uid-<uid>/async-subagent-runs/<runId>/`
  содержит `status.json` (state, pid, turnCount, toolCount, lastActivityAt,
  sessionId родителя), `events.jsonl` (полный поток pi-событий ребёнка:
  tool_execution_start/update/end, turn_*, message_*, subagent.run.started/
  completed), `output-0.log` (транскрипт), `process-terminal.json`,
  `mission.json`. Индекс живых запусков: `.active-runs/`. pi-subagents пишет
  status атомарно (writePrivateAtomicJson) — читать безопасно.
- Словарь событий ребёнка совпадает со словарём, который хост pi уже
  транслирует для родителя → трансляцию можно переиспользовать.
- Политика событий: `item/delegation/progress|completed` — thread scope
  («Background delegations outlive their spawning turn»); поздний прогресс
  не должен попадать в диапазоны ходов.
- Agent Graph строит subagent-узлы из work rows `workKind: delegation`;
  childRows собираются из элементов с `parentToolCallId`; background-делегация
  считается работающей до завершения/handback.
- Референс: claude-code `classifyDelegation` — Task args → {type:"delegation",
  childRef: callId, label: description, background: run_in_background}.

## Approaches (рассмотренные)

1. **Форк-плагин + перехват id pi (выбран владельцем).** Копия пакета
   встроенного провайдера, патч хоста, установка как path-плагин; поэтапно:
   сначала provider id `pi-graph` (безопасно), затем disable builtin +
   provider id `pi`. Плюсы: все треды, без sudo, легитимная форма. Минусы:
   риск упаковки (пересборка из minified), ресинхронизация при обновлениях BB,
   окно переключения.
2. Sudo-патч builtin на месте — быстрее, но root и слетает каждым обновлением;
   отклонён как основной, остаётся аварийным fallback только с явного согласия.
3. Форк как новый провайдер pi-graph без перехвата — безопасно, но существующие
   треды слепые; используется как этап 1 выбранного пути.
4. Только апстрим-реквест — нет локального результата сейчас; делается
   параллельно, не заменяет билд.

## Архитектура транслятора (решённое how)

Патч — текстовые правки dist/host.js форка + добавленный модуль watcher.
Экспортируемых хуков у bundle нет (проверено), поэтому текстовый патч
неизбежен; якоря — уникальные строки `case"tool_execution_start":` и
`case"tool_execution_end":` в delta-трансляторе. Ресинхронизация — отдельный
поставляемый артефакт, не пункт риска: скрипт патча с уникальными якорями и
drift-детекцией (громкий отказ при несовпадении), процедура ресинхронизации
после обновления BB, проверка meta.json (dist/*.meta.json встроенного пинает
pluginId "provider-pi" — при сборке форка meta должна перегенерироваться).

1. **Открытие делегации.** В обработчике `tool_execution_start`: если
   toolName === "subagent" → shape {type:"delegation", childRef: toolCallId,
   label: args.label ?? первые ~60 символов args.task,
   background: args.async !== false}, презентация по образцу claude-code
   delegationPresentation. Item open остаётся turn-scoped (запуск происходит
   внутри хода).
2. **Привязка к run.** В `tool_execution_end` для subagent: результат события —
   `i.unknown().passthrough()`, поле `result.details` доступно напрямую и
   содержит `{mode, runId, asyncId, asyncDir, toolCallId}` (async-execution.js).
   Привязка детерминированная, без regex по тексту квитанции. Async:
   зарегистрировать watcher (bridge sessionId, callId, runId, asyncDir).
   Foreground (async: false): watcher не создаётся; делегация закрывается здесь
   же с summary из результата (details.results / текст), карточка завершённой
   делегации без live-шагов. Если details нет (ошибка запуска) — делегация
   закрывается как обычный вызов.
3. **Watcher (ядро).** Живёт в host-side бридже (daemon plugin host), не в
   pi-child: fs.watch на status.json/events.jsonl + polling fallback (образец:
   async-job-tracker pi-subagents). Байтовый курсор по events.jsonl; новые
   события ребёнка tool_execution_start/end транслируются существующим
   классификатором в item-дельты с providerItemId = `<runId>:<childCallId>`
   (защита от коллизий) и key.parentRef = callId родителя (→ parentToolCallId).
   Поздние child-элементы (ход родителя уже закрыт) открываются с
   `attach: "currentOrLast"` — проверено: резолвер L = currentTurnId ??
   lastTurnId, серверный сборщик childrenByParentCallId вкладывает детей в
   делегацию вне границ ходов и расширяет её границы до границ детей.
   Сама делегация (background: true) — thread-attached: open/progress/close
   без открытого хода, события delegation/progress|completed thread-scoped.
   Тексты/размышления ребёнка не стримим (non-goal). Параллельные/chain-шаги
   одного запуска (events с subagentStepIndex) в v1 рендерятся плоским списком
   под одной делегацией с именем агента шага в презентации (my call);
   группировка по шагам — фаза 2.
4. **Завершение.** subagent.run.completed в events.jsonl либо терминальный
   status.json/process-terminal.json → delegation completed с summary
   (хвост output-0.log / отчёт из статуса), закрытие незакрытых child items,
   дерегистрация watcher. stopped/failed → соответствующий статус ошибки.
5. **Жизненный цикл.** Бридж долгоживущий: delta-потребитель daemon хранит
   состояние сессии между ходами (lastTurnId, openItemsByKey), provider-сессии
   переживают idle (настройка idleProviderSessionTimeoutMinutes, 0 = без
   таймаута), host-объект переживает рестарт pi-child. Очистка watcher на
   thread/stop и shutdown сессии; терпимость к ENOENT (retention удаляет
   каталоги). Восстановление после рестарта хоста по `.active-runs/`
   (sessionId в status.json) — builder's call: реализовать или отложить.

## Этапы и верификация

**Этап 0 — спаайк упаковки (gate).** Собрать пакет форка: копия dist, манифест
(bb-plugin-pi-delegation, provider id pi-graph), разбор workspace-зависимостей.
Проверить: path-установка проходит, провайдер pi-graph появляется в пикере,
новый тред на нём выполняет обычный ход (модели, инструменты, settlement).
Fallback'и при провале пересборки: точки входа манифеста прямо на dist-файлы;
git-установка из локального репозитория; минимальная TS-обёртка, реэкспортящая
bundle. Если упаковка невозможна без sudo — стоп, доклад владельцу.

**Этап 1 — транслятор на pi-graph.** Реализовать п.1–5. Верификация: в новом
pi-graph треде запустить async-сабагента; проверить (а) work row workKind
delegation в `bb thread log --json`, (б) узел subagent в `bb agent-graph --json`
с child steps пока ребёнок работает, (в) completed с отчётом после завершения,
(г) ход родителя не затронут, обычный tool-поток работает как раньше,
(д) поздние child-элементы после конца хода принимаются и вкладываются в
делегацию (ключевой тест Q1), (е) параллельный запуск (2+ шага) выглядит
корректно под одной делегацией, (ж) foreground-запуск даёт завершённую
карточку делегации с summary, без watcher и без live-шагов.

**Этап 2 — перехват id pi.** Форк объявляет provider id pi; `bb plugin disable
provider-pi`; установка/обновление форка; проверить существующие треды (этот
тред и flight-informer): новый async-запуск виден как делегация. Окно между
disable и install — pi-треды не работают; переключение выполнять вне pi-треда
(терминал/другой провайдер). Откат: `bb plugin enable provider-pi` + удаление
форка; проверить, что треды снова работают на builtin.

**Параллельно:** фича-реквест в BB со ссылкой на патч.

## Риски

- **Упаковка (главный):** пересборка minified dist может не пройти → этап 0
  gate, fallback'и выше, стоп-доклад вместо sudo.
- **Дрейф патча при обновлении BB:** якорный скрипт + процедура ресинхронизации;
  после обновления builtin форк отстаёт до ресинхронизации (документировать).
- **Окно переключения:** краткий простой pi-тредов; mitigation — переключение
  вне pi-треда, готовый откат.
- **Sequence-политики позднего прогресса:** эмиссия строго thread-scoped по
  существующей политике delegation/progress; тест «прогресс после конца хода».
- **Коллизии id / утечки watcher:** префикс runId, очистка на shutdown/ENOENT.

## Builder-check: закрытые вопросы (проверено по коду, 2026-11-27)

- **Q1 (поздние child-элементы):** да, поддержано. delegation background:true —
  thread-attached (open/progress/close без хода); child tool items между ходами —
  через attach:"currentOrLast" (L = currentTurnId ?? lastTurnId); серверный
  сборщик childrenByParentCallId вкладывает детей по parentToolCallId вне
  границ ходов. noTurnFallback — только диагностика (provider/unhandled), не
  путь элементов. Тест (д) этапа 1 закрывает остаточный риск.
- **Q2 (резидентность бриджа):** да. Состояние сессии живёт между ходами в
  daemon; idle-сессии не убиваются по умолчанию (idleProviderSessionTimeoutMinutes,
  0 = без таймаута); watcher в host-side бридже переживает рестарт pi-child.
  Сигнал очистки — thread/stop + session shutdown.
- **Q3 (details):** доступны напрямую (result unknown + passthrough);
  привязка runId/asyncDir детерминированная, regex не нужен.
- **Q4 (один вызов = один run):** да, один root runId = имя каталога;
  parallel/chain — шаги внутри одного run (subagentStepIndex в events.jsonl).
  v1: плоский список шагов под одной делегацией (my call).
- **Q5 (seam):** экспортируемых хуков нет; текстовый патч по якорям неизбежен.
  Ресинхронизация оформлена как поставляемый артефакт (см. архитектуру).

## Решённый вопрос владельца (Q6)

Foreground-сабагенты (async: false) сейчас — generic tool row, без карточки
делегации и без шагов ребёнка. **Решение владельца (2026-11-27): вариант (б)** —
добавить для foreground завершённую карточку делегации (без live-шагов);
классификатор распознаёт subagent в обоих режимах, details есть у обоих.
Цель «все pi-треды показывают делегацию» выполняется для async и foreground.

## Что остаётся builder'у

- Точные kinds дельт для thread-scoped эмиссии и parentToolCallId в pi-хосте
  (читать путь эмиссии claude-code backgroundTask/delegation как референс).
- Восстановление watcher после рестарта хоста: реализовать или отложить.
- Детали презентации (иконки, sublabel), интервал polling, ширина классификации
  child-шагов (какие инструменты ребёнка показывать).
- Механика сборки пакета форка в рамках этапа 0 (выбор working fallback).
