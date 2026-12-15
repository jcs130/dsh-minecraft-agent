/*! https://github.com/jcs130/cortico-world-qiandengji/blob/c9d792539580fcbbf2ab59cb6b3c6dac932e9e8e/integrations/qiandengji/engine/cooperation.ts
https://github.com/jcs130/cortico-world-qiandengji/blob/c9d792539580fcbbf2ab59cb6b3c6dac932e9e8e/integrations/qiandengji/engine/companion-view.ts
MIT License

Copyright (c) 2026 Phantivia
Copyright (c) 2026 jcs130

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// github:integrations/qiandengji/engine/party-status.ts
var obj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function cleanPartyLine(text) {
  return text.replace(/ ⟨点击(?:「[^」\r\n]{0,30}」)?→打开链接 https?:\/\/[^⟨⟩\r\n]+⟩$/u, "");
}
function successfulPartyView(r) {
  return r.success === true && (r.action === "status" || r.action === "ready" && typeof r.selfReady === "boolean" || r.action === "gather" && obj(r.gathering) && r.gathering.schemaVersion === 1 && r.gathering.event === "party_gather");
}

// github:integrations/qiandengji/engine/travel-points.ts
var TRIAL_ARENA_TRAVEL = {
  name: "\u8BD5\u70BC\u573A\u5165\u53E3",
  target: { x: -594, y: 91, z: -313 },
  radius: 4,
  landing: [-590, 91, -314],
  command: "/mycli goto arena"
};
var VILLAGE_TRAVEL = {
  name: "\u51FA\u751F\u6751\u5E84",
  target: { x: -544, y: 66, z: -440 },
  radius: 5,
  landing: [-544, 67, -440],
  command: "/mycli goto village"
};
var verified = /* @__PURE__ */ new Map([
  ["arena", TRIAL_ARENA_TRAVEL.landing],
  ["village", VILLAGE_TRAVEL.landing],
  ["guild", [-489, 67, -498]]
]);

// github:integrations/qiandengji/engine/trial-intent.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// github:integrations/qiandengji/engine/guild-contracts.ts
var guildContractReleased = (text) => text === "\u5F53\u524D\u6CA1\u6709\u5728\u529E\u7684\u59D4\u6258\u3002" || /^已放弃(?:(?:公会)?委托|「[^」\r\n]+」(?:，本次进度清零；可重新接单。|。)$)/u.test(text);

