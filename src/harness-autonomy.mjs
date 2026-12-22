import { createHash } from 'node:crypto';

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

const activityKey = value => typeof value === 'string' && /^[\w.\-:/#]{1,160}$/.test(value);
const canonicalWork = name => name === 'mymc_do' ? 'mc_do' : name === 'mymc_script' ? 'mc_script' : name;
const activityWorld = facts => JSON.stringify([facts?.world?.key, facts?.performanceActivity?.scopeId,
  facts?.decisionStability?.identity, facts?.decisionStability?.route?.generation]);

// The SDK owns proof renewal. Only present a current board projection from
// this body and the same queue sample. Never forward a raw hold reason.
function goalReview(core, frame, work) {
  const { facts, execution, goal, nowMs = Date.now() } = frame;
  const d = facts?.decisionStability, r = facts?.readiness, world = facts?.world;
  const at = work?.sampledAtMs;
  if (!work || !r || frame.blocked || goal?.activation !== 'armed' || !execution?.run ||
      (facts.run !== undefined && facts.run !== execution.run) ||
      !Number.isSafeInteger(at) || at !== r.at || at !== facts.liveQueue?.observedAt ||
      at !== facts.performanceActivity?.observedAt || !Number.isSafeInteger(d?.sampledAtMs) ||
      Math.abs(at - d.sampledAtMs) > 500 || !world?.key || world.key === '*' ||
      world.source === 'unknown' || !Number.isSafeInteger(world.revision) ||
      d.route?.worldRevision !== world.revision || !d.identity?.[0] || !d.identity[1] ||
      bodyAttention(frame) !== 'idle' || d.route.risks?.length || r.engaging || r.escaping ||
      r.submerged || r.commandBusy || r.windowId != null || r.meal || work.meal ||
      r.collaboration || r.pausedGoalsOnly || r.blockedGoalsOnly || r.inactiveMixGoals ||
      work.parked || work.collaborationWait || work.inactiveMix || work.blockedBuild) return;
  const validSlot = slot => Number.isSafeInteger(slot) && slot > 0 && slot <= 5;
  const rows = work.admissionReview;
  if (rows || r.admissionReview) {
    if (work.goal || !Array.isArray(rows) || !rows.length || rows.length > 5 ||
        !Array.isArray(r.admissionReview) || rows.length !== r.admissionReview.length ||
        !rows.every((v,i) => validSlot(v?.slot) && Number.isSafeInteger(v.revision) && v.revision > 0 &&
          v.slot === r.admissionReview[i]?.slot && v.revision === r.admissionReview[i].revision) ||
        new Set(rows.map(row => row.slot)).size !== rows.length) return;
    const admissionReview = rows.map(({slot,revision}) => ({slot,revision}));
    const reviewNote = core.describeIdleWork?.({sampledAtMs:at, admissionReview})?.[0];
    if (reviewNote) return { admissionReview, reviewNote };
    return;
  }
  const stationaryArrival = r.stationaryArrival;
  if (!validSlot(stationaryArrival) || work.goal?.slot !== stationaryArrival ||
      !Number.isSafeInteger(work.goal.revision) || work.goal.revision < 1) return;
  const reviewNote = core.actionStateText?.({observedAt:at, running:null, hold:null, waiting:[]},
    {at, gates:[], stationaryArrival}, nowMs);
  if (reviewNote) return { stationaryArrival, reviewNote };
}

const walkContext = (owner, facts, revision) => {
  const d=facts.decisionStability;
  return JSON.stringify([activityWorld(facts),owner.stage,owner.localId,d.route.positionEpoch,revision,d.health,d.food]);
};

// A host can attest the current stage, available options and, for an outgoing
// action, its option ID (null opts out). Only SDK terminal events supply outcomes.
function activityView(frame, work, port, action) {
  const { goal, execution, facts, nowMs = Date.now() } = frame;
  let view;
  if (port && facts?.world?.key) {
    try { view = port({ goal, execution, facts, nowMs, action }); }
    catch { view = { goalOptionId: null }; }
  }
  const stage = work?.goal;
  const scoped = activityKey(view?.stageId);
  const progress = scoped ? { progress: view.progress, target: view.target }
    : stage?.total > 0 ? { progress: stage.completed, target: stage.total } : {};
  const options = [{ id: 'goal', kind: 'resume', available: scoped || !work?.admissionReview?.length },
    { id: 'facts', kind: 'inspect', available: !!facts }];
  if ((scoped || view?.supplemental === true) && Array.isArray(view.options)) {
    for (const o of view.options) {
      if (!activityKey(o?.id) || ['goal', 'facts'].includes(o.id) ||
          !['prepare', 'explore', 'cooperate', 'inspect'].includes(o.kind)) continue;
      options.push(o);
    }
  }
  const optionId = view?.goalOptionId === undefined ? 'goal' : view.goalOptionId;
  return { goal: { id: scoped ? view.stageId : goal.id + '/' + (stage?.slot ?? 'host'),
    ...progress, blocked: !!work?.blockedBuild || scoped && view.blocked === true }, options, optionId };
}

// Keep the original task identity. Physical movement alone never advances a
// host goal or an RPG stage. An explicitly bound option may have a local effect.
function activityOutcome(core, receipt, optionId) {
  const steps = receipt.evidence?.steps;
  if (!Array.isArray(steps) || !steps.length || steps.some(step => !step ||
      ['unknown', 'unknown-delivery', 'pending', 'interrupted', 'cancelled'].includes(step.decision?.reason))) return;
  if (receipt.phase === 'blocked' && steps.some(step => step.outcome === 'fail')) return 'blocked';
  if (receipt.phase !== 'completed') return;
  const effect = core.taskEffectProgress?.(steps);
  if (!effect?.measuredSteps || effect.unknownSteps) return;
  const observed = effect.workSteps ? effect.workObservation : effect.observation;
  if (observed === 'unchanged') return 'unchanged';
  if (observed === 'changed' && optionId !== 'goal') return 'advanced';
}

// This describes the reason for a busy sample. It cannot authorize a write.
// The SDK also uses "busy" for injury, nearby threats, motion and screens.
// Describing every one of these as an in-flight task causes endless queue reads.
export function bodyAttention(frame) {
  const { execution: e, facts: f, ready, barrier, managedPending, nowMs = Date.now() } = frame;
  const d = f?.decisionStability, r = d?.route, a = f?.performanceActivity, q = f?.liveQueue;
  const fresh = t => Number.isSafeInteger(t) && t <= nowMs && nowMs - t <= 3500;
  if (!ready || !e || e.phase !== 'started' || !f?.world?.key) return 'unavailable';
  if (barrier || managedPending || d?.guards?.pending || d?.guards?.nativePending ||
      [e.pendingCalls, e.pendingTactics, e.activeCount, e.detachedCount].some(n => n !== 0)) return 'outstanding';
  if (!fresh(d?.sampledAtMs) || !fresh(a?.observedAt) || !fresh(q?.observedAt)) return 'unconfirmed';
  if (q.hold || r?.hold || f.decision?.state?.constraints?.body) return 'hold';
  if (q.running || q.waiting?.length !== 0 || r?.task || r?.waiting?.length) return 'task';
  if (r?.fighting) return 'combat';
  if (r?.environment) return 'environment';
  if (r?.windowOpen || r?.cursorOccupied || a.inventoryRecovery) return 'inventory';
  if (r?.goalOwner || a.mode === 'travel') return 'movement';
  if (a.mode === 'idle') return 'idle';
  if (a.mode === 'busy' && r?.risks?.length) return 'attention';
  return 'unconfirmed';
}

// Both shore sources belong to the SDK's current water tracker. Never infer a bank from chat,
// coordinates in a goal, a prior world or a visual guess. This is a reference
// for the host's current turn, not a permission, path or arrival receipt.
export function observedShore(frame) {
  const f=frame?.facts, w=f?.world?.key, now=frame?.nowMs??Date.now()
  const d=f?.decisionStability, r=d?.route, o=f?.options, c=o?.context, b=c?.confirmedShore
  const seen=Date.parse(c?.sampledAt), a=f?.decision?.state
  const returning=b?.source==='last-confirmed-shore'
  if(!b || !w || w==='*'||frame.injected||!Number.isSafeInteger(now)||
     !['attention','idle'].includes(bodyAttention(frame))||
     o.schema!=='minecraft-options/v1'||c.backend!=='mineflayer'||c.inWater!==true||
     c.headInWater!==false||c.travelling!==false||c.currentVehicle!==null||
     c.bodyTask!==null||c.bodyRestriction!==null||(!returning&&b.source!=='nearby-observed')||
     !Number.isSafeInteger(seen)||seen>now||now-seen>3500||Math.abs(seen-d.sampledAtMs)>500||
     r?.surfaceWater!==true||r.footing?.kind!=='fluid'||r.footing.block!=='water'||r.footing.grounded!==false||
     r.fighting!==false||r.windowOpen!==false||r.cursorOccupied!==false||
     a?.connection?.ready!==true||a.constraints?.grounded!==false||a.constraints?.body!==null||
     a.danger?.water!==false||!Array.isArray(d.identity)||!d.identity[0]||!d.identity[1]||
     !Array.isArray(b.at)||b.at.length!==3||!b.at.every(Number.isSafeInteger)||
     !Number.isFinite(b.distanceBlocks)||b.distanceBlocks<0||b.distanceBlocks>(returning?48:16))return
  if(returning){
    // A historical bank is only a landmark. Check the SDK's block-centre
    // distance against this frame. A new sample is not a new inspection of land.
    const p=d.position
    if(c.waterCrossing!=='long_water'||!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)||
      !Number.isSafeInteger(b.distanceBlocks)||b.distanceBlocks<1||
      Math.abs(b.at[1]-p[1])>4||Math.hypot(...b.at.map((n,i)=>n-p[i]))>48||
      Math.abs(Math.hypot(b.at[0]+0.5-p[0],b.at[2]+0.5-p[2])-b.distanceBlocks)>1||
      !(c.oxygen===null||Number.isFinite(c.oxygen)&&c.oxygen>=15))return
  }
  return {worldKey:w,at:[...b.at],distanceBlocks:b.distanceBlocks,observedAt:seen,
    ...(returning?{source:'last-confirmed-shore'}:{})}
}

