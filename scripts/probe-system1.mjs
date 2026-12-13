/** Probe one explicitly supplied dedicated route. Never print the endpoint or credentials. */
import { readFile } from 'node:fs/promises';
import { createCustomDecisionPort } from '../src/harness-system1.mjs';

const settings = JSON.parse(await readFile(process.argv[2], 'utf8'));
const endpoint = new URL(settings.endpoint);
const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
if (!local && (endpoint.protocol !== 'https:' || !settings.apiKeyEnv))
  throw Error('Cloud probe requires HTTPS and an independent credential reference');
if (settings.apiKeyEnv && !process.env[settings.apiKeyEnv]) throw Error('Missing probe credential');
const criteria = { inspect_A:'Inspect the unknown floor', wait_B:'Wait for a fresh sample' };
const input = { state:{floor:'unknown'}, questions:{ route:{type:'choice',instructions:'Choose one safe observation.',criteria} } };
const port = createCustomDecisionPort({settings});
let anonymousStatus = null;
if (settings.apiKeyEnv) {
  const anonymous = createCustomDecisionPort({settings:{...settings,apiKeyEnv:undefined},
    fetchImpl: async (url, init) => {
      const response = await fetch(url, init);
      anonymousStatus = response.status;
      return response;
    }});
  await anonymous.request(input).catch(() => {});
  if (![401,403].includes(anonymousStatus)) throw Error('Anonymous denial unconfirmed: HTTP ' + anonymousStatus);
}
const start = performance.now();
const {answers,model} = await port.request(input);
const elapsedMs = Math.round(performance.now()-start);
const {choice,confidence} = answers.route;
if (!Object.hasOwn(criteria,choice) || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)
  throw Error('Invalid choice or confidence');
console.log(JSON.stringify({protocol:settings.protocol ?? 'native',requested:settings.model,model,
  anonymousStatus,choice,confidence,elapsedMs,applied:false}));
