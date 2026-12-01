import { setTimeout as delay } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'managed-minecraft-fixture', version: '1' }, { capabilities: { tools: {} } });
const run = 'fixture-run';
const events = [];
let task;
const result = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { data } });
const spec = (name, properties = {}) => ({ name, inputSchema: { type: 'object', properties } });

function event(type, data, meta) {
  events.push({ type, data, meta, run, cursor: events.length + 1, id: `fixture-event-${events.length + 1}`,
    ts: new Date().toISOString(), source: { kind: 'fixture' } });
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [spec('mc_events'), spec('mc_connection'), spec('mc_do'),
  spec('mc_task_agent', { action: { type: 'string', enum: ['start', 'status', 'wait', 'cancel'] } })] }));
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args } }, { signal }) => {
  if (name === 'mc_connection') return result({ phase: 'started', connection: { ready: true } });
  if (name === 'mc_do') return result({ ok: true });
  if (name === 'mc_events') {
    const after = args.after ?? 0;
    if (after >= events.length && args.waitMs) await delay(Math.min(args.waitMs, 20), undefined, { signal });
    const page = events.slice(after, after + (args.limit ?? 32));
    const nextCursor = page.at(-1)?.cursor ?? after;
    return result({ run, events: page, nextCursor, latestCursor: events.length, hasMore: nextCursor < events.length });
  }
  if (args.action === 'start') {
    task = { id: args.id, run, status: 'running', result: null };
    const meta = { taskId: task.id, bodyRun: task.run };
    event('minecraft.task_agent.accepted', { goal: args.goal }, meta);
    setTimeout(() => event('minecraft.chat', { text: 'Fixture says hello' }, {}), 50);
    setTimeout(() => event('minecraft.task_agent.progress', { x: 6 }, meta), 100);
    setTimeout(() => {
      task.status = 'completed'; task.result = { evidence: { position: { x: 7, y: 65, z: 2 } } };
      event('minecraft.task_agent.terminal', task, meta);
    }, 500);
  }
  if (args.action === 'wait' && task.status === 'running') await delay(550, undefined, { signal });
  return result(task);
});
await server.connect(new StdioServerTransport());