// github:integrations/qiandengji/engine/trial-intent.ts
function activeTrialContract(row, at) {
  if (row.state !== "active" || row.phase !== "active" || row.journalState !== "in_progress" || row.readOnly !== true || row.available === false || typeof row.sourceId !== "string" || !/^[-\w.:]{1,96}$/u.test(row.sourceId) || !Number.isSafeInteger(row.remaining) || Number(row.remaining) <= 0 || !Number.isSafeInteger(row.progress) || Number(row.progress) < 0 || !Number.isSafeInteger(row.target) || row.remaining !== Number(row.target) - Number(row.progress)) return false;
  const until = row.expiresAt ?? row.deadlineAt;
  if (until != null && (!Number.isSafeInteger(until) || Number(until) <= at)) return false;
  if (row.acceptedAt != null && (!Number.isSafeInteger(row.acceptedAt) || Number(row.acceptedAt) > at + 5e3)) return false;
  return row.runId === void 0 ? row.taskKey === row.itemId : typeof row.runId === "string" && /^[-\w.:]{1,96}$/u.test(row.runId) && row.taskKey === row.itemId + ":" + row.runId;
}
var windowMs = 18e4;
var maxAge = 30 * 6e4;
var active = (g) => g.status !== "paused" && g.status !== "blocked";
var focus = (g) => Math.max(g.at ?? 0, g.resumedAt ?? 0);
var playerRule = (text) => /试炼/u.test(text) && /(?:[两二2]人(?:都)?在线|[两二2](?:人|名(?:玩家|队友))|至少[一1]位队友|组队(?:一起|共同)?通关|party_clear)/u.test(text);
var fromFirst = (text) => /(?:从\s*第?\s*[一1]\s*层开始|通关(?:试炼塔?)?\s*第\s*[1-6一二三四五六]\s*层)/u.test(text);
var practice = (g) => active(g) && !/(?:委托|守约协作|组队|party_clear)/u.test(g.text) && /(?:单人|单刷|独自).{0,10}试炼|试炼.{0,10}(?:单人练习|单刷)/u.test(g.text);
var TrialIntent = class {
  static replyWindow = windowMs;
  state = {};
  // This permission is stricter and shorter lived than the persisted
  // commitment. Never infer credit or party membership from a planning rule.
  rule;
  resetRule() {
    this.rule = void 0;
  }
  freshRule(now) {
    const r = this.rule;
    if (r && r.at <= now && now < r.until) return r;
  }
  ruleHint(now) {
    const r = this.freshRule(now);
    if (!r) return;
    if (r.route === "legacy-online") return "\u672C\u4EBA\u59D4\u6258 contract:" + r.id + " \u7684\u65E7\u8BF4\u660E\u8981\u6C42\u4E24\u540D\u73A9\u5BB6\u5728\u7EBF\u7EC4\u961F\u3002\u5148\u627E\u73A9\u5BB6\u961F\u53CB\u5E76\u6838\u5B9E\u53CC\u65B9\u540C\u53F0\u3002\u4F19\u4F34\u53EF\u540C\u884C\uFF1B\u672C\u6B21\u56DE\u6267\u6CA1\u6709\u5F00\u653E\u4F19\u4F34\u53C2\u6218\u8BA1\u5165\u7684\u51ED\u8BC1\u3002";
    return "\u672C\u4EBA\u59D4\u6258 contract:" + r.id + " \xB7 \u8BD5\u70BC\u7B2C" + r.floor + "\u5C42\u3002" + (r.route === "companion" ? "\u73A9\u5BB6\u540C\u573A\u6216\u4F19\u4F34\u53C2\u6218\u8DEF\u7EBF\u3002\u9009\u4F19\u4F34\u5C31\u5728\u8BE5\u76EE\u6807\u6CE8\u660E\u300C\u4F19\u4F34\u53C2\u6218\u300D\u3002\u7ED1\u5B9A\u4F19\u4F34\u987B\u540C\u5BA4\u5B58\u6D3B\u300132\u683C\u5185\uFF0C\u63A5\u5355\u540E\u672C\u4EBA\u6216\u4F19\u4F34\u6709\u6548\u4F24\u602A\u5E76\u5171\u540C\u6E05\u5C42\u3002\u67E5\u672C\u4EBA\u65E5\u5FD7\u7684 partyProof\u3001trialRoom \u548C\u4EA4\u4ED8\u72B6\u6001\u3002" : r.route === "novice" ? "\u9700\u7B26\u5408\u6761\u4EF6\u7684\u65B0\u4EBA\u73A9\u5BB6\uFF0C\u4F19\u4F34\u4E0D\u80FD\u66FF\u4EE3\u3002" : "\u9700\u73A9\u5BB6\u961F\u53CB\uFF0C\u4F19\u4F34\u4E0D\u80FD\u66FF\u4EE3\u3002");
  }
  journalHint(reply, uuid2, now) {
    const rule = this.freshRule(now);
    if (!rule || !reply || typeof reply !== "object") return;
    const page = reply.data;
    if (reply.ok !== true || !page || page.filter !== "mine" || page.scope !== "self" || page.readOnly !== true || page.subjectUuid !== uuid2 || !Array.isArray(page.items)) return;
    if (page.items.some((r) => r?.itemId === "contract:" + rule.id && activeTrialContract(r, now)))
      return this.ruleHint(now);
  }
  key;
  file;
  bind(dir, owner, now) {
    if (this.key === owner) return;
    this.resetRule();
    this.key = owner;
    this.state = {};
    this.file = dir ? join(dir, "trial-intent-" + createHash("sha256").update(owner).digest("hex") + ".json") : void 0;
    if (!this.file || !existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8"));
      const recent = (v, ttl) => Number.isSafeInteger(v) && v <= now && now - v < ttl;
      if (recent(raw.observed, maxAge) && Number.isSafeInteger(raw.accepted) && raw.accepted <= raw.observed) {
        this.state.accepted = raw.accepted;
        this.state.observed = raw.observed;
        this.state.firstFloor = raw.firstFloor === true;
      }
      if (recent(raw.maid, windowMs)) this.state.maid = raw.maid;
      const i = raw.invitation;
      if (i && recent(i.at, windowMs) && typeof i.account === "string" && /^[a-z0-9_]{3,16}$/iu.test(i.account))
        this.state.invitation = { account: i.account, at: i.at, sent: i.sent === true };
    } catch {
    }
  }
  save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file + ".tmp", JSON.stringify(this.state), "utf8");
      renameSync(this.file + ".tmp", this.file);
    } catch {
    }
  }
  get invitation() {
    return this.state.invitation;
  }
  set invitation(row) {
    this.state.invitation = row;
    this.save();
  }
  waiting(now) {
    const row = this.invitation;
    if (row && now >= row.at && now < row.at + windowMs) return row;
  }
  contract(needed, at, newAttempt = false, firstFloor = false) {
    if (at < (this.state.observed ?? 0)) return;
    if (!needed && this.state.accepted === void 0) return;
    this.state.accepted = needed ? newAttempt ? at : this.state.accepted ?? at : void 0;
    this.state.firstFloor = needed && (firstFloor || !newAttempt && this.state.firstFloor);
    if (!needed || newAttempt) {
      this.state.maid = void 0;
      this.resetRule();
    }
    this.state.observed = needed ? at : void 0;
    this.save();
  }
  notice(text, now) {
    if (/^已接公会委托：[^。；\n]+[。；]/u.test(text)) this.contract(playerRule(text), now, true, fromFirst(text));
    else if (guildContractReleased(text) || text.startsWith("\u59D4\u6258\u4EA4\u4ED8\u6210\u529F\uFF01")) this.contract(false, now);
  }
  // Called only for validated, fresh self journal pages. A team contract can
  // lack a runId. Its missing conditions still constrain *planning*.
  journal(page, at, world, uuid2) {
    if (!["mine", "all", "guild"].includes(String(page.filter)) || page.subjectUuid !== uuid2 || page.scope !== "self" || page.readOnly !== true || at < (this.state.observed ?? 0)) return;
    const items = page.items;
    const contracts = items.filter((r) => r.group === "guild" && r.sourceSystem === "contract" && r.itemId === "contract:" + r.sourceId && (!r.worldKey || r.worldKey === world) && (!r.subjectUuid || r.subjectUuid === uuid2) && ["active", "in_progress", "ready_to_claim", "ready_to_turn_in"].includes(String(r.journalState ?? r.state)));
    const row = contracts[0], counts = page.counts;
    if (!items.some((r) => r.sourceSystem === "contract") && page.filter === "mine" && page.pages === 1 && counts?.sourcesPending === 0 && items.length === counts.accepted)
      this.contract(false, at);
    if (contracts.length !== 1) {
      if (contracts.length > 1) this.resetRule();
      return;
    }
    if (row.journalState === "ready_to_claim" || row.journalState === "ready_to_turn_in" || row.remaining === 0) {
      this.contract(false, at);
      return;
    }
    if (page.filter === "mine" || row.sourceId !== this.rule?.id) this.resetRule();
    const floor = row.requiredFloor, code = row.partyRequirement;
    if (page.filter === "mine" && activeTrialContract(row, at) && Number.isSafeInteger(floor) && Number(floor) > 0 && (code === "teammate_or_companion_combat" || code === "teammate" || code === "novice_teammate")) {
      this.contract(true, at, false, Number(floor) < 7);
      const allow = code === "teammate_or_companion_combat" && row.companionEligible === true;
      const until = Math.min(at + 12e4, Number(row.expiresAt ?? row.deadlineAt ?? Infinity));
      this.rule = { id: String(row.sourceId), at, until, floor: Number(floor), route: allow ? "companion" : code === "novice_teammate" ? "novice" : "teammate" };
    } else if (row.state === "active" && Array.isArray(row.missingConditions) && row.missingConditions.some((x) => typeof x === "string" && playerRule(x))) {
      this.contract(true, at, false, row.missingConditions.some((x) => typeof x === "string" && fromFirst(x)));
      if (page.filter === "mine" && code === void 0 && row.companionEligible === void 0 && activeTrialContract(row, at)) {
        for (const line of row.missingConditions) {
          const legacy = typeof line === "string" && /伙伴组队[（(]需[两二2]人都在线[）)].{0,18}通关试炼塔?第\s*(\d{1,3})\s*层/u.exec(line);
          if (legacy && Number(legacy[1]) > 0) {
            this.rule = {
              id: String(row.sourceId),
              at,
              until: Math.min(at + 12e4, Number(row.expiresAt ?? row.deadlineAt ?? Infinity)),
              floor: Number(legacy[1]),
              route: "legacy-online"
            };
            break;
          }
        }
      }
    }
  }
  /** Only for a resolved companion addressee. A companion can participate
   * without being a player. Do not restrict ordinary invitations to play. */
  playerSeatIssue(text, now) {
    const rule = this.freshRule(now);
    if (rule && rule.route !== "companion" && /委托/u.test(text) && /试炼/u.test(text) && /(?:需要|要|需|缺|差)\s*[两二2]个?人(?:组队|一起|都在线|通关)/u.test(text) && /(?:一起去吗|你.{0,5}有空吗|快过来一起开|能.{0,3}过来吗|你来补)/u.test(text) && !/(?:叫|问|帮忙|联系|陪|观战|跟随|护卫|不用|不用来|别来|不必|无需)/u.test(text))
      return "\u672A\u53D1\u9001\u3002" + this.ruleHint(now);
    if (!/入队|进队|加入.*队伍|队友|玩家/u.test(text)) return;
    if (/帮我(?:叫|问|邀|联系)|不用(?:再)?入队|不必(?:再)?入队|无需(?:再)?入队/u.test(text)) return;
    const orders = /(?:^|[，,！!。；;\s])(?:你|请你?|麻烦你?|快点?|赶紧|现在|先|再|可以|能不能|来|赶快){0,3}(?:入队|进队|加入(?:我的?|这个)?队伍)(?:[了吧呀啊呢嘛吗哦啦~～！!，,。？?\s]|$)/u;
    const wantsSeat = orders.test(text) || /(?:还差|缺|需要|还要)\s*(?:一|1|两|2)\s*(?:名|位|个)?(?:在线)?(?:队友|玩家).{0,16}(?:邀请你|请你|邀你|你来|来补)/u.test(text);
    if (!wantsSeat) return;
    return "\u672A\u53D1\u9001\u3002\u8BE5\u4F19\u4F34\u4E0D\u662F\u73A9\u5BB6\u8D26\u53F7\uFF0C\u4E0D\u80FD\u8981\u6C42\u5165\u961F\u8865\u4F4D\u3002" + (this.ruleHint(now) ?? "\u6309\u672C\u4EBA\u59D4\u6258\u6838\u5BF9\u73A9\u5BB6\u6761\u4EF6\u3002\u53EF\u6B63\u5E38\u804A\u5929\u6216\u7EA6\u540C\u884C\uFF1B\u65E0\u4EBA\u53EF\u7EC4\u5C31\u4FDD\u7559\u76EE\u6807\uFF0C\u5148\u505A\u4E0D\u5360\u59D4\u6258\u4F4D\u7684\u4E8B\u3002");
  }
  maidChat(text, now, companionRoute = false) {
    if (typeof text !== "string" || !/试炼|集合平台/u.test(text) || !/等你|一起(?:开场|来|打|去|过|组队)|邀请|组队通关/u.test(text)) return;
    const rule = this.ruleHint(now);
    if (rule) return rule;
    if (companionRoute && !playerRule(text) && this.state.accepted === void 0)
      return "\u4F19\u4F34\u8DEF\u7EBF\u67E5 guild.exam.status \u6838\u5B9E\u53C2\u6218\u4E0E\u6E05\u5C42\u51ED\u8BC1\uFF0C\u5BF9\u8BDD\u672C\u8EAB\u4E0D\u7B97\u5230\u573A\u3002";
    this.state.maid = now;
    this.save();
    return "\u4F19\u4F34\u5BF9\u8BDD\u4E0D\u8BA1\u5165\u53C2\u8D5B\u73A9\u5BB6\u6570\u3002\u9700\u8981\u4E24\u540D\u73A9\u5BB6\u65F6\uFF0C\u53E6\u7EA6\u5728\u7EBF\u961F\u53CB\u5E76\u6838\u5BF9\u540C\u961F\u540C\u5E73\u53F0\uFF1B\u7B49\u5F85\u671F\u95F4\u5148\u505A\u72EC\u7ACB\u4EFB\u52A1\u3002";
  }
  need(goals, now) {
    const { accepted, observed, maid } = this.state;
    const contract = accepted !== void 0 && observed !== void 0 && now >= observed && now - observed < maxAge;
    const invitation = maid !== void 0 && now >= maid && now - maid < windowMs;
    const team = goals.filter((g) => active(g) && playerRule(g.text) && !/守约协作/u.test(g.text));
    const since = Math.max(contract ? accepted : 0, invitation ? maid : 0, ...team.map(focus));
    if (!contract && !invitation && !team.length || goals.some((g) => practice(g) && focus(g) > since)) return;
    const rule = contract ? this.freshRule(now) : void 0;
    const companion = rule?.route === "companion" && goals.some((g) => active(g) && g.target === "contract:" + rule.id && /(?:伙伴|女仆).{0,10}(?:参战|协战|共同清层)/u.test(g.text) && !/(?:不|禁|取消|无需|放弃).{0,5}(?:伙伴|女仆)|(?:伙伴|女仆).{0,3}(?:不|未|无法)|玩家组队/u.test(g.text)) && !team.some((g) => g.target !== "contract:" + rule.id);
    return {
      companion,
      attempt: "party-trial:" + (contract ? accepted : team[0]?.at ?? maid ?? 0),
      since,
      slots: team.map((g) => g.slot),
      firstFloor: contract && this.state.firstFloor || team.some((g) => fromFirst(g.text)),
      expiresAt: contract ? observed + maxAge : invitation ? maid + windowMs : now + maxAge,
      label: rule?.route === "companion" ? "\u516C\u4F1A\u8BD5\u70BC\xB7\u73A9\u5BB6\u540C\u573A\u6216\u4F19\u4F34\u5B9E\u9645\u53C2\u6218" : rule?.route === "novice" ? "\u516C\u4F1A\u8BD5\u70BC\xB7\u9700\u65B0\u4EBA\u73A9\u5BB6" : contract ? "\u516C\u4F1A\u8BD5\u70BC\u59D4\u6258\xB7\u9700\u4E24\u540D\u5728\u7EBF\u73A9\u5BB6" : team.length ? "\u7EC4\u961F\u8BD5\u70BC\xB7\u5728\u7EBF\u73A9\u5BB6" : "\u8BD5\u70BC\u9080\u7EA6\xB7\u4F19\u4F34\u5C1A\u672A\u786E\u8BA4"
    };
  }
};

