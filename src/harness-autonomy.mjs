// status().facts is the complete SDK view. In particular some currentFacts()
// versions omit performanceActivity even when they expose decisionStability.
export function readAutonomyState(runtime, injected = false) {
  const { connection, phase, run, facts } = runtime.status();
  const execution = runtime.executionState?.();
  return { execution, facts, injected, barrier: runtime.pendingBarrier?.(),
    ready: connection?.ready === true && phase === 'started' && !!execution && execution.run === run };
}

function activityBlocksIdle({ facts, injected, nowMs = Date.now() }) {
  const decision = facts?.decisionStability, guards = decision?.guards;
  const activity = facts?.performanceActivity, queue = facts?.liveQueue;
  const recent = at => Number.isFinite(at) && nowMs - at >= -1000 && nowMs - at <= 5000;
  if (facts === null || queue && (!recent(queue.observedAt) || queue.running || queue.hold || queue.waiting?.length !== 0))
    return true;
  // Adapter snapshots are cached. Unknown native work and stale samples cannot
  // establish idleness. Mineflayer publishes a separate performance scope.
  if (injected || (guards && Object.hasOwn(guards, 'nativePending'))) {
    if (guards?.pending !== false || guards.nativePending !== false || !activity ||
        !decision.identity || activity.scopeId !== decision.identity ||
        decision.sampledAtMs !== activity.observedAt) return true;
  }
  return !!activity && (activity.mode !== 'idle' || !recent(activity.observedAt));
}

/** Translate native DSH lifecycle and SDK evidence into the shared core policies.
 * Keep advice for the next context separate from one-use idle cues. */
export class CoreGoalAdvice {
  constructor(core) { this.core = core; }

  // The SDK owns action admission, durable receipts and result lookup.
  // Pause or goal replacement cannot settle an outstanding action in this body run.
  isPendingBody(receipt) {
    return !!this.pendingBody && receipt?.kind === 'task' && (!this.pendingBody.id || this.pendingBody.id === receipt.id)
      && (this.pendingBody.wireId ?? this.pendingBody.requestId) === receipt.evidence?.requestId;
  }

  trackBody(execution, receipt, submitted = false, lookup) {
    if (receipt?.kind !== 'task' || !receipt.id) return false;
    const { requestId, status } = receipt.evidence ?? {};
    if (!requestId) return false;
    const pending = this.pendingBody;
    // An MCP request ID may be encoded by the SDK before reaching a body.
    // Bind that alias only from an explicit original-ID lookup with matching
    // SDK task evidence. Do not derive transport IDs or adopt another write.
    if (pending) {
      if (!execution?.run || execution.run !== pending.run || submitted) return false;
      const originalRead = lookup?.id === pending.requestId;
      if (lookup?.id && !originalRead && lookup.id !== pending.wireId) return false;
      if (!this.isPendingBody(receipt) && !(originalRead && !pending.id
        && lookup.data?.requestId === requestId && lookup.data.status === status
        && lookup.data.terminal === receipt.terminal && lookup.data.retryAllowed === false)) return false;
      if (!pending.id && pending.generation !== execution.generation && !originalRead) return false;
    }
    if (receipt.terminal === true && ['completed', 'failed', 'rejected', 'unsupported', 'blocked_by_safety'].includes(status)) {
      this.pendingBody = undefined;
    } else if ((submitted || pending) && (status === 'unknown' || status === 'accepted')) {
      this.pendingBody = { run: pending?.run ?? execution?.run, generation: pending?.generation ?? execution?.generation,
        id: receipt.id, requestId: pending?.requestId ?? requestId, wireId: requestId,
        unknown: status === 'unknown' || !!pending?.unknown };
    } else return false;
    return !!pending;
  }

