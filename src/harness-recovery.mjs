import { join } from 'node:path';
import { createDshHarness2Model, practiceRoute } from './harness2.mjs';

// Only the SDK interprets game evidence, scores replays and decides which probe fits.
// DSH owns identity, model routing, approval and the lifetime of each observer.
export function recoveryScope(config, facts) {
  const scope = facts?.experience?.scope, world = facts?.world;
  if (!scope?.realm || !scope.account || !scope.agent || !world?.key ||
      !['vanilla-login', 'vanilla-respawn'].includes(world.source)) return;
  const { host, port = 25565 } = config.minecraft;
  return {
    server: JSON.stringify([host, port, config.serverPack ?? 'none',
      facts.experience.serviceScope?.realm, scope.realm, scope.account]),
    agent: JSON.stringify([config.name, scope.agent]),
    world: world.key,
  };
}

export function createDshRecovery({ config, sdk, dataDir, sessionId, llm, runtime, log, signal, now = Date.now }) {
  const settings = config.harness2;
  if (settings?.enabled !== true || settings.autoRecovery !== true) return;
  if (!settings.worker?.command || !settings.worker.workspace) throw Error('Harness2 recovery requires an explicit worker');
  const model = createDshHarness2Model(llm, practiceRoute(config, sessionId, 'mc-recovery'),
    { report: event => runtime()?.metrics?.report(event) }, { recovery: true });
  const train = sdk.learning.harnessRecoveryTrainer({
    directory: join(dataDir, 'practice', 'recovery-jobs'), worker: settings.worker, model,
  });
  // The selected pack maps both task and lifecycle envelopes into its own namespace.
  const prefix = config.serverPack === 'qiandengji' ? 'mymc' : 'minecraft';
  let loop, identity, advice, closed = false;
  function reset() {
    loop?.close();
    loop = identity = advice = undefined;
  }
  function close() { closed = true; reset(); }
  signal?.addEventListener('abort', close, { once: true });
  function observe(event, facts) {
    const body = runtime();
    if (closed || signal?.aborted || !body || event.run !== body.journal.run) return;
    if (event.meta?.worldTransition || (loop && event.type === prefix + '.event' && !body.status().connection?.ready)) return reset();
    if (event.type !== prefix + '.task' || event.execution?.kind !== 'task' || event.execution.terminal !== true ||
        event.contextDelivery !== 'deliver' || event.meta?.priorMap || event.meta?.workerOwnedExecution ||
        body.isWorkerExecution?.('task', event.execution.id)) return;
    try {
      const scope = recoveryScope(config, facts());
      if (!scope) return reset();
      const key = JSON.stringify(scope);
      if (identity !== key) {
        reset();
        loop = new sdk.learning.RecoveryLoop({
          directory: join(dataDir, 'practice', 'field'), scope, train, now,
          adopt: ({ method }) => settings.adoptRecovery === true && method.wins >= 2 && method.losses === 0,
          notify: e => log.info('Harness2 recovery %s %s %s', e.kind, e.event, e.job ?? ''),
        });
        identity = key;
      }
      const delivery = loop.observe(event.execution);
      // An unsuccessful follow-up must retire a withdrawn suggestion immediately.
      if (advice && !delivery && loop.snapshot().slots[advice.probe.kind]?.method?.id !== advice.probe.job)
        advice = undefined;
      if (delivery) advice = { at: now(), id: event.execution.id, probe: delivery };
      else if (event.execution.phase === 'completed' || event.execution.phase === 'cancelled') advice = undefined;
    } catch {
      reset();
      log.warn('Harness2 recovery skipped. The original game receipt is unchanged.');
    }
  }
  function context() {
    if (!loop) return;
    const status = runtime()?.status();
    if (!status?.connection?.ready || identity !== JSON.stringify(recoveryScope(config, status.facts))) return reset();
    if (advice && now() - advice.at < 45_000) return advice;
  }
  return { observe, context, reset, close, idle: () => loop?.idle(), snapshot: () => loop?.snapshot() };
}