// github:integrations/qiandengji/engine/cooperation.ts
var obj2 = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var uuid = (s) => typeof s === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(s) ? s.toLowerCase() : "";
var difficulty = (v) => v === "normal" || v === "adventure" || v === "apocalypse" ? v : void 0;
var Cooperation = class {
  roster;
  rally;
  assembly;
  platform;
  preparation;
  departure;
  intent = new TrialIntent();
  scope;
  bind(scope, dir, owner) {
    if (scope !== this.scope) this.reset();
    this.scope = scope;
    this.intent.bind(dir, owner, Date.now());
  }
  reset() {
    this.intent.resetRule();
    this.roster = void 0;
    this.assembly = void 0;
    this.rally = void 0;
    this.preparation = void 0;
    this.departure = void 0;
    this.platform = void 0;
  }
  // A submitted command is not proof of delivery. Keep the local wait even
  // if its goal is dropped, renamed, or replaced while the server replies.
  submitted(scope, account, now) {
    this.scope = scope;
    this.intent.invitation = { account, at: now, sent: false };
  }
  waiting(scope, now) {
    if (this.scope === scope) return this.intent.waiting(now);
  }
  waitingUntil(scope, now) {
    const row = this.waiting(scope, now);
    return row ? row.at + TrialIntent.replyWindow : void 0;
  }
  preview(scope, now) {
    const p = this.preparation;
    if (p && p.scope === scope && now >= p.at && now - p.at < 15e3) return p;
  }
  takeDeparture(scope, now) {
    const p = this.departure;
    this.departure = void 0;
    if (p && p.scope === scope && now >= p.at && now - p.at < 5e3) return p;
  }
  // This must only receive notices from the verified server lane.
  observe(text, self, now) {
    if (!uuid(self.uuid) || !self.name || !self.scope || text.length > 65536) return;
    if (text.startsWith("[\u961F\u4F0D ")) {
      const sent = /^\[队伍 completed\] 已向 ([a-z0-9_]{3,16}) 发送邀请(?:，|。|$)/iu.exec(text);
      const pending2 = this.waiting(self.scope, now);
      if (sent && sent[1] === self.name) return;
      if (sent) {
        this.scope = self.scope;
        this.intent.invitation = { account: sent[1], at: pending2?.account.toLowerCase() === sent[1].toLowerCase() ? pending2.at : now, sent: true };
      } else if (pending2 && !pending2.sent && now - pending2.at < 5e3 && /^\[队伍 (?:player_offline|invalid_argument|party_rejected)\]/u.test(text)) {
        this.intent.invitation = void 0;
      }
      return;
    }
    if (text.startsWith("MC_DUNGEON_START ")) {
      const fields = Object.fromEntries(text.slice(17).trim().split(/\s+/u).map((pair) => pair.split("=")));
      if (fields.recipient !== self.name || !uuid(fields.run)) return;
      this.assembly = void 0;
      this.preparation = void 0;
      this.platform = void 0;
      if (fields.partySize === "1") return fields.run;
      if (Number(fields.partySize) >= 2 && this.intent.invitation) this.intent.invitation = void 0;
      return;
    }
    if (text.startsWith("MC_PARTY_STATE "))
      text = cleanPartyLine(text);
    const wire = /^MC_(PARTY_STATE|TRIAL_ASSEMBLY|TRIAL_STATE) (\{[^\r\n]*\})$/u.exec(text);
    if (!wire) return;
    let r;
    try {
      r = JSON.parse(wire[2]);
    } catch {
      return;
    }
    if (!obj2(r) || r.schemaVersion !== 1 || [r.subjectUuid, r.selfUuid].some((id) => id !== void 0 && uuid(id) !== uuid(self.uuid))) return;
    if (wire[1] !== "PARTY_STATE") {
      const preview = wire[1] === "TRIAL_STATE";
      if (preview && (r.activityType !== "trial_tower" || r.recipient !== self.name || r.worldKey !== self.world)) return;
      if (self.worldUuid && r.worldUuid !== void 0 && r.worldUuid !== self.worldUuid) return;
      const previous = this.preview(self.scope, now);
      this.assembly = void 0;
      this.preparation = void 0;
      this.platform = void 0;
      if (preview && (r.active !== false || r.participant !== false)) return;
      if (preview && r.reason === "reach_trial_entrance") {
        this.platform = { scope: self.scope, at: now, away: true };
        return;
      }
      const a = preview ? r.assembly : r;
      if (!obj2(a) || a.schemaVersion !== 1 || a.groupRule !== "party_on_platform" || !Array.isArray(a.members)) return;
      const me = a.members.find((m) => obj2(m) && uuid(m.uuid) === uuid(self.uuid));
      if (!obj2(me)) return;
      const missing = Array.isArray(me.missingEquipment) && me.missingEquipment.every((v) => typeof v === "string") ? me.missingEquipment : void 0;
      const prep = {
        scope: self.scope,
        at: now,
        missing,
        difficulty: difficulty(a.difficulty ?? r.selectedDifficulty),
        practice: a.onboardingPractice === true
      };
      if (!preview && a.phase === "result" && a.runStarted === true && me.status === "entered") {
        this.departure = prep;
        return;
      }
      if (a.runStarted !== false || a.phase !== (preview ? "preview" : "confirmation_required")) return;
      const unique = /* @__PURE__ */ new Set();
      const allowed = /* @__PURE__ */ new Set();
      for (const member of a.members) {
        if (!obj2(member) || !uuid(member.uuid) || unique.has(uuid(member.uuid))) return;
        unique.add(uuid(member.uuid));
        if (member.canEnterOnConfirmation === true) allowed.add(uuid(member.uuid));
      }
      if (a.admissibleOnConfirmationCount !== allowed.size || !allowed.delete(uuid(self.uuid))) return;
      this.platform = { scope: self.scope, at: now, away: false };
      this.assembly = {
        scope: self.scope,
        at: now,
        others: [...allowed],
        confirmation: a.requiresConfirmation === true ? uuid(a.confirmationId) : void 0,
        expiresAt: Number.isSafeInteger(a.expiresAt) ? Number(a.expiresAt) : void 0
      };
      this.preparation = !preview && a.difficulty === void 0 && previous?.difficulty ? { ...prep, at: previous.at, difficulty: previous.difficulty } : prep;
      return;
    }
    const world = obj2(r.location) && obj2(r.location.world) ? r.location.world : void 0;
    if (world && (world.key !== self.world || self.worldUuid && world.uuid !== self.worldUuid)) return;
    if (!successfulPartyView(r) || typeof r.inParty !== "boolean" || !Array.isArray(r.roster)) return;
    const seen = /* @__PURE__ */ new Set();
    const listed = /* @__PURE__ */ new Set();
    for (const member of r.roster) {
      if (!obj2(member) || typeof member.online !== "boolean" || !uuid(member.uuid) || listed.has(uuid(member.uuid))) return;
      listed.add(uuid(member.uuid));
      if (member.online) seen.add(uuid(member.uuid));
    }
    if (r.inParty && !seen.has(uuid(self.uuid)) || r.memberCount !== void 0 && r.memberCount !== listed.size) return;
    seen.delete(uuid(self.uuid));
    const names2 = /* @__PURE__ */ new Map();
    const duplicate = /* @__PURE__ */ new Set();
    const trusted = uuid(r.selfUuid) === uuid(self.uuid);
    if (trusted && r.inParty) {
      for (const m of r.roster) {
        if (!obj2(m) || !seen.has(uuid(m.uuid)) || typeof m.name !== "string" || !/^[a-z0-9_]{1,16}$/iu.test(m.name)) continue;
        const account = m.name.toLowerCase();
        if (names2.has(account)) duplicate.add(account);
        names2.set(account, uuid(m.uuid));
      }
      for (const key of duplicate) names2.delete(key);
    }
    const signature = JSON.stringify([r.partyId, uuid(r.leaderUuid), ...Array.from(listed).sort()]);
    this.roster = { scope: self.scope, at: now, others: r.inParty ? [...seen] : [], names: names2, signature };
    const pending = this.waiting(self.scope, now);
    if (pending && pending.at <= now && names2.has(pending.account.toLowerCase())) this.intent.invitation = void 0;
    if (!r.inParty || this.rally?.signature !== signature) this.rally = void 0;
    if (trusted && r.inParty && r.action === "gather" && obj2(r.gathering) && r.gathering.goal === "arena" && uuid(r.gathering.leaderUuid) === uuid(self.uuid) && uuid(r.leaderUuid) === uuid(self.uuid) && Number.isSafeInteger(r.notifiedMembers) && Number(r.notifiedMembers) > 0 && seen.size)
      this.rally = { scope: self.scope, signature, at: now };
    if (!r.inParty || !this.assembly?.others.some((id) => seen.has(id))) this.assembly = void 0;
  }
  // Reconcile names from the authenticated self roster with online UUIDs.
  // Display names, companions and the pending invitation are not members.
  joined(scope, now, account, onlineId) {
    const r = this.roster;
    if (!r || scope !== r.scope || now < r.at || now - r.at > 6e4 && !this.recentlyGathered(scope, now)) return false;
    const id = r.names.get(account.toLowerCase());
    return !!id && uuid(onlineId) === id;
  }
  recentlyGathered(scope, now) {
    const r = this.rally;
    return !!r && r.scope === scope && r.signature === this.roster?.signature && now >= r.at && now - r.at < TrialIntent.replyWindow;
  }
  rosterAt(scope) {
    return this.roster?.scope === scope ? this.roster.at : void 0;
  }
  platformAt(scope) {
    return this.platform?.scope === scope ? this.platform.at : void 0;
  }
  assemblyHint(scope, now, online) {
    const state = this.platform;
    if (!state || state.scope !== scope || now < state.at || now - state.at >= 15e3) return;
    if (state.away) return "\u672C\u4EBA\u8FD8\u6CA1\u5230\u8BD5\u70BC\u96C6\u5408\u533A\uFF0C\u6865\u4E0A\u4E0D\u7B97\u3002\u7528 trial.status \u7684 entryTravel.step\uFF08" + TRIAL_ARENA_TRAVEL.command + "\uFF09\u5230\u5E73\u53F0\uFF0C\u590D\u67E5\u540E\u518D\u51B3\u5B9A\uFF0C\u522B\u8FFD\u7740\u961F\u53CB\u4F20\u9001\u3002";
    if (!this.assembled(scope, now, online)) return "\u672C\u4EBA\u5728\u96C6\u5408\u533A\uFF0C\u672A\u6838\u5B9E\u540C\u4E00\u540D\u5728\u7EBF\u961F\u53CB\u4E5F\u53EF\u5165\u573A\u3002locate tp \u53EA\u79FB\u52A8\u672C\u4EBA\uFF0C\u4E0D\u80FD\u5E26\u4EBA\u56DE\u6765\u3002\u96C6\u7ED3\u540E\u7B49\u961F\u53CB\u54CD\u5E94\uFF0C\u5148\u63A8\u8FDB\u72EC\u7ACB\u4E8B\u9879\uFF0C\u522B\u539F\u5730\u53CD\u590D\u67E5\u3002";
    return "\u6700\u65B0\u540D\u5355\u4E0E\u672C\u6B21\u5E73\u53F0\u9884\u68C0\u6709\u540C\u4E00\u540D\u53EF\u5165\u573A\u961F\u53CB\u3002\u73B0\u5728\u53EF\u6309\u7EA6\u5B9A\u5C1D\u8BD5\u5F00\u573A\uFF1B\u4ECD\u987B\u6838\u5B9E\u5B9E\u9645\u5165\u573A\u548C\u540C\u5C42\u7ED3\u7B97\u3002";
  }
  players(scope, now, online) {
    const r = this.roster;
    if (!r || scope !== r.scope || now < r.at || now - r.at > 6e4) return 1;
    const present = new Set(online.map(uuid).filter(Boolean));
    return 1 + r.others.filter((id) => present.has(id)).length;
  }
  together(scope, now, online) {
    const a = this.assembly;
    return !!a && a.scope === scope && now >= a.at && now - a.at < 15e3 && a.others.some((id) => online.map(uuid).includes(id));
  }
  assembled(scope, now, online, after = 0, command = "") {
    const a = this.assembly, r = this.roster;
    if (!r || !a || a.at < after || r.at < after || this.players(scope, now, online) < 2) return false;
    if (/\sconfirm(?:\s|$)/iu.test(command)) {
      const token = /\sconfirm\s+(\S+)\s*$/iu.exec(command)?.[1];
      if (!a.confirmation || a.confirmation !== uuid(token) || !a.expiresAt || now >= a.expiresAt) return false;
    }
    return this.together(scope, now, online.filter((id) => r.others.includes(uuid(id))));
  }
};