  scope(goal, execution, ready) {
    // Rebuilding presentation state must never settle an outstanding write.
    const key = ready && goal?.phase === 'active' && goal.activation === 'armed' &&
      execution?.phase === 'started' && JSON.stringify([goal.id, execution.run, execution.generation]);
    if (!key) { this.state = undefined; return; }
    const { ActivityPlanner, AutonomyRecoveryPolicy, IdleReadinessWakePolicy } = this.core;
    if (this.state?.key !== key) this.state = {
      key, turn: 0, heldMs: 0, planner: ActivityPlanner && new ActivityPlanner(),
      recovery: AutonomyRecoveryPolicy && new AutonomyRecoveryPolicy(),
      idle: IdleReadinessWakePolicy && new IdleReadinessWakePolicy(),
    };
    return this.state;
  }

  resetIdle(state) {
    state.idle?.reset();
    state.heldMs = 0;
    state.cue = undefined;
    state.wake = undefined;
  }

  observe(frame, name, args, result, read) {
    let checkedPending = false;
    if (name.endsWith('_body')) {
      if (args.op === 'act' || args.op === 'result') {
        checkedPending = this.trackBody(frame.execution, result.execution, args.op === 'act',
          args.op === 'result' ? { id: args.requestId, data: result.data } : undefined);
      }
      // HarnessBridge can lose the MCP acknowledgement before learning a task id.
      // Keep the original request for reconciliation, never infer success or replay.
      if (!this.pendingBody && ['act', 'stop'].includes(args.op)
        && result.data?.status === 'unknown' && result.data.retryAllowed === false && result.data.requestId)
        this.pendingBody = { run: frame.execution?.run, generation: frame.execution?.generation,
          requestId: result.data.requestId, unknown: true };
    }
    const state = this.scope(frame.goal, frame.execution, frame.ready);
    if (!state) return checkedPending;
    if (this.busy(frame) || this.core.acceptedIdleWork?.(name, args, result)) {
      this.resetIdle(state);
    }
    const receipt = result.execution;
    if (name.endsWith('_body') && receipt?.kind === 'task') {
      state.activity = undefined;
      state.correction = undefined;
    }
    if (receipt?.terminal && ['blocked', 'rejected'].includes(receipt.phase)) {
      state.signal = { kind: 'blocked', fingerprint: name + ':' + receipt.phase };
    } else if (read?.knownIdle && !read.newInformation) {
      state.signal = { kind: 'read', fingerprint: read.selectorHash };
    } else state.signal = { kind: 'interrupted' };
    return checkedPending;
  }

  busy({ execution, barrier, managedPending, facts }) {
    const guards = facts?.decisionStability?.guards;
    return guards?.pending === true || guards?.nativePending === true ||
      !!this.pendingBody || !!barrier || !!managedPending || !execution ||
      [execution.activeCount, execution.detachedCount, execution.pendingCalls, execution.pendingTactics].some(count => count !== 0);
  }

  // A performance reading can veto an idle notice without revoking an
  // authorized owner's ability to resolve a busy inventory or read a receipt.
  idleBlocked(frame) { return this.busy(frame) || activityBlocksIdle(frame); }

  invalidateIdle(frame) {
    const state = this.scope(frame.goal, frame.execution, frame.ready);
    if (state) this.resetIdle(state);
  }

