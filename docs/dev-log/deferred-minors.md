# Deferred Minor findings (накоплены по задачам, для триажа финальным ревью)

Финальный ревьюер: decides which MUST be fixed before merge vs acceptable. Each was calibrated Minor by its task reviewer (no Critical/Important survived any task review).

## Task 1 (пакет форка + env)
- T1-M1: dist/server.meta.json pluginId "provider-pi" устарел (host/app meta = pi-delegation). Hygiene; brief gate требовал только host.meta.json.
- T1-M2: dist/server.js env-contribution callback без try/catch на чтение ~/.bb/plugins/magpie/secrets/proxySecret — ENOENT (magpie отсутствует/путь сменился) → криптическая ошибка старта треда. Coupling на magpie 0.2.x документирован ponytail-комментарием.

## Task 2 (shapes + патч-инфраструктура)
- T2-M1: --check сообщает "marker absent" но exit 0 при уникальных якорях (нет warn). Brief скоупит --check только на drift.
- T2-M2: idempotency source.includes(PATCH_MARKER) — теоретический false-positive если builtin содержит литерал (проверено: отсутствует).
- T2-M3: test baseHost construction coupling документирован в комментарии теста.

## Task 3 (делегация + foreground)
- T3-M3: unbounded __piDelegationRegistrations array (stub) — RESOLVED in Task 4 (Map + lifecycle cleanup).
- T3-M4: test/fixtures/pristine-translator.txt замороженный snapshot — real-host test + --check ловят drift.

## Task 4 (живой watcher)
- T4-M1: broad catch в tick (delegation-watcher.mjs:402) ловит все исключения включая programming errors; inner functions уже ловят IO. Defensive, намеренный; poll interval ограничивает частоту.
- T4-M2: delegationStatusOf binary mapping (complete→completed, else→failed) — соответствует бинарной модели BB-протокола (нет "stopped" статуса в assembler).

## Task 5 (lifecycle + resync)
- T5-M1: __piDelegationDisposeThread вызывается с 2 аргументами (threadId, sentinel), принимает 1 — sentinel для regex idempotency, JS игнорирует. Coupling не документирован в watcher source (добавить комментарий).
- T5-M2: vanished-dir detach оставляет delegation-карточку pending (unregister без item.close). Low probability (retention pi-subagents трогает только terminal runs). Рассмотреть failed close "run directory removed before completion".
- T5-M3: resync.md hardcodes commit 01e1c9b как pristine base — при rebase/GC ломается. Добавить альтернативный источник (копия из /opt/bb builtin dist).

## Санкционированные rulings (НЕ дефекты, контекст)
- Bounded busy synthetic turn (variant 2): cosmetic "interrupted" child-шагов в quiet gaps; короткие "Automatic turn" на batch в thread log. Принято (альтернатива — блокировка ввода — отклонена).
- Workflow-parallel (multi-child workflow-скрипт, отдельные run-каталоги детей) = фаза 2 (spec non-goal). v1: single-run multi-step flat + параллельные run разные callId/runId.
- Host-restart recovery (.active-runs/) отложен в фазу 2 (spec builder's call, YAGNI).
- Foreground summary гейт !isError (не binding) — spec-mandated (pi-subagents 0.90 foreground receipts без asyncDir).
