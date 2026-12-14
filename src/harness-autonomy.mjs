/** Translate native DSH lifecycle and SDK evidence into the shared core policies.
 * Keep advice for the next context separate from one-use idle cues. */
export class CoreGoalAdvice {
  constructor(core) { this.core = core; }

  // The SDK owns action admission, durable receipts and result lookup.
  // Pause or goal replacement cannot settle an outstanding action in this body run.
  isPendingBody(receipt) {
    return !!this.pendingBody && receipt?.kind === 'task' && (!this.pendingBody.id || this.pendingBody.id === receipt.id)
      && this.pendingBody.requestId === receipt.evidence?.requestId;
  }

  trackBody(execution, receipt, submitted = false) {
    const prior = this.pendingBody;
    if (prior && (prior.run !== execution?.run || prior.generation !== execution?.generation))
      this.pendingBody = undefined;
    if (!execution || receipt?.kind !== 'task') return;
    const { requestId, status } = receipt.evidence ?? {};
    if (!requestId || !receipt.id) return;
    const pending = this.pendingBody;
    if (pending && !this.isPendingBody(receipt)) return;
    if (receipt.terminal && status && status !== 'unknown' && status !== 'accepted') {
      this.pendingBody = undefined;
    } else if ((submitted || pending) && (status === 'unknown' || status === 'accepted')) {
      this.pendingBody = { run: execution.run, generation: execution.generation, id: receipt.id,
        requestId, unknown: status === 'unknown' || !!pending?.unknown };
    }
  }

  scope(goal, execution, ready) {
    this.trackBody(execution);
    const key = ready && goal?.phase === 'active' && goal.activation === 'armed' &&
      execution?.phase === 'started' && JSON.stringify([goal.id, execution.run, execution.generation]);
    if (!key) { this.state = undefined; return; }
    const { ActivityPlanner, AutonomyRecoveryPolicy, IdleReadinessWakePolicy } = this.core;
    if (this.state?.key !== key) this.state = {
      key, turn: 0, planner: ActivityPlanner && new ActivityPlanner(),
      recovery: AutonomyRecoveryPolicy && new AutonomyRecoveryPolicy(),
      idle: IdleReadinessWakePolicy && new IdleReadinessWakePolicy(),
    };
    return this.state;
  }