  sample(frame, { endTurn = false, events = [] } = {}) {
    const { goal, execution, ready, facts, nowMs = Date.now() } = frame;
    const state = this.scope(goal, execution, ready);
    for (const event of events) {
      if (event.execution?.terminal && (!event.run || event.run === execution?.run)) this.trackBody(execution, event.execution);
    }
    if (!state) return;
    const busy = this.idleBlocked(frame);
    const scope = facts?.performanceActivity?.scopeId;
    if (state.activityScope !== undefined && state.activityScope !== scope) this.resetIdle(state);
    state.activityScope = scope;
    if (busy || events.some(event => this.core.idleTaskEffect?.(event))
      || state.wake && (state.wake.revision !== goal.revision || state.wake.execution !== execution.revision)) {
      this.resetIdle(state);
      state.correction = undefined;
    }
    // DSH can be busy when the SDK issues its one initial/retry cue. Keep it
    // until host admission or a real wake consumes it. A turn boundary may
    // sample readiness but must never schedule the next turn itself.
    const cue = !state.wake && state.idle?.sample({ nowMs: nowMs - state.heldMs, ready, busy });
    if (cue) {
      state.cue = cue;
      state.wake = { cue, atMs: nowMs, revision: goal.revision, execution: execution.revision };
    }
    state.atBoundary = endTurn;
    const work = this.core.currentIdleWork?.(facts, nowMs);
    const stage = work?.goal;
    const progress = stage && stage.total > 0 ? { progress: stage.completed, target: stage.total } : {};
    state.activity = state.planner?.plan({
      nowMs, ready, busy, unknownRequestId: this.pendingBody?.unknown && this.pendingBody.run === execution.run
        ? this.pendingBody.requestId : undefined,
      goal: { id: goal.id + '/' + (stage?.slot ?? 'host'), ...progress, blocked: !!work?.blockedBuild },
      // Only the already armed goal and inspection of host-held facts are authorized.
      options: [{ id: 'goal', kind: 'resume', available: true },
        { id: 'facts', kind: 'inspect', available: !!facts }],
    });
    if (endTurn) {
      const advanced = stage && state.lastStage?.slot === stage.slot && stage.completed > state.lastStage.completed;
      const signal = busy ? { kind: 'busy' } : advanced
        ? { kind: 'progress', evidenceId: [stage.slot, stage.revision, stage.completed].join(':') }
        : state.signal ?? { kind: 'idle', fingerprint: 'no_call' };
      state.correction = state.recovery?.sample({ turn: ++state.turn, signal });
      state.lastStage = stage && { slot: stage.slot, completed: stage.completed };
      state.signal = undefined;
    }
  }

  takeIdleCue(frame) {
    const state = this.scope(frame.goal, frame.execution, frame.ready);
    const wake = state?.wake;
    if (!wake || state.atBoundary) return;
    if (this.idleBlocked(frame) || state.activityScope !== frame.facts?.performanceActivity?.scopeId ||
        wake.revision !== frame.goal.revision || wake.execution !== frame.execution.revision)
      return this.resetIdle(state);
    state.wake = undefined;
    // The SDK owns retry timing. Exclude time that a cue spent waiting for
    // the host, so a long turn cannot cause two notices on consecutive polls.
    state.heldMs += Math.max(0, (frame.nowMs ?? Date.now()) - wake.atMs);
    return wake.cue;
  }

  snapshot({ goal, execution, ready }) {
    const state = this.scope(goal, execution, ready);
    const pending = this.pendingBody?.run === execution?.run ? this.pendingBody : undefined;
    if (state) return { activity: state.activity, recovery: state.correction ?? undefined,
      originalRequestId: pending?.generation === execution.generation ? pending?.requestId : undefined,
      ...(pending && pending.generation !== execution.generation ? { priorBodyRequestId: pending.requestId } : {}),
      idleCue: state.cue };
  }
}

/** Host continuation policy. No model loop, game actions or fabricated success. */
export function autonomyPolicy(config = {}) {
  const value = config.autonomy ?? {};
  // Neither an ordinary objective nor an idle reminder is standing permission.
  const mode = value.mode ?? 'bounded';
  if (!['continuous', 'bounded'].includes(mode)) throw Error('Invalid autonomy mode');
  const integer = (n, fallback, min, max) => {
    n ??= fallback;
    if (!Number.isSafeInteger(n) || n < min || n > max) throw Error('Invalid autonomy window');
    return n;
  };
  return { mode, continuous: mode === 'continuous',
    roundWindow: integer(value.roundWindow, 40, 2, 10000),
    stepWindow: integer(value.stepWindow, 30, 2, 1000),
    restMs: integer(value.restMs, 10000, 1000, 60000),
    maxRestMs: integer(value.maxRestMs, 60000, 1000, 300000) };
}

export function nativeGoalRounds(config = {}) {
  return autonomyPolicy(config).continuous ? autonomyPolicy(config).roundWindow : config.maxGoalRounds ?? 40;
}

/** An idle cue is a host notice on the configured agent, never a new objective,
 * user instruction, game event or task. The native goal driver owns round one. */