// Keep the game result intact. Only a fresh, empty queue snapshot can
// discount its sampling clock when computing the SDK's read revision.
// An original-ID lookup, an active task or a hold must retain all evidence.
export function progressReadResult(value, now = Date.now()) {
  const s = value?.structuredContent, data = s?.data, q = data?.current;
  if (s?.failed || s?.execution || data?.protocol !== 'agent-mc/task-queue-read/v1'
      || data.requestedId !== null || !q || q.running !== null || q.hold !== null
      || !Array.isArray(q.waiting) || q.waiting.length || !Number.isSafeInteger(q.observedAt)
      || q.observedAt > now || now - q.observedAt > 5000) return value;
  const { observedAt, ...current } = q;
  return { ...value, structuredContent: { ...s, data: { ...data, current } } };
}

function observedObjective(view, now) {
  const { id, progress, target, blocked } = view.goal;
  if (!activityKey(id) || id.length > 150) return;
  const measured = Number.isSafeInteger(progress) && Number.isSafeInteger(target) &&
    progress >= 0 && target > 0 && progress <= target;
  return { key: id, instance: id, observedAt: now, phase: blocked ? 'blocked' : 'active',
    ...(measured ? { progress, target } : {}) };
}

// Admission and terminal processing already bind the task to one actual
// world, body run, stage and connection. Do not infer a world key from
// dimension, destination or text. A trip is never a goal completion.
function routeReceipt(receipt, key) {
  const steps = receipt.evidence?.steps;
  if (receipt.phase !== 'completed' || steps?.length !== 1 || !key) return;
  const step = steps[0], o = step?.observedEffect;
  if (step?.skill !== 'goto' || step.outcome !== 'ok' || o?.schema !== 'agent-mc-observed-effect/v1'
      || o.skill !== step.skill || o.status !== 'changed' || o.changed?.position !== true
      || o.dimension !== key || !/^[a-z0-9_.-]+:[a-z0-9_./-]{1,80}$/.test(key)
      || ['unknown','unknown-delivery','pending','cancelled','interrupted'].includes(step.decision?.reason)) return;
  const points = [o.before, o.after];
  if (!points.every(p => (!Object.hasOwn(p ?? {}, 'worldKey') || p.worldKey === key)
      && Array.isArray(p?.position) && p.position.length === 3 &&
      p.position.every(n => Number.isFinite(n) && Math.abs(n) <= 30_000_000))) return;
  return points.map(p => p.position.map(Math.floor));
}

/** Translate native DSH lifecycle and SDK evidence into the shared core policies.
 * Keep advice for the next context separate from one-use idle cues. */
export class CoreGoalAdvice {
  constructor(core, activity, autonomy, companions) {
    this.core = core;
    this.companions = companions;
    this.Session = autonomy?.AutonomySession ?? core.AutonomySession;
    this.Planner = autonomy?.ActivityPlanner ?? core.ActivityPlanner;
    this.Recovery = autonomy?.AutonomyRecoveryPolicy ?? core.AutonomyRecoveryPolicy;
    this.Idle = autonomy?.IdleReadinessWakePolicy ?? core.IdleReadinessWakePolicy;
    this.poll = autonomy?.createTurnPoll?.(data => createHash('sha256').update(data).digest('hex'));
    this.sessionStats = { nativeWaits: 0, nativeControlWaits: 0, nativeControlMs: 0, partyWalkWaits: 0, partyWalkMs: 0, admittedAdvice: 0, inspections: 0, routeReviews: 0, changes: 0, travelChecks: 0, travelFrames: 0, travelFrameWaits: 0, travelTerminalWaits: 0, travelSettleWaits: 0, travelSettleMs: 0, travelStarts: 0, travelTransitions: 0, matchedTrips: 0, travelYields: 0, travelMs: 0, movingRounds: 0, recoveryResumes: 0, noticeResumes: 0 };
    this.activity = activity;
    this.counts = { admitted: 0, terminals: 0, blocked: 0, unchanged: 0, advanced: 0, cues: 0, replans: 0 };
  }

  stats() { return { ...this.counts }; }

  capabilities() {
    return { mode: this.Session ? 'session' : this.Planner ? 'planner' : 'legacy',
      readProgress: !!this.core.ReadProgressBook, blockedFeedback: !!this.core.BlockedWorkFeedback,
      ...this.sessionStats };
  }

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

  scope(goal, execution, ready, ownedHold) {
    // Rebuilding presentation state must never settle an outstanding write.
    const key = ready && goal?.phase === 'active' &&
      execution?.phase === 'started' && JSON.stringify([goal.id, goal.objective, execution.run, execution.generation]);
    // A native task can outlive its host's step window. Preserve only the
    // matching owner's receipts; a hold never grants dispatch or wake rights.
    if (key && goal.activation === 'disarmed' && ownedHold?.goalId === goal.id &&
        ownedHold.revision === goal.revision && ['step-window','noop','no-progress'].includes(ownedHold.reason) &&
        this.state?.key === key) {
      this.resetIdle(this.state);
      this.state.correction = undefined;
      return this.state;
    }
    if (!key || goal.activation !== 'armed') { this.state = undefined; return; }
    const { BlockedWorkFeedback } = this.core;
    if (this.state?.key !== key) this.state = {
      key, turn: 0, heldMs: 0, session: this.Session && new this.Session(),
      planner: !this.Session && this.Planner && new this.Planner(),
      feedback: BlockedWorkFeedback && new BlockedWorkFeedback(), owners: new Map(), outcomes: [],
      recovery: !this.Session && this.Recovery && new this.Recovery(),
      // Keep the SDK clock. One bounded recheck also covers a current proof hold.
      idle: this.Idle && new this.Idle(typeof this.Idle.prototype.noteRefusal === 'function'
        ? { recheckAfterRetryMs: 180_000, maxRechecks: 1 } : undefined), refusals: new Set(),
    };
    return this.state;
  }

  // Capture ownership before awaiting the bridge. A result that straddles a
  // pause, a goal change or an actual world change cannot bind to the new goal.
  capture(frame, name, args) {
    if (frame.goal?.activation !== 'armed' || canonicalWork(name) !== 'mc_do' || !frame.facts?.world?.key || frame.managedPending) return null;
    const state = this.scope(frame.goal, frame.execution, frame.ready, frame.ownedHold);
    if (!state?.session && !state?.planner) return null;
    const now = frame.nowMs ?? Date.now();
    const view = activityView(frame, this.core.currentIdleWork?.(frame.facts, now), this.activity, { name, args });
    if (!view.options.some(o => o.id === view.optionId && o.available === true && o.kind !== 'inspect'
        && (o.kind !== 'cooperate' || o.partnerReady === true))) return null;
    return { state, world: activityWorld(frame.facts), stage: view.goal.id, optionId: view.optionId, revision: frame.goal.revision, at: now };
  }

  resetIdle(state) {
    state.idle?.reset();
    state.heldMs = 0;
    state.cue = undefined;
    state.wake = undefined;
  }

  clearRefusals() {
    const state = this.state;
    state?.idle?.clearRefusals?.();
    if (state?.wake?.cue === 'recheck') this.resetIdle(state);
    if (state?.cue === 'recheck') state.cue = undefined;
  }

  observe(frame, name, args, result, read, owner) {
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
    const state = this.scope(frame.goal, frame.execution, frame.ready, frame.ownedHold);
    if (!state) return checkedPending;
    const accepted = this.core.acceptedIdleWork?.(canonicalWork(name), args, result);
    if (this.busy(frame) || accepted) this.resetIdle(state);
    const delivery = result.meta?.chatDelivery, requestId = result.control?.requestId;
    if (state.idle?.noteRefusal && ['mc_chat','mymc_chat'].includes(name) && result.data?.unsolicitedDraft === true
        && delivery?.protocol === 'agent-mc/chat-delivery/v1' && delivery.status === 'rejected'
        && delivery.dispatchStarted === false && activityKey(requestId) && !state.refusals.has(requestId)
        && frame.goal.activation === 'armed' && !this.idleBlocked(frame)
        && state.activityScope === frame.facts?.performanceActivity?.scopeId && frame.facts?.world?.key) {
      state.refusals.add(requestId);
      if (state.refusals.size > 128) state.refusals.delete(state.refusals.values().next().value);
      state.idle.noteRefusal((frame.nowMs ?? Date.now()) - state.heldMs);
    }
    const receipt = result.execution;
    if (accepted && owner?.state === state && owner.world === activityWorld(frame.facts)
        && receipt?.kind === 'task' && receipt.terminal === false && activityKey(receipt.id) && !state.owners.has(receipt.id)) {
      const { world, stage, optionId, revision, at } = owner;
      state.owners.set(receipt.id, { world, stage, optionId, revision, at,
        localId: receipt.evidence?.localId,
        singleTrip: args.steps?.length === 1 && args.steps[0]?.skill === 'goto' && args.steps[0]?.dryRun !== true });
      if (state.owners.size > 64) state.owners.delete(state.owners.keys().next().value);
      this.counts.admitted++;
      state.session?.admitted(args.steps);
      state.route = state.change = undefined;
    }
    if (state.session && frame.goal.activation === 'armed' && !this.idleBlocked(frame)
        && state.planWorld === activityWorld(frame.facts) && frame.facts?.world?.key
        && read?.knownIdle && read.selectorHash && read.revision && read.requestId) {
      const info = state.session.inspected(read.selectorHash, read.revision, read.requestId, frame.nowMs ?? Date.now());
      if (info) this.sessionStats.inspections++;
    }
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

  /** A running walk is work, even when the core marks swimming as busy.
   * A no-action turn may yield to its *own* native terminal event. This
   * never establishes idleness, movement, completion or a new permission. */
  ownedWalk(frame) {
    if(!frame?.facts?.partyOpportunity)return this.#walkOwner(frame);
  }

  #walkOwner(frame) {
    const {facts:f, execution:e, goal:g, nowMs:now=Date.now()} = frame ?? {};
    const q=f?.liveQueue, r=q?.running, a=f?.performanceActivity, d=f?.decisionStability, t=d?.route;
    const active=e?.active?.[0], w=f?.world?.key;
    const recent=at=>Number.isSafeInteger(at) && now>=at && now-at<=2500;
    if (!frame?.ready || frame.injected || frame.barrier || frame.managedPending || this.pendingBody ||
      !w || w==='*' || g?.activation!=='armed' || g.phase!=='active' ||
      e?.protocol!=='agent-mc-execution-state/v1' || e.scope!=='runtime-receipts' ||
      e.phase!=='started' || e.activeCount!==1 || e.active?.length!==1 || e.pendingCalls!==0 ||
      e.pendingTactics!==0 || e.detachedCount!==0 || active?.kind!=='task' || active.terminal!==false ||
      !['accepted','running'].includes(active.phase) || !recent(q?.observedAt) || q.hold || q.waiting?.length!==0 ||
      !['travel','busy'].includes(a?.mode) || !recent(a.observedAt) || !recent(d?.sampledAtMs) ||
      d.guards?.pending || d.guards?.nativePending || f.socialRequest ||
      !r?.travel || r.skill!=='goto' || r.travel.dimension!==w || r.stepCount!==1 || r.stepIndex!==0 ||
      !Number.isSafeInteger(r.id) || t?.task?.id!==r.id || t.fighting!==false || t.windowOpen!==false ||
      t.cursorOccupied!==false || t.environment!==null || t.hold || !(d.health>=16) || !(d.food>=10) ||
      f.decision?.state?.constraints?.body!==null || f.decision?.state?.connection?.ready!==true) return;
    const owner=this.scope(g,e,frame.ready)?.owners.get(active.id);
    return owner?.singleTrip && owner.revision === g.revision && owner.world===activityWorld(f) && owner.localId===r.id ? active.id : undefined;
  }