// github:integrations/qiandengji/engine/companion-view.ts
var names = /* @__PURE__ */ new Map([
  ["maidId", "companionId"],
  ["maids", "companions"],
  ["fullOriginalEntityMaid", "originalEntity"],
  ["maidOperation", "companionOperation"],
  ["maidOperationId", "companionOperationId"],
  ["maidObservation", "companionObservation"],
  ["maidObservations", "companionObservations"],
  ["presentMaidAgents", "presentCompanions"],
  ["maidName", "companionName"],
  ["maidUuid", "companionUuid"]
]);
function brainLabels(value) {
  if (!record(value)) return value;
  const out = { ...value };
  if (typeof out.meaning === "string" && out.meaning.includes("\u8FD0\u884C\u65B9\u5F0F\u4E0E\u6A21\u578B\u5206\u522B\u663E\u793A"))
    out.meaning = out.meaning.replace("\u539F\u751F\u5973\u4EC6\u6267\u884C", "\u539F\u751F\u4F19\u4F34\u6267\u884C");
  if (Array.isArray(out.choices)) out.choices = out.choices.map((x) => record(x) && x.label === "\u539F\u751F\u5973\u4EC6 AI\uFF08\u4FDD\u7559\u539F\u6A21\u578B\uFF09" ? { ...x, label: "\u539F\u751F\u4F19\u4F34 AI\uFF08\u4FDD\u7559\u539F\u6A21\u578B\uFF09" } : x);
  return out;
}
function companionFields(value) {
  if (Array.isArray(value)) return value.map(companionFields);
  if (value === null || typeof value !== "object") return value;
  const record2 = value;
  const out = /* @__PURE__ */ Object.create(null);
  for (const [key, raw] of Object.entries(record2)) {
    const visible = names.get(key) ?? key;
    if (visible === key && Object.hasOwn(out, visible)) continue;
    out[visible] = companionFields(key === "brain" ? brainLabels(raw) : raw);
  }
  return out;
}
function companionTerminology(s) {
  return s.replaceAll("mc_maids", "mc_companions").replaceAll("maidId", "companionId").replace(/\bmaids\b/giu, "companions").replace(/\bmaid\b/giu, "companion");
}
function census(data) {
  if (!Object.hasOwn(data, "presentMaidAgents")) return data;
  const { presentMaidAgents: legacy, ...next } = data;
  if (Object.hasOwn(next, "presentCompanions") && legacy !== next.presentCompanions) {
    delete next.presentCompanions;
    next.companionCountConflict = true;
  } else next.presentCompanions = legacy;
  return next;
}
function rosterView(data) {
  let out = data;
  for (const key of ["roster", "memberDetails"]) {
    const rows = data[key];
    if (!Array.isArray(rows)) continue;
    let changed = false;
    const view = rows.map((row) => {
      if (!record(row) || !record(row.companion) || !Object.hasOwn(row.companion, "maidId")) return row;
      const { maidId, ...companion } = row.companion;
      changed = true;
      if (Object.hasOwn(companion, "companionId") && companion.companionId !== maidId) {
        delete companion.companionId;
        return { ...row, companion: { ...companion, identityConflict: true } };
      }
      return { ...row, companion: { companionId: maidId, ...companion } };
    });
    if (changed) out = { ...out, [key]: view };
  }
  return out;
}
function displayState(data) {
  return rosterView(census(data));
}
function companionNotice(line) {
  const match = /^(\[MC (?:系统|插件)\] )\[女仆·(恢复|死亡)\] ([^\r\n]{1,96} (?:已再次确认原UUID存活；观察于|已发生本次死亡。位置：)[^\r\n]*)$/u.exec(line);
  if (!match) return line;
  const body = match[3].replace(
    /(当前状态用 |查询 )\/qdmaid context ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?= 查询|；)/iu,
    '$1mc_companions {"action":"context","companionId":"$2"}'
  );
  return match[1] + "[\u4F19\u4F34\xB7" + match[2] + "] " + body;
}
function censusLine(line) {
  if (!line.includes("presentMaidAgents") && !line.includes('"maidId"')) return line;
  const head = /^(?:\[MC (?:系统|插件)\] )?MC_(?:TRIAL|SITE_DUNGEON|PARTY)_STATE /u.exec(line)?.[0];
  if (!head) return line;
  const tail = line.endsWith("\u27E9") ? line.indexOf(" \u27E8\u70B9\u51FB", head.length) : -1;
  try {
    const row = JSON.parse(line.slice(head.length, tail < 0 ? void 0 : tail));
    if (!record(row)) return line;
    const shown = displayState(row);
    return shown === row ? line : head + JSON.stringify(shown) + (tail < 0 ? "" : line.slice(tail));
  } catch {
    return line;
  }
}
var record = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function presentCensus(text, receipt) {
  const reply = receipt.reply;
  if (!["trial.status", "dungeon.status", "party.status"].includes(String(receipt.query)) || receipt.phase !== "replied" || !record(reply) || !record(reply.data)) return;
  const state = displayState(reply.data);
  if (state === reply.data) return;
  const visible = { ...reply, data: state, ...typeof reply.text === "string" && !reply.textTruncated ? { text: censusLine(reply.text) } : {} };
  const data = { ...receipt, reply: visible };
  const split = text.indexOf("\n");
  if (split < 0) return { text, data };
  try {
    const parsed = JSON.parse(text.slice(split + 1));
    if (parsed.requestId === receipt.requestId && parsed.query === receipt.query && record(parsed.reply) && record(parsed.reply.data)) {
      parsed.reply.data = displayState(parsed.reply.data);
      if (typeof parsed.reply.text === "string" && !parsed.reply.textTruncated) parsed.reply.text = censusLine(parsed.reply.text);
      return { text: text.slice(0, split + 1) + JSON.stringify(parsed), data };
    }
  } catch {
  }
  return { text, data };
}
export {
  Cooperation,
  censusLine,
  companionFields,
  companionNotice,
  companionTerminology,
  presentCensus
};
