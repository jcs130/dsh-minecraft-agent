/** Dedicated System 1 decision port (e.g. Jev / fast decision endpoint) + System 2 DSH model discovery. */
import { prepareDshNativeStreams } from './dsh-native-streams.mjs';
prepareDshNativeStreams();
const sdkDecisions = await import('agent-mc-world/decisions');

export const isDecisionModel = model => typeof model === 'string' &&
  /^(?:[\w.-]+\/)?(?:StartLux-Decision|jev)(?:[-_.][\w.-]+)?$/i.test(model);

const MAX_LIST_MODELS = 100;
/** Enumerate currently routable DSH provider/model pairs for System 2 main-model selection. */
export async function listDshModels(ctx) {
  const llm = ctx?.llm;
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return [];
  let providers;
  try { providers = llm.listProviders() ?? []; } catch { return []; }
  const out = [];
  for (const provider of providers) {
    if (!provider?.id) continue;
    try {
      const models = await llm.listModels(provider.id);
      for (const model of models ?? []) {
        if (!model?.id) continue;
        out.push({
          provider: String(provider.id),
          providerLabel: String(provider.label ?? provider.name ?? provider.id),
          model: String(model.id),
          modelLabel: String(model.label ?? model.name ?? model.id),
        });
        if (out.length >= MAX_LIST_MODELS) return out;
      }
    } catch { /* Ignore broken/unconfigured provider and continue enumerating remaining ones. */ }
  }
  return out;
}

function reportSystem1Metric(metrics, phase, { id, model, outcome, elapsedMs, ttftMs, usage }) {
  if (!metrics || typeof metrics.report !== 'function') return;
  const inputTokens = usage?.inputTokens ?? usage?.input_tokens;
  const outputTokens = usage?.outputTokens ?? usage?.output_tokens;
  const cachedTokens = usage?.cacheReadTokens ?? usage?.cached_input_tokens;
  try {
    metrics.report({
      kind: 'model',
      id,
      role: 'system1',
      model,
      phase,
      ...(outcome ? { outcome } : {}),
      ...(Number.isFinite(elapsedMs) ? { elapsedMs } : {}),
      ...(Number.isFinite(ttftMs) ? { ttftMs } : {}),
      ...(Number.isSafeInteger(inputTokens) ? { inputTokens } : {}),
      ...(Number.isSafeInteger(outputTokens) ? { outputTokens } : {}),
      ...(Number.isSafeInteger(cachedTokens) ? { cachedInputTokens: cachedTokens } : {}),
    });
  } catch { /* Metrics emission must never abort decision flow. */ }
}

/** Build a dedicated System 1 `DecisionPort` targeting a Jev / native or explicit OpenAI-compatible decision endpoint. */
export function createCustomDecisionPort({ settings, secret = name => process.env[name] ?? '', signal, metrics, coreDecisions = sdkDecisions, fetchImpl = fetch }) {
  const protocol = settings?.protocol ?? 'native';
  if (!['native', 'openai-chat', 'openai-responses'].includes(protocol)) throw Error('Invalid System 1 protocol');
  let url;
  try { url = new URL(settings?.endpoint ?? ''); } catch { throw Error('Invalid System 1 endpoint URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error('Invalid System 1 endpoint URL');
  }
  if (settings?.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.apiKeyEnv)) {
    throw Error('Invalid System 1 API key env var name');
  }
  if (!isDecisionModel(settings.model)) throw Error('System 1 requires a dedicated StartLux-Decision or Jev model');
  if (protocol === 'native' && !url.pathname.replace(/\/$/, '').endsWith('/v1/systemone'))
    throw Error('Native System 1 requires /v1/systemone');
  if (protocol !== 'native' && !url.pathname.endsWith(protocol === 'openai-chat' ? '/chat/completions' : '/responses'))
    throw Error('System 1 endpoint does not match the explicit protocol');

  const observe = outcome => {
    const state = outcome?.state;
    if (!state || !metrics) return;
    if (state === 'started') {
      reportSystem1Metric(metrics, 'start', { id: `sys1:${outcome.id}`, model: outcome.model ?? settings.model ?? 'system1' });
    } else if (state === 'completed' || state === 'failed') {
      reportSystem1Metric(metrics, 'finish', {
        id: `sys1:${outcome.id}`,
        model: outcome.model ?? settings.model ?? 'system1',
        outcome: state === 'completed' ? 'success' : 'failed',
        elapsedMs: outcome.elapsedMs,
        usage: outcome.usage,
      });
    }
  };

  if (typeof coreDecisions?.createDecisionPort !== 'function') throw Error('Missing SDK createDecisionPort');
  return coreDecisions.createDecisionPort(() => ({
    endpoint: url.href, protocol, model: settings.model, apiKeyEnv: settings.apiKeyEnv || undefined,
    timeoutMs: settings.timeoutMs ?? 2000,
  }), { secret, observe, signal, fetch: fetchImpl });
}

/** Resolve the optional dedicated System 1 DecisionPort. Absent by default (`mode !== 'custom'`). */
export function createSystem1Port({ config, signal, metrics, coreDecisions, fetchImpl = fetch }) {
  if (isDecisionModel(config?.model)) throw Error('System 1 cannot be the main model');
  const sys1 = config?.system1;
  if (!sys1 || sys1.mode !== 'custom') return undefined;
  const getMetrics = typeof metrics === 'function' ? metrics : () => metrics;
  const metricsProxy = {
    report: event => getMetrics()?.report?.(event),
  };
  return createCustomDecisionPort({
    settings: sys1,
    secret: name => process.env[name] ?? '',
    signal,
    metrics: metricsProxy,
    coreDecisions,
    fetchImpl,
  });
}

/** Attach optional host-side combat tactical driver when dedicated System 1 and combat mode are enabled. */
export function createSystem1CombatLoop({ config, runtime, decisions, log, coreDecisions }) {
  const combatMode = config?.system1?.combatMode ?? 'shadow';
  if (!decisions || !['shadow', 'act'].includes(combatMode)) return null;
  const HostCombatDriver = coreDecisions?.HostCombatDriver;
  if (typeof HostCombatDriver !== 'function' || typeof runtime?.hostTactics !== 'function') return null;
  const timeoutMs = Math.max(100, Math.min(config?.system1?.timeoutMs ?? 2000, 5000));
  return new HostCombatDriver(
    () => ({
      hostDecisions: {
        combat: {
          enabled: true,
          mode: combatMode,
          connection: 'host',
          model: config.system1.model,
          timeoutMs,
          minIntervalMs: 750,
          maxAgeMs: 500,
          minConfidence: 0.55,
          minMargin: 0.1,
        },
      },
    }),
    {
      call: (args, signal) => runtime.hostTactics(args, { signal }),
      report: (event, data) => log?.info?.('Minecraft System 1 combat decision', {
        event: `mc-task-agent.system1.combat.${event}`,
        data,
      }),
      decisions,
    },
  );
}
