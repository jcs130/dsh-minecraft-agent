import { pathToFileURL } from 'node:url';
import { executeNativeToolCall } from '../../src/harness-bridge.mjs';

function optionalModule(resolveModule, name) {
  try { return resolveModule(name); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
}

/** Run a one-call test through the selected official Host's native tool pipeline. */
export async function mountFixtureToolExecution(ctx, resolveModule) {
  const native = optionalModule(resolveModule, '@deepseek-ai/dsh-tool-executor-native');
  const registry = native ? undefined : optionalModule(resolveModule, '@deepseek-ai/dsh-tool-registry-native');
  const entry = native ?? registry;
  const fiber = entry ? await ctx.plugin(await import(pathToFileURL(entry).href)).await() : undefined;

  return {
    dispose: async () => { await fiber?.dispose(); },
    names(scope) {
      const registry = ctx.tools;
      return (typeof registry.schemas === 'function' ? registry.schemas(scope) : registry.getAll(scope)).map(tool => tool.name);
    },
    execute: input => executeNativeToolCall(ctx.tools, input),
  };
}
