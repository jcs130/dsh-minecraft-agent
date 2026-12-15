import { mkdir, copyFile } from 'node:fs/promises';
import { build } from 'esbuild';
await mkdir('lib/plugins/qiandengji', {recursive:true});
for (const file of ['party.mjs','party-reply.mjs','party-world.mjs','party-engine.mjs','party-context.mjs','party-selectors.mjs','invite-check.mjs','cooperation.mjs','companion-surface.mjs','LICENSE.cooperation'])
  await copyFile('src/qiandengji/' + file, 'lib/plugins/qiandengji/' + file);
await mkdir('lib/plugins/local-voice', { recursive: true });
for (const file of ['local-http.mjs', 'pcm.mjs', 'producer.mjs'])
  await copyFile('src/local-voice/' + file, 'lib/plugins/local-voice/' + file);
await build({
  entryPoints: ['src/llm-qwen-local.ts'], outfile: 'lib/plugins/llm-qwen-local.mjs',
  bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24',
});
await copyFile('src/managed-minecraft.mjs', 'lib/plugins/managed-minecraft.mjs');
await copyFile('src/play-defaults.mjs', 'lib/plugins/play-defaults.mjs');
await copyFile('src/harness-plan-review.mjs','lib/plugins/harness-plan-review.mjs');
await copyFile('src/harness-decision-review.mjs','lib/plugins/harness-decision-review.mjs');
await copyFile('src/native-mcp-outcome.mjs','lib/plugins/native-mcp-outcome.mjs');
await copyFile('src/harness-permission-recovery.mjs','lib/plugins/harness-permission-recovery.mjs');
for (const name of ['mc-harness', 'harness-bridge', 'harness-panel', 'harness-lifecycle', 'harness-goal', 'harness-autonomy', 'harness-vision', 'harness-reflection', 'harness-improvement', 'harness-method-progress', 'harness-practice', 'harness-recovery', 'harness-managed-goals', 'harness-system1', 'plugin-updater', 'managed-core', 'self-improvement-plugin', 'harness-compaction', 'harness-context', 'harness-handoff', 'harness-budget', 'event-condenser-fallback', 'harness2', 'dsh-compat', 'dsh-native-streams', 'qiandengji-access', 'quick-setup','profile-settings','character-cards','harness-composition']) await copyFile(`src/${name}.mjs`, `lib/plugins/${name}.mjs`);
await build({entryPoints:['src/client.tsx'],bundle:true,format:'cjs',platform:'browser',target:'es2020',jsx:'automatic',
  outfile:'lib/client.js',external:['react','react/jsx-runtime'],define:{'process.env.NODE_ENV':JSON.stringify('production')},
  banner:{js:'window.__ModuleLoader__.load({id:"@jcs130/dsh-minecraft-agent",factory:(require)=>{var module={exports:{}};var exports=module.exports;'},
  footer:{js:'return module.exports;}});'}});
console.log('Built Minecraft host adapter and DSH native panel. Shared core owns body and visualization.');