export class AutonomousWake {
  epoch = 0;
  constructor({ config, sessionId, continuation, advice, createMessage }) {
    this.objective = config.goal?.trim();
    this.enabled = config.autonomousWake === true && continuation.policy.continuous && !!this.objective;
    Object.assign(this, { sessionId, continuation, advice, createMessage });
    this.maxTokens = new MaxTokenRecovery(this, config.recoverMaxTokens === true && this.enabled);
    this.stats = { enabled: this.enabled, sent: 0, maxTokens: this.maxTokens.stats };
  }
  bind(goal) {
    this.goalId = this.enabled && goal?.objective?.trim() === this.objective ? goal.id : undefined;
  }
  suspend() { this.epoch++; this.goalId = undefined; this.notice = undefined; this.maxTokens.cancel(); }
  eligible(frame, activation = 'armed') {
    const { agent, agents, goal, execution, ready, blocked } = frame;
    if (!this.goalId || !ready || blocked || this.continuation.hold || !this.continuation.owns(goal)
      || goal.id !== this.goalId || goal.objective?.trim() !== this.objective
      || goal.phase !== 'active' || goal.activation !== activation || goal.roundsStarted >= goal.maxGoalRounds
      || !Number.isSafeInteger(goal.revision) || !execution?.run || !Number.isSafeInteger(execution.generation)
      || execution.phase !== 'started' || this.advice.busy(frame)) return false;
    return agent?.id === this.sessionId && agent.session.id === this.sessionId &&
      agents.get(this.sessionId) === agent && agents.roots?.().includes(agent) &&
      !agents.list().some(child => child.status !== 'idle' && agents.isOwnedBy(child.id, agent));
  }
  canSteer(frame) {
    return frame.agent?.status === 'idle' && frame.agent.inbox?.nextStep?.length === 0 &&
      frame.agent.inbox?.nextTurn?.length === 0 && this.eligible(frame);
  }
  poll(frame, readFrame = () => frame) {
    const { agent, goal, execution } = frame;
    if (this.advice.idleBlocked(frame)) {
      this.advice.invalidateIdle(frame);
      this.notice = undefined;
      return false;
    }
    if (!this.canSteer(frame)) return false;
    const cue = this.advice.takeIdleCue(frame);
    if (!['initial', 'retry'].includes(cue)) return false;
    const message = this.createMessage({
      source: { kind: 'mc-autonomy', form: 'notice', summary: 'Minecraft idle readiness ' + cue },
      content: [{ type: 'text', text: '宿主空闲提示。仅按已授权的当前目标核对现场、在途任务和原始回执。没有新的玩家指令，未确认的动作不得重发。' }],
    });
    this.notice = { id: message.id, revision: goal.revision, run: execution.run, generation: execution.generation,
      executionRevision: execution.revision, scope: frame.facts?.performanceActivity?.scopeId, agent };
    const latest = readFrame();
    if (!this.canSteer(latest) || !this.admit([message], () => latest)) {
      this.advice.invalidateIdle(latest);
      this.notice = undefined;
      return false;
    }
    agent.steer(message);
    this.stats.sent++;
    this.stats.lastCue = cue;
    this.stats.lastAt = new Date(frame.nowMs ?? Date.now()).toISOString();
    return true;
  }
  // The queue may have been claimed just before a pause, replacement or shutdown.
  admit(messages, readFrame) {
    if (!messages?.length || messages.some(message => message.source?.kind !== 'mc-autonomy')) return true;
    const notice = this.notice, frame = readFrame();
    if (!notice || messages.length !== 1 || messages[0].id !== notice.id) return false;
    const allowed = this.eligible(frame) && frame.agent === notice.agent && !this.advice.idleBlocked(frame)
      && notice.scope === frame.facts?.performanceActivity?.scopeId
      && notice.revision === frame.goal.revision && notice.run === frame.execution.run
      && notice.generation === frame.execution.generation && notice.executionRevision === frame.execution.revision;
    if (!allowed) {
      this.advice.invalidateIdle(frame);
      this.notice = undefined;
    }
    return allowed;
  }
}

