import { channel } from 'node:diagnostics_channel'

// Local Qwen wire projection only. The durable DSH session, its compactor
// and the SDK still see complete snapshots. Never use a cache across requests.
const header = 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n'
const rules = new Map([
  ['minecraft:autonomy', ['guidance']],
  ['minecraft:retry-evidence', ['guidance', 'validationGuidance', 'readProgressGuidance',
    'eventWaitGuidance', 'observationGuidance', 'readbackGuidance']],
  ['minecraft:plan-review', ['guidance', 'motionReview.guidance']],
  ['minecraft:method-progress', ['guidance']],
  ['minecraft:decision-review', ['guidance']],
])
const reference = '本字段沿用上文最近一次完整规则。只沿用规则，状态以本帧为准。'
const metrics = channel('dsh.minecraft.qwen.guidance')

function snapshot(message) {
  const { source, content } = message
  if (source?.form !== 'snapshot' || !Array.isArray(source.sections)
    || content?.length !== 1 || content[0]?.type !== 'text') return
  const parts = new Map()
  for (const section of source.sections) {
    if (typeof section?.name !== 'string' || typeof section.text !== 'string' || parts.has(section.name)) return
    parts.set(section.name, section.text)
  }
  // No parsing of user-supplied text, transformed snapshots or unknown layouts.
  if (header + [...parts.values()].join('\n\n') !== content[0].text) return
  const autonomy = JSON.parse(parts.get('minecraft:autonomy'))
  const events = JSON.parse(parts.get('minecraft:events'))
  const facts = JSON.parse(parts.get('minecraft:fact-updates'))
  if (!autonomy?.goalId || typeof autonomy.goalId !== 'string' || typeof events?.run !== 'string' || !events.run
    || facts?.schema !== 'agent-mc/fact-update/v1' || !['snapshot', 'patch'].includes(facts.kind)) return
  return { parts, scope: JSON.stringify([autonomy.goalId, autonomy.mode, events.run]), reset: facts.kind === 'snapshot' }
}

// DSH records tool catalogue changes in the durable transcript. This adapter
// already declares the complete current schema on every call. Pure name-only
// deltas serialize to an empty user turn and must not hide a real instruction.
export function toolRegistryDelta(message) {
  return message?.role === 'developer' && message.source?.kind === 'tool-registry'
    && Array.isArray(message.content) && message.content.length > 0
    && message.content.every(block => ['tool-addition','tool-removal'].includes(block?.type)
      && typeof block.toolName === 'string' && block.toolName.length > 0
      && Object.keys(block).every(k => k === 'type' || k === 'toolName'))
}

export function reuseMinecraftGuidance(messages) {
  let scope, previous = new Map()
  let frames = 0, shortened = 0, savedChars = 0
  const result = messages.map(message => {
    // A new request starts from the actual visible history. A checkpoint,
    // owner message, cleared surface or malformed frame starts a new baseline.
    if (message.role === 'assistant' || message.role === 'tool' || toolRegistryDelta(message)) return message
    if (message.role !== 'user' || message.source?.kind !== 'runtime-context') {
      previous.clear()
      return message
    }
    try {
      const frame = snapshot(message)
      if (!frame) { previous.clear(); return message }
      frames++
      if (scope !== frame.scope || frame.reset) previous.clear()
      scope = frame.scope
      const next = new Map()
      let changed = false
      for (const [name, fields] of rules) {
        const raw = frame.parts.get(name)
        if (!raw) continue
        const record = JSON.parse(raw)
        // Exact round trip protects unknown SDK values and numeric precision.
        if (!record || JSON.stringify(record) !== raw) continue
        if (name === 'minecraft:plan-review' && record.protocol !== 'agent-mc-plan-review/v1') continue
        if (name === 'minecraft:decision-review' && record.protocol !== 'agent-mc-decision-review/v1') continue
        if (name === 'minecraft:method-progress' && record.protocol !== 'dsh-mc-method-progress/v1') continue
        for (const path of fields) {
          const [first, second] = path.split('.')
          const target = second ? record[first] : record
          const field = second ?? first
          const value = target?.[field]
          if (typeof value !== 'string' || value.length < 120) continue
          const key = name + '/' + path
          const prior = previous.get(key)
          // Never elide facts, action results, event text, permissions or IDs.
          // Refresh after three consecutive references even on long surfaces.
          if (prior?.value === value && prior.age < 3) {
            target[field] = reference
            changed = true
            next.set(key, { value, age: prior.age + 1 })
          } else next.set(key, { value, age: 0 })
        }
        frame.parts.set(name, JSON.stringify(record))
      }
      previous = next
      if (!changed) return message
      const text = header + [...frame.parts.values()].join('\n\n')
      shortened++
      savedChars += message.content[0].text.length - text.length
      return { ...message, content: [{ ...message.content[0], text }] }
    } catch {
      previous.clear()
      return message
    }
  })
  if (metrics.hasSubscribers) metrics.publish({ frames, shortened, savedChars })
  return result
}