  // A brief pre-step yield on the existing DSH turn. The SDK supplies the
  // route key and distance readings. Never sleep through an unknown write,
  // a native task of another controller, a risk or a directed message.
  travelReading(frame, accountingOnly = false, allowStart = false) {
    return this.#walkSample(frame, { accountingOnly, allowStart });
  }

  #walkSample(frame, { accountingOnly, allowStart, pacing, notice }) {
    if (!this.poll || !frame?.ready || frame.injected || frame.barrier || frame.managedPending ||
        frame.goal?.activation !== 'armed' || this.pendingBody) return;
    const { execution: e, facts: f, nowMs = Date.now() } = frame;
    const q = f?.liveQueue, r = q?.running, d = f?.decisionStability, route = d?.route;
    const a = f?.performanceActivity, w = f?.world?.key, current = f?.decision?.state;
    // The first native frame often has the accepted goto and zero velocity.
    // Allow only the original owner's safe, still-starting trip to wait briefly
    // for the SDK's travel mode. A busy frame cannot establish movement.
    // A native admission can reach DSH just before the next queue sample.
    // This snapshot can delay a read, never establish motion or completion.
    const prior = pacing && !r && !route?.task && !route?.goalOwner && !route?.waiting?.length &&
      !a?.inventoryRecovery && a?.mode === 'idle' && d?.health >= 16 && d.food >= 10;
    const starting = allowStart && a?.mode === 'busy' && !!this.#walkOwner(frame);
    const recent = t => Number.isSafeInteger(t) && t <= nowMs && nowMs - t <= 2500;
    if (!w || w === '*' || !route || e?.protocol !== 'agent-mc-execution-state/v1' || e.scope !== 'runtime-receipts' ||
        e.phase !== 'started' || e.activeCount !== 1 || e.active?.length !== 1 || e.pendingCalls !== 0 ||
        e.pendingTactics !== 0 || e.detachedCount !== 0 || !recent(q?.observedAt) ||
        (a?.mode !== 'travel' && !starting && !prior) || !recent(a.observedAt) || !recent(d?.sampledAtMs) ||
        d.guards?.pending || d.guards?.nativePending || !recent(f.decision?.sampledAtMs) ||
        f.socialRequest || (f.partyOpportunity && f.partyOpportunity !== notice) || q.hold || q.waiting?.length !== 0 ||
        route.windowOpen !== false || route.cursorOccupied !== false || route.environment !== null ||
        route.fighting !== false || route.hold || !Array.isArray(route.risks) ||
        (accountingOnly ? route.risks.some(x=>x!=='visible-hostile-species-not-attack-intent')
          : route.risks.length !== 0 || current?.danger?.hostileCount !== 0) ||
        current?.danger?.water !== false ||
        current.constraints?.body !== null || current.connection?.ready !== true ||
        !(d.health > 10) || !(d.food > 6)) return;
    const receipt = e.active[0];
    if (receipt?.kind !== 'task' || receipt.terminal !== false || !['accepted','running'].includes(receipt.phase)) return;
    const state = this.scope(frame.goal, e, frame.ready);
    const owner = state?.owners.get(receipt.id);
    if (!owner?.singleTrip || owner.world !== activityWorld(f) || owner.revision !== frame.goal.revision ||
        !Number.isSafeInteger(owner.localId) || !Number.isSafeInteger(route.positionEpoch)) return;
    const match = { owner, id:receipt.id, scope:state.key, at:q.observedAt,
      context:walkContext(owner,f,frame.goal.revision) };
    if (prior) {
      if (!Number.isSafeInteger(owner.at) || nowMs < owner.at || nowMs - owner.at > 1200) return;
      return { prior:true, ...match };
    }
    if (!r?.travel || r.skill !== 'goto' || r.travel.dimension !== w || r.stepCount !== 1 || r.stepIndex !== 0 ||
        !r.pos || owner.localId !== r.id || route.task?.id !== r.id) return;
    const signals = this.poll.runningTaskPoll({ run: e.run, scope: { scope: state.key, world: w },
      id: receipt.id, stepIndex: r.stepIndex, skill: r.skill, observedAt: q.observedAt, emitsTerminalEvent: true,
      context: match.context,
      travel: { destination: r.travel.destination, position: r.pos } }, nowMs);
    const common = { ...match, starting,
      destination: JSON.stringify(r.travel.destination) };
    if (signals?.backgroundPoll) return { ...signals.backgroundPoll, ...common };
    // Close to the destination the SDK returns a terminal subscription
    // instead of distance buckets. It cannot establish a moving round.
    if (pacing && typeof signals?.pendingEventKey === 'string' && signals.pendingEventKey &&
        Number.isFinite(r.pos.x) && Number.isFinite(r.pos.z) && d.health >= 16 && d.food >= 10)
      return { ...common, terminalKey: signals.pendingEventKey };
  }

  // Compare two authenticated SDK readings within one host turn. This
  // updates the no-action streak only. It never waits through danger, marks
  // a goal complete, admits another command or suspends an urgent decision.
  movingRound(start, frame) {
    if (!start) return false;
    const end=this.travelReading(frame, true);
    if (!end || end.owner!==start.owner || end.key!==start.key ||
        end.at<=start.at || end.at-start.at>8000 || !(end.progress>start.progress)) return false;
    this.sessionStats.movingRounds++;
    return true;
  }

  // A DSH goal can request fresh rounds while the native controller still
  // owns the body. Briefly yield just the new goal-only step. No queued
  // message is consumed, no receipt is created and no goal is disarmed.
  async waitForNativeControl({payload,read,delay,signal,now=Date.now}) {
    const {step,messages}=payload??{}, source=messages?.[0]?.source;
    if(step!==1||messages?.length!==1||messages[0].role!=='user'||source?.kind!=='goal'||
       !source.goalId||!Number.isSafeInteger(source.revision)||!Number.isSafeInteger(source.round)||
       source.round<1||signal?.aborted)return;
    const key=frame=>{
      if(!frame?.ready||frame.injected||frame.blocked||this.busy(frame))return;
      const {facts:f,goal:g,execution:e,nowMs:t=now()}=frame;
      if(g?.id!==source.goalId||g.revision!==source.revision||g.phase!=='active'||
         g.activation!=='armed'||g.roundsStarted!==source.round||!e?.run||
         !Number.isSafeInteger(t)||!Number.isSafeInteger(e.generation)||
         typeof f?.world?.key!=='string'||!f.world.key.trim()||f.world.key==='*'||
         e.protocol!=='agent-mc-execution-state/v1'||e.scope!=='runtime-receipts'||
         f?.socialRequest||f?.partyOpportunity||f?.performanceActivity?.mode!=='busy'||
         !['combat','hold'].includes(bodyAttention({...frame,nowMs:t})))return;
      const d=f.decisionStability,r=d?.route,s=f.decision?.state,q=f.liveQueue;
      if(!Array.isArray(d?.identity)||!d.identity[0]||!d.identity[1]||!Number.isSafeInteger(r?.generation)||
         !Number.isSafeInteger(f.decision?.sampledAtMs)||t<f.decision.sampledAtMs||t-f.decision.sampledAtMs>2500||
         r.fighting!==true||s?.action?.fighting!==true||s.connection?.ready!==true||
         s.action.task!==null||s.action.queued!==0||r.task||r.waiting?.length!==0||
         r.windowOpen||r.cursorOccupied||r.environment||f.performanceActivity.inventoryRecovery||
         q.running||q.waiting?.length!==0||!Number.isFinite(d.food)||
         !Number.isFinite(d.health)||d.health<=0||d.health!==s.health||d.food!==s.food)return;
      return JSON.stringify([activityWorld(f),e.run,e.generation,d.health,d.food]);
    };
    const first=key(read());
    if(!first)return;
    const start=now();
    this.sessionStats.nativeControlWaits++;
    for(let i=0;i<24&&!signal?.aborted&&now()>=start&&now()-start<6000;i++){
      await delay(250,signal);
      if(signal?.aborted||key(read())!==first)break;
    }
    this.sessionStats.nativeControlMs+=Math.max(0,now()-start);
  }

  // A fresh, authenticated gather can coincide with the last packets of
  // a single walk. A model call against that transient busy frame discards
  // the action schema and may use most of the notice lifetime. Wait only in
  // this accepted step. The normal party gates still re-read current facts.
  async waitForPartyWalk({read,delay,signal,noticeAt,now=Date.now}) {
    if (typeof noticeAt!=='function' || signal?.aborted) return;
    const match=frame=>{
      const f=frame?.facts,v=f?.partyOpportunity,g=v?.gather;
      if (!g || frame.blocked || v.phase!=='status' || v.verifyNotice!=='gather' ||
          g.goal!=='arena' || g.confirmed!==false || !g.leaderName) return;
      const t=frame.nowMs??now(), at=noticeAt(v,t), d=f.decisionStability;
      const danger=f.decision?.state?.danger;
      if (!Number.isSafeInteger(at) || at<=0 || t<at || t-at>=60000 ||
          !d?.identity?.[0] || !d.identity[1] || !Number.isSafeInteger(d.route?.generation) ||
          !Array.isArray(d.route.risks) || d.route.risks.length || danger?.hostileCount!==0 ||
          danger.water!==false || !Number.isSafeInteger(f.decision.sampledAtMs) ||
          t<f.decision.sampledAtMs || t-f.decision.sampledAtMs>2500) return;
      if (!frame.ready || !frame.execution || !frame.goal) return;
      const {execution:e,goal:owner}=frame;
      const key=JSON.stringify([e.run,e.generation,activityWorld(f),owner.id,owner.revision,at,g.leaderName]);
      return {key,at,t,notice:v};
    };
    const sample=frame=>{
      const x=match(frame);
      if (!x || !this.#walkOwner(frame)) return;
      const point=this.#walkSample(frame,{allowStart:true,pacing:true,notice:x.notice});
      if (point && !point.prior) return {...x,point};
    };
    const first=sample(read());
    if (!first || this.lastPartyWait===first.key) return;
    this.lastPartyWait=first.key;
    const start=now();
    this.sessionStats.partyWalkWaits++;
    try {
      let previous=first, limit=1500;
      for (let i=0;i<90 && !signal?.aborted;i++) {
        const elapsed=now()-start, left=first.at+60000-previous.t;
        if (elapsed<0 || elapsed>=limit || left<=100) return;
        await delay(Math.min(100,limit-elapsed),signal);
        if (signal?.aborted) return;
        const frame=read(),next=sample(frame),before=previous.point;
        if (!next) {
          await this.#settleWalk(before,frame,{read,delay,signal,now,
            sameNotice:s=>match(s)?.key===first.key && first.at+60000-(s.nowMs??now())>100});
          return;
        }
        const p=next.point;
        if (next.key!==first.key || next.t<previous.t || p.owner!==before.owner || p.context!==before.context ||
            p.destination!==before.destination || p.at<before.at || before.terminalKey && before.terminalKey!==p.terminalKey ||
            p.progress<before.progress) return;
        // Only measured SDK progress can extend the first 1.5 seconds.
        // Keep time for the roster checks and the model. Never renew a notice.
        if (left>15000 && !p.starting && p.at>before.at && p.progress>before.progress)
          limit=Math.min(9000,elapsed+2400);
        previous=next;
      }
    } finally {
      this.sessionStats.partyWalkMs+=Math.max(0,now()-start);
    }
  }

  // The receipt can arrive a few ticks before the next idle snapshot. Only
  // coalesce an otherwise quiet, grounded frame for that completed walk.
  // The next prompt still passes all normal authority and activity checks.
  async #settleWalk(point, frame, {read, delay, signal, now, sameNotice}) {
    const matches = current => {
      if (!current?.ready || current.injected || current.blocked || current.barrier ||
          current.managedPending || this.pendingBody || signal?.aborted) return false;
      const {facts:f, execution:e, goal:g, nowMs:t=now()}=current;
      const a=f?.performanceActivity, q=f?.liveQueue, d=f?.decisionStability, r=d?.route;
      const s=f?.decision?.state, last=e?.latestTerminal;
      const recent=at=>Number.isSafeInteger(at) && at<=t && t-at<=2500;
      return g?.phase==='active' && g.activation==='armed' && g.revision===point.owner.revision &&
        e?.protocol==='agent-mc-execution-state/v1' && e.scope==='runtime-receipts' && e.phase==='started' &&
        point.scope===JSON.stringify([g.id,g.objective,e.run,e.generation]) &&
        last?.kind==='task' && last.id===point.id && last.terminal===true && last.phase==='completed' &&
        e.active?.length===0 && bodyAttention({...current,nowMs:t})==='unconfirmed' &&
        (sameNotice ? sameNotice(current) : !f?.partyOpportunity) && !f?.socialRequest && a?.mode==='busy' && !a.inventoryRecovery &&
        recent(a.observedAt) && recent(q?.observedAt) && q.observedAt>=point.at &&
        recent(d?.sampledAtMs) && recent(f.decision?.sampledAtMs) && r?.waiting?.length===0 &&
        !r.task && !r.hold && !r.goalOwner && r.fighting===false && r.environment===null &&
        r.windowOpen===false && r.cursorOccupied===false && r.risks?.length===0 &&
        s?.danger?.hostileCount===0 && s.danger.water===false && s.constraints?.body===null &&
        s.constraints.grounded===true && s.connection?.ready===true && d.health>=16 && d.food>=10 &&
        point.context===walkContext(point.owner,f,g.revision);
    };
    if (!matches(frame)) return;
    const start=now();
    this.sessionStats.travelSettleWaits++;
    try {
      for(let i=0;i<12 && now()>=start && now()-start<1200;i++) {
        await delay(100,signal);
        if(signal?.aborted || !matches(read())) break;
      }
    } finally {
      this.sessionStats.travelSettleMs+=Math.max(0,now()-start);
    }
  }

  async waitForTravel({ read, delay, signal, now = Date.now }) {
    if (!this.poll || signal?.aborted) return;
    const start = now();
    const observed = read();
    if (observed?.execution?.activeCount === 1) {
      this.sessionStats.travelChecks++;
      if (observed.facts?.performanceActivity?.mode === 'travel') this.sessionStats.travelFrames++;
    }
    let point = this.#walkSample(observed, {allowStart:true,pacing:true});
    if (!point || point.owner.yielded || point.starting &&
        (!Number.isSafeInteger(point.owner.at) || start < point.owner.at || start-point.owner.at > 1500)) return;
    point.owner.yielded = true;
    const nextPoint = async () => {
      const frame=read();
      const next=this.#walkSample(frame,{allowStart:point.prior || point.starting,pacing:true});
      if (!next) await this.#settleWalk(point,frame,{read,delay,signal,now});
      return next;
    };
    if (point.prior) {
      this.sessionStats.travelFrameWaits++;
      for (let i=0; i<12 && point.prior && now()>=start && now()-start<1200; i++) {
        await delay(100, signal);
        if (signal?.aborted) return;
        const next = await nextPoint();
        if (!next || next.owner !== point.owner || next.at < point.at || next.context !== point.context) return;
        point = next;
      }
      if (point.prior) return;
    }
    const motionStart = now();
    if (point.starting) this.sessionStats.travelStarts++;
    else this.sessionStats.matchedTrips++;
    // Bound even a broken wall clock. Deliver the next prompt immediately
    // when progress stalls, the scope changes, or a message needs attention.
    // The SDK samples at ~1 Hz and reports progress in two-block buckets.
    // Once advancing, allow one *fresh* level bucket. A frozen feed, reversal,
    // danger or any change of owner still releases the step immediately.
    let advanced = false;
    for (let i = 0; i < 40 && now() >= start && now() - start < 12000; i++) {
      if (point.terminalKey) {
        this.sessionStats.travelTerminalWaits++;
        // Never make a second subscription, send a poll, or infer arrival.
        const since = now();
        for (let j=0; j<21 && now()>=since && now()-since<2100 && now()-start<12000; j++) {
          await delay(100, signal);
          if (signal?.aborted) return;
          const next = await nextPoint();
          if (!next || next.owner !== point.owner || next.terminalKey !== point.terminalKey || next.at < point.at) break;
          point = next;
        }
        break;
      }
      await delay(300, signal);
      if (signal?.aborted) return;
      const next = await nextPoint();
      if (!next || next.prior || next.owner !== point.owner || next.at < point.at ||
          next.destination !== point.destination || next.context !== point.context) break;
      if (next.terminalKey) { point = next; continue; }
      if (next.key !== point.key || next.progress < point.progress ||
          now() - point.at > (advanced && next.at > point.at ? 2400 : 1500)) break;
      if (point.starting) {
        if (next.starting) {
          if (i >= 3 || now() - motionStart >= 1200) break;
          continue;
        }
        this.sessionStats.travelTransitions++;
        this.sessionStats.matchedTrips++;
        point = next;
        continue;
      }
      if (next.at > point.at && next.progress > point.progress) {
        point = next;
        advanced = true;
      }
    }
    if (advanced) {
      this.sessionStats.travelYields++;
      this.sessionStats.travelMs += Math.max(0, now() - start);
    }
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

  // Resolve the race between an important SDK snapshot and a subsequent
  // no-op rest. This can only shorten the current owner's existing wait,
  // never synthesize an idle turn or authorize any recovery action.
  reviewWindow(frame, noticeAt) {
    const {goal:g,execution:e,facts:f,ownedHold:h,nowMs:now=Date.now()}=frame
    if (!frame.ready || frame.injected || frame.blocked || this.busy(frame) ||
        g?.phase!=='active' || g.activation!=='disarmed' || h?.goalId!==g.id ||
        h.revision!==g.revision || !['noop','no-progress'].includes(h.reason)) return
    const state=this.scope(g,e,true,h),d=f?.decisionStability,s=f?.decision?.state
    const r=d?.route,q=f?.liveQueue,w=f?.world?.key
    if (!state || state.armedWorld!==activityWorld(f) ||
        typeof w!=='string'||!w||w==='*'||!Array.isArray(d?.identity)||!d.identity.length||
        !Number.isSafeInteger(f.decision?.sampledAtMs) || now<f.decision.sampledAtMs || now-f.decision.sampledAtMs>3500 ||
        s?.connection?.ready!==true || s.constraints?.body!==null || !(Number.isFinite(d.health)&&d.health>0) ||
        s.health!==d.health || d.food!==s.food || !Number.isFinite(d.food) ||
        !Array.isArray(r?.risks) || r.fighting!==false ||
        r.environment!==null || r.windowOpen!==false || r.cursorOccupied!==false || r.goalOwner ||
        r.hold!==null || r.task!==null || r.waiting?.length!==0 || q?.running!==null || q.hold!==null ||
        s.action?.task!==null || s.action.queued!==0 || s.action.fighting!==false ||
        ['unknown','pending'].includes(e.latestTerminal?.phase)) return
    const attention=bodyAttention(frame)
    if (attention==='idle' && d.health>=16 && d.food>=10 &&
        !r.risks.includes('low-health') && !this.idleBlocked(frame)) {
      // A social request can shorten our own rest, never create an action.
      // Leave identity, distance, consent and the reply window to the SDK.
      const social=f.socialRequest
      let at, id
      if (social) {
        if (!this.companions || typeof this.core.companionTurn!=='function' ||
            r.risks.length || !social.messageId || social.messageId===state.lastSocialId) return
        const turn=this.core.companionTurn({...this.companions,facts:f,now})
        if (turn?.kind!=='reply' || turn.replyToMessageId!==social.messageId) return
        at=social.observedAt
        id=social.messageId
      } else at=noticeAt?.(f.partyOpportunity,now)
      if (!Number.isSafeInteger(at) || at>now || now-at>=60000 || at<=state.lastNotice ||
          state.lastNoticeReview!==undefined && now-state.lastNoticeReview<45000) return
      if (state.reviewNotice?.at!==at || state.reviewNotice?.id!==id) state.reviewNotice={at,id,commit:()=>{
        state.lastNotice=at
        if (id) {
          state.lastSocialId=id
          this.sessionStats.socialResumes=(this.sessionStats.socialResumes??0)+1
        }
        state.lastNoticeReview=now
        this.sessionStats.noticeResumes++
      }}
      return state.reviewNotice.commit
    }
    if (attention!=='attention' || state.reviewedInjury || !r.risks.includes('low-health')) return
    return state.markRecovery ??= () => {
      state.reviewedInjury=true
      this.sessionStats.recoveryResumes++
    }
  }

  invalidateIdle(frame) {
    const state = this.scope(frame.goal, frame.execution, frame.ready, frame.ownedHold);
    if (state) this.resetIdle(state);
  }

  plan(state, frame, work, events, busy, nowMs) {
    if (!state.session && !state.planner) return;
    const world = activityWorld(frame.facts);
    const view = activityView(frame, work, this.activity);
    const scope = JSON.stringify([world, view.goal.id]);
    if (state.planWorld !== undefined && state.planWorld !== world) {
      for (const [id, owner] of state.owners) if (owner?.world !== world) state.owners.delete(id);
      state.outcomes.length = 0;
      state.blockedWork = state.planScope = state.route = state.change = state.correction = undefined;
      if (state.session) state.session = new this.Session();
    }
    state.planWorld = world;
    // A busy body may temporarily omit its idle goal. Keep its original
    // attribution until the next fresh idle observation in the same world.
    if (!busy && state.planScope !== scope) {
      for (const [id, owner] of state.owners) {
        if (owner && owner.stage !== view.goal.id) state.owners.set(id, null);
      }
      if (state.planner) state.planner = new this.Planner();
      if (state.session && state.planScope !== undefined) state.session = new this.Session();
      state.route = state.change = undefined;
      state.planScope = scope;
      state.blockedWork = undefined;
      state.feedback?.reset();
    }
    for (const event of events) {
      const r = event.execution;
      if (!frame.execution.run || event.run !== frame.execution.run || !['minecraft.task', 'mymc.task'].includes(event.type)
          || event.contextDelivery === 'archive-only' || event.meta?.priorMap || event.meta?.workerOwnedExecution
          || r?.kind !== 'task' || r.terminal !== true) continue;
      const owner = state.owners.get(r.id);
      if (!owner || owner.world !== world) continue;
      const at = Date.parse(event.ts);
      if (!Number.isSafeInteger(at) || at < owner.at || at > nowMs) continue;
      state.owners.set(r.id, null); // suppress duplicate admissions and terminals
      if (nowMs - at > 30_000 || !['blocked','partial','completed'].includes(r.phase)) continue;
      this.counts.terminals++;
      state.outcomes.push({ scope: JSON.stringify([world, owner.stage]), at, receipt: r, optionId: owner.optionId });
      if (state.outcomes.length > 64) state.outcomes.shift();
    }
    const input = { nowMs, ready: frame.ready, busy, goal: view.goal, options: view.options,
      unknownRequestId: this.pendingBody?.unknown && this.pendingBody.run === frame.execution.run
        ? this.pendingBody.requestId : undefined };
    if (!busy) {
      if (state.session) {
        const item = observedObjective(view, nowMs);
        if (item && state.session.observe([item], nowMs, nowMs)) {
          if (state.observed?.instance === item.instance && item.progress > state.observed.progress) {
            state.change = state.route = state.blockedWork = undefined;
          }
          state.observed = item;
        }
      }
      for (const { scope: bound, at, receipt, optionId } of state.outcomes.splice(0)) {
        if (scope !== bound || nowMs - at > 30_000 || nowMs < at) continue;
        const cue = state.feedback?.sample(scope, receipt, at, nowMs);
        if (cue) { state.blockedWork = { at, cue }; this.counts.cues++; }
        else if (this.core.idleTaskEffect?.({ execution: receipt })) state.blockedWork = undefined;
        const outcome = activityOutcome(this.core, receipt, optionId);
        if (state.session) {
          const points = !outcome && optionId === 'goal' && routeReceipt(receipt, frame.facts?.world?.key);
          if (points) {
            const review = state.session.routeReview(receipt.id, frame.facts.world.key, ...points, nowMs);
            this.sessionStats.routeReviews++;
            if (review) state.route = { review, at: nowMs };
          } else if (outcome) {
            this.counts[outcome]++;
            state.session.outcome(receipt.id, optionId, outcome, nowMs);
          }
          continue;
        }
        if (!outcome) continue;
        const evidence = { id: receipt.id, optionId, outcome };
        this.counts[outcome]++;
        const advice = state.planner.plan({ ...input, evidence });
        if (advice.reason === 'refresh_evidence_scope') {
          state.planner = new this.Planner();
          state.planner.plan({ ...input, evidence });
        }
      }
    }
    let next;
    if (!state.session) next = state.planner.plan(input);
    else if (input.unknownRequestId) next = { stage: 'reconcile', reason: 'check_original_receipt', stagnant: 0 };
    else if (!input.ready || busy) next = { stage: 'wait', reason: 'occupied', stagnant: 0 };
    else {
      // Objective timestamps are for SDK freshness, not a change of plan.
      const { stage, reason, optionId, stagnant } = state.session.advise(nowMs, view.options, view.goal.blocked);
      next = { stage, reason, optionId, stagnant };
      const change = state.session.changeNeeded(nowMs);
      if (change) { state.change = { change, at: nowMs }; this.sessionStats.changes++; }
    }
    if (next.stage === 'replan' && state.activity?.stage !== 'replan') this.counts.replans++;
    state.activity = next;
  }

  // The admitted read can finish after the last event poll. Reuse the same
  // planner with its current options before DSH renders the model context.
  // Never call sample() here: an admission is neither an idle tick nor a turn.
  refreshActivity(frame) {
    if (!this.activity || !frame.ready || frame.goal?.phase !== 'active' ||
        frame.goal.activation !== 'armed' || !frame.facts?.world?.key || frame.execution?.phase !== 'started') return;
    const state = this.scope(frame.goal, frame.execution, frame.ready, frame.ownedHold);
    if (!state || (!state.session && !state.planner)) return;
    const nowMs = frame.nowMs ?? Date.now();
    const busy = this.idleBlocked(frame);
    const work = this.core.currentIdleWork?.(frame.facts, nowMs);
    this.plan(state, frame, work, [], busy, nowMs);
    this.sessionStats.admittedAdvice++;
  }

  admissionKey(frame) {
    if (!frame.facts?.idleWork?.admissionReview || this.idleBlocked(frame)) return;
    const work = this.core.currentIdleWork?.(frame.facts, frame.nowMs ?? Date.now());
    const review = goalReview(this.core, frame, work);
    if (!review?.admissionReview) return;
    const {uuid, instanceId, revision} = frame.facts.world;
    return JSON.stringify([activityWorld(frame.facts), uuid, instanceId, revision, review.admissionReview]);
  }

  sample(frame, { endTurn = false, events = [] } = {}) {
    const { goal, execution, ready, facts, nowMs = Date.now() } = frame;
    const state = this.scope(goal, execution, ready, frame.ownedHold);
    for (const event of events) {
      if (event.execution?.terminal && (!event.run || event.run === execution?.run)) this.trackBody(execution, event.execution);
    }
    if (!state) return;
    if (goal.activation==='armed' && ready) state.armedWorld=activityWorld(facts);
    if (state.reviewedInjury && bodyAttention(frame)==='idle' && !this.busy(frame) &&
        Array.isArray(facts.decisionStability?.route?.risks) && !facts.decisionStability.route.risks.includes('low-health') &&
        Number.isFinite(facts.decisionStability.health) && facts.decisionStability.health>0 &&
        facts.decision?.state?.health===facts.decisionStability.health) state.reviewedInjury=false;
    if (goal.activation !== 'armed') {
      this.plan(state, frame, undefined, events, true, nowMs);
      return;
    }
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
    const admission = !state.wake && !busy && this.admissionKey(frame);
    const cue = !state.wake && state.idle?.sample({ nowMs: nowMs - state.heldMs, ready, busy,
      ...(admission ? {recheck:true} : {}) });
    if (cue) {
      const review = cue === 'recheck' && admission || undefined;
      state.cue = review ? 'admission' : cue;
      state.wake = { cue:state.cue, review, atMs: nowMs, revision: goal.revision, execution: execution.revision };
    }
    state.atBoundary = endTurn;
    const work = this.core.currentIdleWork?.(facts, nowMs);
    const stage = work?.goal;
    this.plan(state, frame, work, events, busy, nowMs);
    if (endTurn) {
      const advanced = stage && state.lastStage?.slot === stage.slot && stage.completed > state.lastStage.completed;
      const signal = busy ? { kind: 'busy' } : advanced
        ? { kind: 'progress', evidenceId: [stage.slot, stage.revision, stage.completed].join(':') }
        : state.signal ?? { kind: 'idle', fingerprint: 'no_call' };
      state.correction = state.session ? state.session.sample(signal) : state.recovery?.sample({ turn: ++state.turn, signal });
      state.lastStage = stage && { slot: stage.slot, completed: stage.completed };
      state.signal = undefined;
    }
  }

  takeIdleCue(frame) {
    const state = this.scope(frame.goal, frame.execution, frame.ready, frame.ownedHold);
    const wake = state?.wake;
    if (!wake || state.atBoundary) return;
    if (this.idleBlocked(frame) || state.activityScope !== frame.facts?.performanceActivity?.scopeId ||
        (wake.cue === 'recheck' || wake.review) && (frame.nowMs ?? Date.now()) - wake.atMs >= 90_000 ||
        wake.review && wake.review !== this.admissionKey(frame) ||
        wake.revision !== frame.goal.revision || wake.execution !== frame.execution.revision)
      return this.resetIdle(state);
    state.wake = undefined;
    // The SDK owns retry timing. Exclude time that a cue spent waiting for
    // the host, so a long turn cannot cause two notices on consecutive polls.
    state.heldMs += Math.max(0, (frame.nowMs ?? Date.now()) - wake.atMs);
    return wake.cue;
  }

  snapshot(frame) {
    const { goal, execution, ready, nowMs = Date.now() } = frame;
    const state = this.scope(goal, execution, ready, frame.ownedHold);
    const pending = this.pendingBody?.run === execution?.run ? this.pendingBody : undefined;
    const current = state && state.planWorld === activityWorld(frame.facts);
    const hint = value => current && value && nowMs >= value.at && nowMs - value.at <= 30_000 && !this.idleBlocked(frame);
    const bank = !pending && observedShore(frame);
    const work = current && !pending && !this.idleBlocked(frame) && this.core.currentIdleWork?.(frame.facts, nowMs);
    if (state && goal.activation === 'armed') return { activity: current ? state.activity : undefined,
      ...goalReview(this.core, frame, work),
      ...(bank ? { confirmedShore: { ...bank, guidance: bank.source==='last-confirmed-shore' ? '仍在长水域。核心保留了本次连接上次站稳的岸点，未证明现在仍然安全。若本人决定返回，先核对路线与身体限制，移动后按原回执核实离水和站稳。' : '核心已观察到附近干岸。它是候选落脚点。只在当前工具与安全条件允许时考虑短段移动，站稳且离水后再确认上岸。' } } : {}),
      ...(this.idleBlocked(frame) && frame.facts?.performanceActivity ? {
        bodyAttention: pending ? 'outstanding' : bodyAttention(frame) } : {}),
      ...(hint(state.change) ? { changeNeeded: state.change.change } : {}),
      ...(hint(state.route) ? { arrival: state.route.review } : {}),
      recovery: state.correction ?? undefined,
      ...(state.blockedWork && nowMs - state.blockedWork.at <= 30_000 && !this.idleBlocked(frame)
        && state.planWorld === activityWorld(frame.facts) ? { blockedWork: state.blockedWork.cue } : {}),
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
  constructor({ config, sessionId, continuation, advice, createMessage, lookupTask }) {
    this.objective = config.goal?.trim();
    this.enabled = config.autonomousWake === true && continuation.policy.continuous && !!this.objective;
    Object.assign(this, { sessionId, continuation, advice, createMessage, lookupTask });
    this.maxTokens = new MaxTokenRecovery(this, config.recoverMaxTokens === true && this.enabled,
      config.recoverModelTransport === true);
    this.stats = { enabled: this.enabled, sent: 0, maxTokens: this.maxTokens.stats };
  }
  bind(goal) {
    this.goalId = this.enabled && goal?.objective?.trim() === this.objective ? goal.id : undefined;
  }
  suspend() { this.epoch++; this.goalId = undefined; this.notice = undefined; this.maxTokens.cancel(); }
  eligible(frame, activation = 'armed') {
    return this.ownsFrame(frame, activation) && !this.advice.busy(frame);
  }
  ownsFrame(frame, activation) {
    const { agent, agents, goal, execution, ready, blocked } = frame;
    if (!this.goalId || !ready || blocked || this.continuation.hold || !this.continuation.owns(goal)
      || goal.id !== this.goalId || goal.objective?.trim() !== this.objective
      || goal.phase !== 'active' || goal.activation !== activation || goal.roundsStarted >= goal.maxGoalRounds
      || !Number.isSafeInteger(goal.revision) || !execution?.run || !Number.isSafeInteger(execution.generation)
      || execution.phase !== 'started') return false;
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
    if (!['initial', 'retry', 'recheck', 'admission'].includes(cue)) return false;
    const review = cue === 'admission' ? this.advice.admissionKey(frame) : undefined;
    if (cue === 'admission' && !review) return false;
    const message = this.createMessage({
      source: { kind: 'mc-autonomy', form: 'notice', summary: 'Minecraft idle readiness ' + cue },
      content: [{ type: 'text', text: cue === 'admission'
        ? '原目标的前提仍待复核。保留原槽，按最新事实核对，不重领或结案。没有新增授权。'
        : cue === 'recheck'
        ? '公共发言草稿被重复拒绝，未发出。不要重发。核对当前目标与现场，选择其他可行行动。'
        : '宿主空闲提示。仅按已授权的当前目标核对现场、在途任务和原始回执。没有新的玩家指令，未确认的动作不得重发。' }],
    });
    this.notice = { id: message.id, review, revision: goal.revision, run: execution.run, generation: execution.generation,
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
      && (!notice.review || notice.review === this.advice.admissionKey(frame))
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

/** Bounded native resume for live max-tokens turns. No persisted disarm, clock
 * alone or historical lastTurn grants this permission. The native driver disarms
 * during the committed turn/end notification, which may reach us in either order.
 * Only acknowledged read-only SDK steps and proven pre-dispatch local denials
 * may carry recovery eligibility across steps; consecutive truncations exhaust
 * the episode budget until sustained healthy turns complete. */
const READ_ONLY_MEMORY_ACTIONS = new Set(['help', 'search', 'get']);
const MAX_TOKENS_RECOVERY_HINT = '上轮输出达到上限。避免重复循环，保留未完成的目标。核对最近回执与同伴的新请求，已有结论不重复查，选择能验证进展的一小步。未知动作只按原 ID 核实。';
const TRANSPORT_RECOVERY_HINT = '上轮模型连接中断，延续原目标与已确认的结果。先看当前现场与仍有效的同伴请求，不重发先前动作。';
function recoveryReason(p, reason) {
  if (reason?.kind === 'max-tokens' && !p.transport && !p.walkId) return 'max-tokens';
  if (reason?.kind === 'error' && reason.error?.code === 'TRANSPORT' && p.transport) return 'transport';
}
function isReadOnlyMemoryResult(spec, rawArgs, outcome) {
  if (!spec?.name || !['mymc_memory', 'mc_memory'].includes(spec.name)) return false;
  if (typeof rawArgs !== 'string') return false;
  let parsed;
  try { parsed = JSON.parse(rawArgs); } catch { return false; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const action = parsed.action === undefined ? 'help' : parsed.action;
  if (typeof action !== 'string' || !READ_ONLY_MEMORY_ACTIONS.has(action)) return false;
  const gameMemory = outcome?.meta?.gameMemory;
  return outcome?.protocol === 'agent-mc/v1' && outcome.failed === false && !outcome.execution &&
    !outcome.endsTurn && !!gameMemory && typeof gameMemory === 'object' && !Array.isArray(gameMemory) &&
    !outcome.data?.outcomeUnknown && !outcome.data?.partialReply &&
    ![outcome.data?.status, outcome.data?.phase].some(v => ['unknown', 'pending', 'accepted', 'running'].includes(v));
}

class MaxTokenRecovery {
  constructor(wake, enabled, transportEnabled) {
    this.wake = wake;
    this.transportEnabled = enabled && transportEnabled;
    this.preExec = new WeakMap();
    this.baseCooldownMs = 30_000;
    this.healthyCooldownMs = 10 * 60_000;
    this.healthyTurnsRequired = 3;
    this.resetWindowMs = 60 * 60_000;
    this.maxResumesPerWindow = 3;
    this.recentResumes = [];
    this.healthyTurnsSinceResume = 0;
    this.lastResumeAt = undefined;
    this.lastRecoveredTurn = undefined;
    this.recoveryNotice = undefined;
    this.stats = { enabled, attempts: 0, state: enabled ? 'idle' : 'disabled' };
  }
  recoveryHint(goal) {
    const notice = this.recoveryNotice;
    if (!notice || !goal || notice.goalId !== goal.id) return undefined;
    return notice.text;
  }
  cancel(state = 'cancelled') {
    if (this.proof?.due) this.stats.state = state;
    this.proof = undefined;
    if (state !== 'resuming') this.recoveryNotice = undefined;
    delete this.stats.nextAt;
  }
  // DSH emits agent/error after the failed attempt but before committing
  // turn/end. It is not by itself authority to retry or to disarm the proof.
  agentError({ agent, turn, step, error }) {
    const p = this.proof;
    if (p?.transport && !p.due && !p.errorSeen && p.agent === agent &&
        p.session === agent.session && p.turn === turn && p.step === step &&
        !p.signal?.aborted && error?.failure?.code === 'TRANSPORT') {
      p.errorSeen = true;
      return;
    }
    this.cancel();
  }
  notePreExecute(exec) {
    if (!this.proof || !exec || typeof exec !== 'object') return;
    this.preExec.set(exec, { stage: 'pending' });
  }
  notePreExecuteDecision(exec, decision) {
    const entry = exec && typeof exec === 'object' ? this.preExec.get(exec) : undefined;
    if (!entry || entry.stage !== 'pending') return;
    entry.stage = decision?.kind === 'allow' ? 'allowed'
      : decision?.kind === 'deny' ? 'denied' : 'other';
  }
  noteDispatched(exec) {
    if (exec && typeof exec === 'object') this.preExec.delete(exec);
  }
  // An SDK read or proven pre-dispatch local denial can extend only a live,
  // owner-directed goal turn. The assistant proposal, DSH call, host/SDK proof
  // and committed DSH result must all agree. Never infer read or non-dispatch
  // authority from a tool name, error prose or model-generated text.
  event(session, { type, data, seq }) {
    const p = this.proof;
    if (!p) return;
    if (session !== p.session || ['turn/start', 'goal/change', 'request/error'].includes(type)) return this.cancel();
    if (type === 'user/message' && !(p.messageId && data.id === p.messageId && p.step === 1) &&
        !['runtime-context', 'compact-checkpoint'].includes(data.source?.kind)) return this.cancel();
    // DSH commits failed provider attempts separately. Never interpret a
    // partial stream, arbitrary error prose or prior-session record as a grant.
    if (type === 'assistant/attempt') {
      const part = data.stream?.[0];
      if (!this.transportEnabled || p.transport || p.due || p.pending || p.finished || p.output ||
          data.turn !== p.turn || data.step !== p.step || !Array.isArray(data.stream) ||
          data.stream.length !== 1 || part?.type !== 'chunk' || part.chunk?.type !== 'finish' ||
          part.chunk.reason?.kind !== 'error' || part.chunk.reason.failure?.code !== 'TRANSPORT') return this.cancel();
      p.transport = true;
      p.attemptSeq = seq;
      return;
    }
    if (!['assistant/message', 'tool/call', 'tool/result'].includes(type)) return;
    if (p.transport || p.walkId) return this.cancel();
    if (p.due || data.turn !== p.turn || data.step !== p.step || p.finished) return this.cancel();
    if (type === 'assistant/message') {
      p.output = true;
      const blocks = data.message?.content;
      if (!Array.isArray(blocks) || p.pending) return this.cancel();
      const calls = blocks.filter(b => b?.type === 'tool-call');
      if (!calls.length) return;
      const [call] = calls;
      if (!p.round || calls.length !== 1 || typeof call.id !== 'string' || !call.id ||
          typeof call.name !== 'string' || !call.name || p.seen.has(call.id)) return this.cancel();
      p.pending = { id: call.id, name: call.name, args: call.arguments };
      return;
    }
    const call = p.pending;
    if (!call) return this.cancel();
    if (type === 'tool/call') {
      if (call.started || data.callId !== call.id || data.name !== call.name ||
          typeof data.arguments !== 'string' || data.arguments !== call.args) return this.cancel();
      call.started = true;
      return;
    }
    if (!call.verified || data.message?.toolCallId !== call.id ||
        data.message.isError !== (call.denied === true)) return this.cancel();
    p.seen.add(call.id);
    if (call.denied === true) p.denied.add(call.id);
    p.finished = true;
    p.pending = undefined;
  }
  sameReadScope(p, frame) {
    return activityWorld(frame.facts) === p.world && frame.facts?.world?.revision === p.worldRevision &&
      frame.goal?.roundsStarted === p.round && !this.wake.advice.idleBlocked(frame);
  }
  sameReadOwner(p, frame) {
    const { execution, goal, agent } = frame;
    return !p.signal?.aborted && p.agent === agent && p.session === agent.session &&
      !agent.inbox?.nextStep?.length && !agent.inbox?.nextTurn?.length &&
      this.wake.eligible(frame) && this.sameReadScope(p, frame) &&
      goal.id === p.id && goal.revision === p.revision &&
      execution.protocol === 'agent-mc-execution-state/v1' && execution.scope === 'runtime-receipts' &&
      execution.run === p.run && execution.generation === p.generation && execution.revision === p.executionRevision;
  }
  read(exec, spec, outcome, evidence, readFrame) {
    const p = this.proof;
    if (!p) return;
    const call = p.pending, control = outcome?.control;
    const sdkRead = evidence?.kind === 'readOnly' && evidence.knownIdle === true &&
      evidence.run === p.run && evidence.requestId === p.run + ':' + call?.id &&
      control?.requestId === evidence.requestId;
    const memoryRead = !evidence && isReadOnlyMemoryResult(spec, call?.args, outcome) &&
      control?.requestId === p.run + ':' + call?.id;
    if (!call?.started || call.verified || exec.agent !== p.agent || exec.signal?.aborted ||
        exec.callId !== call.id || spec.name !== call.name || (!sdkRead && !memoryRead) ||
        outcome?.protocol !== 'agent-mc/v1' || outcome.failed !== false || outcome.execution ||
        outcome.endsTurn || outcome.data?.outcomeUnknown || outcome.data?.partialReply ||
        [outcome.data?.status, outcome.data?.phase].some(v => ['unknown','pending','accepted','running'].includes(v)) ||
        control?.turnId !== p.session.id + ':' + p.turn ||
        control.barrierAfter !== false || control.endTurnRequested !== false || control.turnEnded !== false ||
        !this.sameReadOwner(p, readFrame(p.turn))) return this.cancel();
    call.verified = true;
    // The SDK owns comparison of the entire response, selector and scene.
    // Finish a stale chain via DSH's ordinary boundary, never dispatch a task.
    if (sdkRead && p.step > 1 && evidence.repetitive === true && evidence.newInformation === false) {
      this.stats.readYields = (this.stats.readYields ?? 0) + 1;
      exec.concludeTurn();
    }
  }
  denied(exec, result, readFrame) {
    const entry = exec && typeof exec === 'object' ? this.preExec.get(exec) : undefined;
    if (exec && typeof exec === 'object') this.preExec.delete(exec);
    const p = this.proof;
    if (!p || !entry) return;
    const call = p.pending;
    if (!call?.started || call.verified || exec.agent !== p.agent || exec.signal?.aborted ||
        exec.callId !== call.id || exec.name !== call.name ||
        !['allowed', 'denied'].includes(entry.stage) ||
        result?.isError !== true || result.value !== undefined || result.structuredContent !== undefined ||
        typeof result.error?.message !== 'string' || !result.error.message.length ||
        ['ABORTED', 'CANCELLED', 'TIMEOUT', 'EABORT'].includes(result.error?.info?.code) ||
        !this.sameReadOwner(p, readFrame(p.turn))) return this.cancel();
    call.verified = true;
    call.denied = true;
  }
  enter({ agent, turn, step, messages, signal }, readFrame) {
    const p = this.proof;
    if (p && step > 1) {
      if (p.due || !p.finished || p.step + 1 !== step || p.turn !== turn || p.agent !== agent ||
          !signal || p.signal !== signal || messages?.length !== 0 ||
          !this.sameReadOwner(p, readFrame(turn))) return this.cancel();
      p.step = step;
      p.finished = false;
      p.output = false;
      return;
    }
    this.cancel();
    if (!this.stats.enabled || this.stats.attempts || step !== 1 || signal?.aborted || messages?.length !== 1) return;
    const frame = readFrame(), { goal, execution } = frame, [message] = messages;
    if (agent !== frame.agent || !this.wake.ownsFrame(frame, 'armed') ||
      execution.protocol !== 'agent-mc-execution-state/v1' || execution.scope !== 'runtime-receipts' || !execution.revision) return;
    const source = message.source;
    if (!(source?.kind === 'goal' && source.goalId === goal.id && source.revision === goal.revision
      && source.round === goal.roundsStarted + 1 || source?.kind === 'mc-autonomy' && message.id === this.wake.notice?.id)) return;
    // A prior turn can still own one accepted walk. Remember only its ID.
    // Busy work still vetoes wakes and resumes. No model output is eligible
    // on this path, including reads or a truncated response.
    let walkId;
    if (this.wake.advice.busy(frame)) {
      if (!this.transportEnabled || source.kind !== 'goal' || frame.facts?.decisionStability?.route?.risks?.length) return;
      walkId = this.wake.advice.ownedWalk(frame);
      if (!walkId) return;
    }
    this.proof = { agent, session: agent.session, turn, signal, id: goal.id, revision: goal.revision, walkId,
      messageId: message.id, step, seen: new Set(), denied: new Set(),
      round: source.kind === 'goal' ? source.round : undefined,
      world: activityWorld(frame.facts), worldRevision: frame.facts?.world?.revision,
      run: execution.run, generation: execution.generation, executionRevision: execution.revision };
  }
  activation(goal) {
    const p = this.proof;
    if (!p) return;
    const last = p.session.eventAt?.(p.session.seq - 1);
    if (goal?.activation !== 'disarmed' || goal.id !== p.id || goal.revision !== p.revision ||
        last?.data?.turn !== p.turn || p.earlyDisarm !== undefined) return this.cancel();
    // The native round driver can disarm synchronously on agent/error, before
    // the loop appends turn/end in finally. Hold this edge for just that event.
    if (p.transport && Number.isSafeInteger(p.attemptSeq) && last.type === 'step/end' &&
        last.seq === p.attemptSeq + 1 && last.data.step === p.step) {
      p.earlyDisarm = last.seq;
      return;
    }
    if (last.type !== 'turn/end' || !recoveryReason(p, last.data.reason)) return this.cancel();
    p.disarmSeq = last.seq;
  }
  ended(session, event, now = this.wake.continuation.now()) {
    const p = this.proof;
    const reason = event.data.reason?.kind;
    const cause = p && recoveryReason(p, event.data.reason);
    if (p?.earlyDisarm !== undefined) {
      if (cause !== 'transport' || !p.errorSeen || event.seq !== p.earlyDisarm + 1) {
        this.cancel('ineligible');
        return false;
      }
      p.disarmSeq = event.seq;
    }
    if (reason !== 'max-tokens' && !cause) {
      this.cancel();
      if (this.stats.enabled && this.stats.attempts && this.lastResumeAt !== undefined &&
          ['resumed', 'exhausted'].includes(this.stats.state) &&
          ['completed', 'stop', 'concluded'].includes(reason) &&
          event.data.turn !== this.lastRecoveredTurn && now >= this.lastResumeAt) {
        this.healthyTurnsSinceResume++;
        const recent = this.recentResumes.filter(t => now >= t && now - t < this.resetWindowMs);
        if (this.healthyTurnsSinceResume >= this.healthyTurnsRequired &&
            now - this.lastResumeAt >= this.healthyCooldownMs &&
            recent.length < this.maxResumesPerWindow) {
          this.recentResumes = recent;
          this.stats.attempts = 0;
          this.stats.state = 'idle';
          this.healthyTurnsSinceResume = 0;
        }
      }
      return false;
    }
    if (!this.stats.enabled) return false;
    if (!cause || !p || p.session !== session || p.turn !== event.data.turn || p.signal?.aborted || p.due || this.stats.attempts ||
        p.pending || p.finished || p.seen.size !== p.step - 1) {
      this.cancel();
      this.stats.state = this.stats.attempts ? 'exhausted' : 'ineligible';
      return false;
    }
    const recent = this.recentResumes.filter(t => now >= t && now - t < this.resetWindowMs);
    this.recentResumes = recent;
    if (recent.length >= this.maxResumesPerWindow) {
      this.cancel();
      this.stats.state = 'exhausted';
      return false;
    }
    const cooldownMs = this.baseCooldownMs * 2 ** Math.min(2, recent.length);
    p.endSeq = event.seq;
    p.due = now + cooldownMs;
    Object.assign(this.stats, {
      state: 'cooldown', turn: p.turn, reason: cause,
      confirmedReads: p.seen.size - p.denied.size,
      confirmedDenials: p.denied.size,
      nextAt: new Date(p.due).toISOString(),
    });
    return true;
  }
  async resume({ goals, agent, flush, ready }, readFrame) {
    const p = this.proof;
    if (!p?.due || this.stats.attempts) return false;
    const receiptMatches = ({execution:e, facts:f, nowMs = Date.now()}) => {
      if (!p.walkId) return e.revision === p.executionRevision;
      const d = f?.decisionStability, r = d?.route, state = f?.decision?.state;
      // Out-of-turn voice status may replace the last observation. Consult
      // only this runtime's existing receipt by the previously owned ID.
      // A different task, partial result or pending write is still a veto.
      let v = e.latestTerminal;
      if (v?.kind === 'observation' && v.terminal === true && v.phase === 'completed') {
        try { v = this.wake.lookupTask?.(p.walkId); } catch { return false; }
      }
      if (!p.transport || e.protocol !== 'agent-mc-execution-state/v1' || e.scope !== 'runtime-receipts' ||
          !e.revision || e.revision === p.executionRevision || v?.kind !== 'task' || v.id !== p.walkId ||
          v.terminal !== true || v.phase !== 'completed' || e.active?.length || e.detached?.length ||
          !Number.isSafeInteger(d?.sampledAtMs) || nowMs < d.sampledAtMs || nowMs - d.sampledAtMs > 2500 ||
          !Number.isSafeInteger(f.liveQueue?.observedAt) || f.liveQueue.observedAt !== f.performanceActivity?.observedAt ||
          Math.abs(f.liveQueue.observedAt - d.sampledAtMs) > 500 ||
          state?.connection?.ready !== true || state.constraints?.body !== null || f.partyOpportunity || f.socialRequest ||
          state.constraints.grounded !== true || state.action?.task !== null || state.action.queued !== 0 ||
          state.action.fighting !== false ||
          r?.task || r?.fighting !== false || r.windowOpen !== false || r.cursorOccupied !== false ||
          r.environment || r.hold || r.risks?.length !== 0 || !(d.health >= 16 && d.food >= 10)) return false;
      // Status samples may arrive during the cooldown. Freeze the exact
      // execution snapshot once checkpointing starts, and recheck after I/O.
      if (p.terminalRevision !== undefined) return p.terminalRevision === e.revision;
      p.candidateRevision = e.revision;
      return true;
    };
    const valid = () => {
      const frame = readFrame(), { goal, execution } = frame;
      return this.proof === p && ready() && !p.signal?.aborted && agent === p.agent && agent === frame.agent &&
        agent.session === p.session && Number.isSafeInteger(p.endSeq) && p.disarmSeq === p.endSeq &&
        p.session.seq === p.endSeq + 1 && agent.status === 'idle' && agent.inbox?.nextTurn?.length === 0 &&
        agent.inbox?.nextStep?.length === 0 && this.wake.eligible(frame, 'disarmed') &&
        (!p.transport || (p.round && frame.facts?.world?.key && frame.facts.world.key !== '*')) &&
        (!(p.seen.size || p.transport) || this.sameReadScope(p, frame)) &&
        !['unknown', 'pending', 'accepted', 'running'].includes(execution.latestTerminal?.phase) &&
        goal.id === p.id && goal.revision === p.revision && execution.run === p.run &&
        execution.generation === p.generation && receiptMatches(frame) &&
        this.wake.continuation.now() <= p.due + 30_000;
    };
    if (!valid()) { this.cancel('ineligible'); return false; }
    if (this.wake.continuation.now() < p.due) return false;
    if (p.walkId) p.terminalRevision = p.candidateRevision;
    // Spend before I/O. A failed checkpoint cannot schedule another attempt.
    this.stats.attempts++;
    try {
      await flush();
      if (!valid()) { this.cancel(); return false; }
      const resumedAt = this.wake.continuation.now();
      this.cancel('resuming');
      goals.resume(agent, { id: p.id, revision: p.revision });
      await flush();
      this.lastResumeAt = resumedAt;
      this.lastRecoveredTurn = p.turn;
      this.healthyTurnsSinceResume = 0;
      this.recoveryNotice = { goalId: p.id, text: p.transport ? TRANSPORT_RECOVERY_HINT : MAX_TOKENS_RECOVERY_HINT };
      this.recentResumes = [...this.recentResumes.filter(t => resumedAt >= t && resumedAt - t < this.resetWindowMs), resumedAt];
      this.stats.totalResumes = (this.stats.totalResumes ?? 0) + 1;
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

/** DSH's goal-round driver can return an uncommitted runtime snapshot to
 * next-step when an owned rest disarms a round that was already starting.
 * Let the driver claim that one projection with its next round. Never remove
 * queued input or grant a fresh goal, idle wake or max-token retry here. */
export function restoredMinecraftSnapshot(message) {
  const { source, content } = message ?? {};
  const sections = source?.sections;
  return message?.role === 'user' && typeof message.id === 'string' && !!message.id &&
    source?.kind === 'runtime-context' && source.form === 'snapshot' &&
    Array.isArray(sections) && sections.some(s => s?.name === 'minecraft:autonomy') &&
    sections.every(s => typeof s?.name === 'string' && s.name.startsWith('minecraft:')) &&
    Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' &&
    typeof content[0].text === 'string';
}
function restoredRestInput({ agent, goal, ownedHold: hold }) {
  if (!hold || hold.goalId !== goal.id || goal.phase !== 'active' || goal.activation !== 'disarmed' ||
    !['noop','no-progress','step-window'].includes(hold.reason) ||
    !(hold.revision === goal.revision ||
      hold.extension?.revision === goal.revision && hold.extension.limit === goal.maxGoalRounds)) return false;
  const pending = agent.inbox?.nextStep;
  return pending?.length === 1 && restoredMinecraftSnapshot(pending[0]);
}

/** A claimed notice or a safe step boundary checks the running owner. */
function executionGate({ sessionId, read, advice, eventWake }, runningOwner) {
  let first;
  return () => {
    if (eventWake) return false;
    const frame = read(), { agent, agents, execution, goal, ready, blocked } = frame;
    if (!ready || blocked || !goal || !agent || agent.id !== sessionId || agent.session?.id !== sessionId
      || (runningOwner ? agent !== runningOwner || agent.status !== 'running' : agent.status !== 'idle')
      || agents.get(sessionId) !== agent || !agents.roots?.().includes(agent)
      || agent.inbox?.nextTurn?.length !== 0
      || (agent.inbox?.nextStep?.length !== 0 && (runningOwner || !restoredRestInput(frame)))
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
  let owner, count = 0, notOffered = 0;
  const current = () => {
    const key = scope();
    if (key !== owner) { owner = key; count = 0; notOffered = 0; }
    return key;
  };
  ctx.on('tools/pre-execute', (exec, next) => {
    if (exec.agent?.id === sessionId && tools.has(exec.name)) {
      const key = current();
      if (key) {
        pending.set(exec, key);
        // The native session folds reused request headers. The model can
        // remember a tool from earlier turns even though this step omitted it.
        // Reopening a capability during inference cannot validate that call.
        const session=exec.agent.session;
        if (session?.id===sessionId && typeof session.requestHeader==='function') {
          const header=session.requestHeader();
          if (header && (!Array.isArray(header.tools) || !header.tools.some(t=>t?.name===exec.name))) {
            notOffered++;
            return Promise.resolve({kind:'deny',info:{code:'MC_TOOL_NOT_OFFERED'},
              reason:'本步工具列表中没有 '+exec.name+'，未交给游戏执行。不要根据历史调用猜测可用工具。按最新列表选择可行操作，身体仍忙且无新需求时结束本轮，等状态变化。'});
          }
        }
      }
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
        ...(notOffered ? { unofferedProposalsInScope: notOffered } : {}),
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
  async tick({ goals, agent, flush, ready = () => true, beforeResume = () => {}, recoverDisarmed, reviewWindow }) {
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
    let review
    if (held && this.now() < this.hold.notBefore) {
      if (!['noop','no-progress'].includes(this.hold.reason) || !(review = reviewWindow?.())) return false;
    }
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
      // Editing the native window can cross an await. Recheck both the
      // original incident and all execution gates before the same resume.
      if (review && (!ready() || reviewWindow()!==review)) return false;
      beforeResume(this.hold?.reason ?? 'round-window');
      goals.resume(agent, { id: goal.id, revision: goal.revision });
      review?.();
      await flush(); this.hold = null; this.turn = null; this.steps = 0;
      this.stats.resumedWindows++; this.save(); return true;
    }
    return false;
  }
  snapshot() { return { mode: this.policy.mode, goalId: this.managedId, totalRoundLimit: this.policy.continuous ? null : undefined,
    roundWindow: this.policy.roundWindow, stepWindow: this.policy.stepWindow,
    waiting: this.hold?.reason ?? null, nextAt: this.hold ? new Date(this.hold.notBefore).toISOString() : null, ...this.stats }; }
}