/** A single native resume per live mount. No persisted disarm, clock alone or
 * historical lastTurn grants this permission. The native driver disarms during
 * the committed turn/end notification, which may reach us in either order. */
class MaxTokenRecovery {
  constructor(wake, enabled) {
    this.wake = wake;
    this.stats = { enabled, attempts: 0, state: enabled ? 'idle' : 'disabled' };
  }
  cancel(state = 'cancelled') {
    if (this.proof?.due) this.stats.state = state;
    this.proof = undefined;
    delete this.stats.nextAt;
  }
  enter({ agent, turn, step, messages, signal }, readFrame) {
    this.cancel();
    if (!this.stats.enabled || this.stats.attempts || step !== 1 || signal?.aborted || messages?.length !== 1) return;
    const frame = readFrame(), { goal, execution } = frame, [message] = messages;
    if (agent !== frame.agent || !this.wake.eligible(frame) ||
      execution.protocol !== 'agent-mc-execution-state/v1' || execution.scope !== 'runtime-receipts' || !execution.revision) return;
    const source = message.source;
    if (!(source?.kind === 'goal' && source.goalId === goal.id && source.revision === goal.revision
      && source.round === goal.roundsStarted + 1 || source?.kind === 'mc-autonomy' && message.id === this.wake.notice?.id)) return;
    this.proof = { agent, session: agent.session, turn, signal, id: goal.id, revision: goal.revision,
      run: execution.run, generation: execution.generation, executionRevision: execution.revision };
  }
  activation(goal) {
    const p = this.proof;
    if (!p) return;
    const last = p.session.eventAt?.(p.session.seq - 1);
    if (goal?.activation !== 'disarmed' || goal.id !== p.id || goal.revision !== p.revision ||
      last?.type !== 'turn/end' || last.data.turn !== p.turn || last.data.reason?.kind !== 'max-tokens')
      return this.cancel();
    p.disarmSeq = last.seq;
  }
  ended(session, event, now = this.wake.continuation.now()) {
    const p = this.proof;
    if (event.data.reason?.kind !== 'max-tokens') { this.cancel(); return false; }
    if (!this.stats.enabled) return false;
    if (!p || p.session !== session || p.turn !== event.data.turn || p.signal?.aborted || p.due || this.stats.attempts) {
      this.stats.state = this.stats.attempts ? 'exhausted' : 'ineligible';
      return false;
    }
    p.endSeq = event.seq;
    p.due = now + 30_000;
    Object.assign(this.stats, { state: 'cooldown', turn: p.turn, nextAt: new Date(p.due).toISOString() });
    return true;
  }
  async resume({ goals, agent, flush, ready }, readFrame) {
    const p = this.proof;
    if (!p?.due || this.stats.attempts) return false;
    const valid = () => {
      const frame = readFrame(), { goal, execution } = frame;
      return this.proof === p && ready() && !p.signal?.aborted && agent === p.agent && agent === frame.agent &&
        agent.session === p.session && Number.isSafeInteger(p.endSeq) && p.disarmSeq === p.endSeq &&
        p.session.seq === p.endSeq + 1 && agent.status === 'idle' && agent.inbox?.nextTurn?.length === 0 &&
        agent.inbox?.nextStep?.length === 0 && this.wake.eligible(frame, 'disarmed') &&
        goal.id === p.id && goal.revision === p.revision && execution.run === p.run &&
        execution.generation === p.generation && execution.revision === p.executionRevision &&
        this.wake.continuation.now() <= p.due + 30_000;
    };
    if (!valid()) { this.cancel('ineligible'); return false; }
    if (this.wake.continuation.now() < p.due) return false;
    // Spend before I/O. A failed checkpoint cannot schedule another attempt.
    this.stats.attempts++;
    try {
      await flush();
      if (!valid()) { this.cancel(); return false; }
      this.cancel('resuming');
      goals.resume(agent, { id: p.id, revision: p.revision });
      await flush();
      if (this.stats.state === 'resuming') this.stats.state = 'resumed';
      return true;
    } catch (error) { this.cancel(); this.stats.state = 'failed'; throw error; }
  }
}