  observe(frame, name, args, result, read) {
    if (name.endsWith('_body')) {
      this.trackBody(frame.execution, result.execution, args.op === 'act');
      // HarnessBridge can lose the MCP acknowledgement before learning a task id.
      // Keep the original request for reconciliation, never infer success or replay.
      if (!this.pendingBody && frame.execution && ['act', 'stop'].includes(args.op)
        && result.data?.status === 'unknown' && result.data.retryAllowed === false && result.data.requestId)
        this.pendingBody = { run: frame.execution.run, generation: frame.execution.generation,
          requestId: result.data.requestId, unknown: true };
    }
    const state = this.scope(frame.goal, frame.execution, frame.ready);
    if (!state) return;
    state.wake = undefined;
    if (this.core.acceptedIdleWork?.(name, args, result)) {
      state.idle?.reset();
      state.cue = undefined;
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
  }

  busy({ execution, barrier, managedPending }) {
    return !!this.pendingBody || !!barrier || !!managedPending || !execution ||
      [execution.activeCount, execution.detachedCount, execution.pendingCalls, execution.pendingTactics].some(count => count !== 0);
  }

  sample(frame, { endTurn = false, events = [] } = {}) {
    const { goal, execution, ready, facts, nowMs = Date.now() } = frame;
    const state = this.scope(goal, execution, ready);
    for (const event of events) {
      if (event.execution?.terminal && (!event.run || event.run === execution?.run)) this.trackBody(execution, event.execution);
    }
    if (!state) return;
    const busy = this.busy(frame);
    if (busy || events.some(event => this.core.idleTaskEffect?.(event))) {
      state.idle?.reset();
      state.cue = undefined;
      state.correction = undefined;
    }
    const cue = state.idle?.sample({ nowMs, ready, busy });
    state.cue = cue ?? state.cue;
    state.wake = !endTurn && cue ? { cue, revision: goal.revision, execution: execution.revision } : undefined;
    const work = this.core.currentIdleWork?.(facts, nowMs);
    const stage = work?.goal;
    const progress = stage && stage.total > 0 ? { progress: stage.completed, target: stage.total } : {};
    state.activity = state.planner?.plan({
      nowMs, ready, busy, unknownRequestId: this.pendingBody?.unknown ? this.pendingBody.requestId : undefined,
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
    if (!wake) return;
    state.wake = undefined;
    if (!this.busy(frame) && wake.revision === frame.goal.revision && wake.execution === frame.execution.revision)
      return wake.cue;
  }

  snapshot({ goal, execution, ready }) {
    const state = this.scope(goal, execution, ready);
    if (state) return { activity: state.activity, recovery: state.correction ?? undefined,
      originalRequestId: this.pendingBody?.requestId, idleCue: state.cue };
  }
}

/** Host continuation policy. No model loop, game actions or fabricated success. */
export function autonomyPolicy(config = {}) {
  const value = config.autonomy ?? {};
  const mode = value.mode ?? (config.maxGoalCalls !== undefined || config.maxGoalRounds !== undefined ? 'bounded' : 'continuous');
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
    this.stats = { enabled: this.enabled, sent: 0 };
  }
  bind(goal) {
    this.goalId = this.enabled && goal?.objective?.trim() === this.objective ? goal.id : undefined;
  }
  suspend() { this.epoch++; this.goalId = undefined; this.notice = undefined; }
  eligible(frame) {
    const { agent, agents, goal, execution, ready, blocked } = frame;
    if (!this.goalId || !ready || blocked || this.continuation.hold || !this.continuation.owns(goal)
      || goal.id !== this.goalId || goal.objective?.trim() !== this.objective
      || goal.phase !== 'active' || goal.activation !== 'armed' || goal.roundsStarted >= goal.maxGoalRounds
      || !Number.isSafeInteger(goal.revision) || !execution?.run || !Number.isSafeInteger(execution.generation)
      || execution.phase !== 'started' || this.advice.busy(frame)) return false;
    return agent?.id === this.sessionId && agent.session.id === this.sessionId &&
      agents.get(this.sessionId) === agent && agents.roots?.().includes(agent) &&
      !agents.list().some(child => child.status !== 'idle' && agents.isOwnedBy(child.id, agent));
  }
  poll(frame) {
    const cue = this.advice.takeIdleCue(frame);
    const { agent, goal, execution } = frame;
    if (!['initial', 'retry'].includes(cue) || agent?.status !== 'idle'
      || agent.inbox?.nextStep?.length !== 0 || agent.inbox?.nextTurn?.length !== 0 || !this.eligible(frame)) return false;
    const message = this.createMessage({
      source: { kind: 'mc-autonomy', form: 'notice', summary: 'Minecraft idle readiness ' + cue },
      content: [{ type: 'text', text: '宿主空闲提示。仅按已授权的当前目标核对现场、在途任务和原始回执。没有新的玩家指令，未确认的动作不得重发。' }],
    });
    this.notice = { id: message.id, revision: goal.revision, run: execution.run, generation: execution.generation,
      executionRevision: execution.revision };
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
    return !!notice && messages.length === 1 && messages[0].id === notice.id && this.eligible(frame)
      && notice.revision === frame.goal.revision && notice.run === frame.execution.run
      && notice.generation === frame.execution.generation && notice.executionRevision === frame.execution.revision;
  }
}

/** Same goal/session; extend native finite windows, never reset cumulative rounds.
 * Only our own holds and the native round-limit are recoverable here. An owner
 * pause/completion, foreign goal, unknown blocker or error remains authoritative.
 */
export class AutonomousContinuation {
  constructor({ config, read = () => null, write = () => {}, now = Date.now }) {
    this.policy = autonomyPolicy(config); this.write = write; this.now = now;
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
  owns(goal) { return this.policy.continuous && !!goal && goal.id === this.managedId; }
  rest(reason, { goals, agent }, delay) {
    const goal = goals.get(agent);
    if (!this.owns(goal) || goal.phase !== 'active' || goal.activation !== 'armed') return false;
    goals.disarm(agent);
    const notBefore = this.now() + (delay ?? Math.min(this.policy.maxRestMs, this.policy.restMs * 2 ** Math.min(4, this.stats.rests)));
    this.hold = { goalId: goal.id, revision: goal.revision, reason, notBefore };
    this.stats[reason === 'step-window' ? 'yields' : 'rests']++;
    this.save(); return true;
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
  async tick({ goals, agent, flush, ready = () => true, beforeResume = () => {} }) {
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