/** Recheck host ownership, pending work and the very same execution snapshot
 * before extending/resuming a native window, including after a durable flush.
 * An event buffered against a disarmed rest is intentionally not an admission.
 * The event inbox cannot hand it to DSH until the owned hold has resumed. */
export function continuationGate(ports) { return executionGate(ports); }

/** A claimed notice or a safe step boundary checks the running owner. */
function executionGate({ sessionId, read, advice, eventWake }, runningOwner) {
  let first;
  return () => {
    if (eventWake) return false;
    const frame = read(), { agent, agents, execution, goal, ready, blocked } = frame;
    if (!ready || blocked || !goal || !agent || agent.id !== sessionId || agent.session?.id !== sessionId
      || (runningOwner ? agent !== runningOwner || agent.status !== 'running' : agent.status !== 'idle')
      || agents.get(sessionId) !== agent || !agents.roots?.().includes(agent)
      || agent.inbox?.nextStep?.length !== 0 || agent.inbox?.nextTurn?.length !== 0
      || agents.list().some(child => child !== agent && child.status !== 'idle' && agents.isOwnedBy(child.id, agent))
      || execution?.phase !== 'started' || !execution.run || !Number.isSafeInteger(execution.generation)
      || !execution.revision || advice.busy(frame)) return false;
    first ??= { agent, session: agent.session, goalId: goal.id,
      run: execution.run, generation: execution.generation, revision: execution.revision };
    return first.agent === agent && first.session === agent.session && first.goalId === goal.id
      && first.run === execution.run && first.generation === execution.generation
      && first.revision === execution.revision;
  };
}

/** Host guards can return a string with no permission code. Correlate the native
 * pre/execute/result hooks by execution identity, never by error text. A failed
 * preflight is not a body receipt, an authority grant or proof of a failed write. */
export function watchGameDispatch(ctx, { sessionId, tools, scope, threshold = 3 }) {
  const pending = new WeakMap();
  let owner, count = 0;
  const current = () => {
    const key = scope();
    if (key !== owner) { owner = key; count = 0; }
    return key;
  };
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.agent?.id === sessionId && tools.has(exec.name)) {
      const key = current();
      if (key) pending.set(exec, key);
    }
    return next();
  });
  ctx.on('tools/execute', (exec, next) => {
    const key = pending.get(exec);
    if (pending.delete(exec) && key === current()) count = 0;
    return next();
  });
  ctx.on('tools/result', (exec, result) => {
    const key = pending.get(exec);
    if (!pending.delete(exec) || key !== current() || exec.signal?.aborted) return;
    count = result.isError === true ? count + 1 : 0;
  });
  return {
    snapshot() {
      if (current() && count >= threshold) return { consecutivePreflightErrors: count,
        guidance: '连续多次游戏工具提议未进入执行。停止重复提交，按最近拒绝和当前权限调整方案。只选可执行且有新依据的步骤，否则有界等待。未知动作只按原 ID 核对。' };
    },
    restAtBoundary(payload, ports, continuation) {
      if (!current() || count < threshold * 2 || payload.messages?.length || payload.signal?.aborted ||
          payload.agent !== ports.agent || continuation.hold) return false;
      const frame = ports.read();
      if (ports.advice.idleBlocked(frame) || !executionGate({ ...ports, read: () => frame }, payload.agent)()) return false;
      if (!continuation.rest('no-progress', ports)) return false;
      count = 0;
      return true;
    },
  };
}

/** Same goal/session; extend native finite windows, never reset cumulative rounds.
 * Only our own holds and the native round-limit are recoverable here. An owner
 * pause/completion, foreign goal, unknown blocker or error remains authoritative.
 */
export class AutonomousContinuation {
  constructor({ config, read = () => null, write = () => {}, now = Date.now }) {
    this.policy = autonomyPolicy(config); this.write = write; this.now = now;
    this.presetObjective = config.playStyle === 'server' ? config.goal?.trim() : undefined;
    this.managedId = null; this.hold = null; this.turn = null; this.steps = 0;
    this.stats = { extendedWindows: 0, resumedWindows: 0, yields: 0, rests: 0 };
    const saved = read();
    if (saved?.schema === 'dsh-mc-continuation/v1') {
      this.managedId = typeof saved.goalId === 'string' ? saved.goalId : null;
      const h = saved.hold;
      if (this.policy.continuous && h && h.goalId === this.managedId && Number.isSafeInteger(h.revision) && Number.isFinite(h.notBefore)
        && ['step-window','no-progress','noop'].includes(h.reason)) this.hold = { ...h };
      for (const key of Object.keys(this.stats)) if (Number.isSafeInteger(saved.stats?.[key]) && saved.stats[key] >= 0) this.stats[key] = saved.stats[key];
    }
  }
  save() { this.write({ schema: 'dsh-mc-continuation/v1', goalId: this.managedId, hold: this.hold, stats: this.stats }); }
  bind(goal) {
    if (!this.policy.continuous || !goal) return;
    if (this.presetObjective && goal.objective?.trim() !== this.presetObjective) return;
    if (this.managedId !== goal.id) { this.managedId = goal.id; this.hold = null; this.turn = null; this.steps = 0; this.save(); }
  }
  /** Only call with this exact agent's native GoalService view. Native arming
   * supplies continuation authority for a new owner-directed goal after setup. */
  bindArmed(goal) { if (goal?.phase === 'active' && goal.activation === 'armed') this.bind(goal); }
  suspend() { this.hold = null; this.turn = null; this.steps = 0; this.save(); }
  wake(categories) {
    if (this.hold && categories.some(kind => ['danger','mention','whisper'].includes(kind))) {
      this.hold.notBefore = this.now(); this.save();
    }
  }
  owns(goal) { return this.policy.continuous && !!goal && goal.id === this.managedId &&
    (!this.presetObjective || goal.objective?.trim() === this.presetObjective); }
  rest(reason, { goals, agent }, delay) {
    const goal = goals.get(agent);
    if (!this.owns(goal) || goal.phase !== 'active' || goal.activation !== 'armed') return false;
    goals.disarm(agent);
    const notBefore = this.now() + (delay ?? Math.min(this.policy.maxRestMs, this.policy.restMs * 2 ** Math.min(4, this.stats.rests)));
    this.hold = { goalId: goal.id, revision: goal.revision, reason, notBefore };
    this.stats[reason === 'step-window' ? 'yields' : 'rests']++;
    this.save(); return true;
  }
  /** DSH has already removed next-step messages from its inbox before pre-step.
   * Allow exactly one additional decision for a freshly claimed operator notice.
   * Never reconstruct a message from history, or infer authorization from text. */
  noticeBoundary({ turn, step, messages, signal, agent }, ports) {
    if (!this.policy.continuous || this.turn !== turn || this.steps !== this.policy.stepWindow
      || step !== this.steps + 1 || messages?.length !== 1) return;
    const [message] = messages, source = message.source;
    if (message.role !== 'user' || !message.id || source?.kind !== 'mc-harness' || source.form !== 'notice'
      || !/^Operator request [\w.-]{1,100}$/.test(source.summary)
      || !message.content?.some(block => block.type === 'text' && block.text?.trim())) return;
    const { id, revision } = ports.goals.get(ports.agent) ?? {};
    const live = executionGate(ports, agent);
    return () => {
      const goal = ports.goals.get(ports.agent);
      if (agent !== ports.agent || !this.owns(goal) || this.hold || signal?.aborted || goal.phase !== 'active'
        || goal.activation !== 'armed' || goal.id !== id || goal.revision !== revision
        || this.turn !== turn || this.steps !== this.policy.stepWindow) return false;
      if (live()) return true;
      // Fall back to the normal window hold. Only the original goal may be disarmed.
      this.rest('step-window', ports, 250);
      return false;
    };
  }
  /** Reject the next step at a safe native boundary; do not cancel a body task. */
  beforeStep(turn, ports) {
    const goal = ports.goals.get(ports.agent);
    if (!this.owns(goal) || goal.phase !== 'active') return true;
    if (this.turn !== turn) { this.turn = turn; this.steps = 0; }
    if (this.steps < this.policy.stepWindow) return true;
    this.rest('step-window', ports, 250);
    // Never reject while the goal remains active and armed, or
    // dsh-goal-round-driver marks the goal permanently prompt-rejected.
    const after = ports.goals.get(ports.agent);
    return after?.phase === 'active' && after?.activation === 'armed';
  }
  admitted(turn) { if (this.turn !== turn) { this.turn = turn; this.steps = 0; } this.steps++; }
  async tick({ goals, agent, flush, ready = () => true, beforeResume = () => {}, recoverDisarmed }) {
    if (!ready() || agent.status !== 'idle') return false;
    let goal = goals.get(agent);
    if (!this.owns(goal)) return false;
    const prepared = this.hold?.extension;
    if (prepared && goal.phase === 'active' && goal.activation === 'disarmed'
      && goal.revision === prepared.revision && goal.maxGoalRounds === prepared.limit) {
      this.hold.revision = goal.revision; delete this.hold.extension; this.save();
    }
    if (this.hold && (this.hold.goalId !== goal.id || this.hold.revision !== goal.revision || goal.phase !== 'active')) {
      this.hold = null; this.save();
    }
    const limited = goal.phase === 'blocked' && goal.blockedReason?.code === 'round-limit';
    const held = this.hold && goal.phase === 'active' && goal.activation === 'disarmed';
    if (!held && goal.phase === 'active' && goal.activation === 'disarmed' && recoverDisarmed)
      return recoverDisarmed({ goals, agent, flush, ready });
    if (held && this.now() < this.hold.notBefore) return false;
    if (!limited && !held && !(goal.phase === 'active' && goal.activation === 'armed')) return false;
    if (goal.roundsStarted + 1 >= goal.maxGoalRounds) {
      const limit = goal.roundsStarted + this.policy.roundWindow;
      if (!Number.isSafeInteger(limit)) throw Error('Native goal round counter exhausted');
      // A prepared metadata receipt bridges a crash after the native edit was
      // flushed but before its owned disarmed hold was updated/resumed.
      if (held) { this.hold.extension = { revision: goal.revision + 1, limit }; this.save(); }
      goal = goals.edit(agent, { id: goal.id, revision: goal.revision }, { maxGoalRounds: limit });
      await flush();
      // Re-read after I/O: a user pause or replacement must win.
      const latest = goals.get(agent);
      if (!ready() || !this.owns(latest) || latest?.id !== goal.id || latest.revision !== goal.revision) return false;
      if (held) {
        // Disconnect can clear the owned hold while durability is pending.
        if (!this.hold || this.hold.goalId !== goal.id || this.hold.extension?.revision !== goal.revision) return false;
        this.hold.revision = goal.revision; delete this.hold.extension;
      }
      this.stats.extendedWindows++; this.save();
      goal = latest;
    }
    if (limited || held) {
      if (agent.status !== 'idle' || !(goal.phase === 'blocked' && goal.blockedReason?.code === 'round-limit'
        || held && goal.phase === 'active' && goal.activation === 'disarmed')) return false;
      beforeResume(this.hold?.reason ?? 'round-window');
      goals.resume(agent, { id: goal.id, revision: goal.revision });
      await flush(); this.hold = null; this.turn = null; this.steps = 0;
      this.stats.resumedWindows++; this.save(); return true;
    }
    return false;
  }
  snapshot() { return { mode: this.policy.mode, goalId: this.managedId, totalRoundLimit: this.policy.continuous ? null : undefined,
    roundWindow: this.policy.roundWindow, stepWindow: this.policy.stepWindow,
    waiting: this.hold?.reason ?? null, nextAt: this.hold ? new Date(this.hold.notBefore).toISOString() : null, ...this.stats }; }
}
