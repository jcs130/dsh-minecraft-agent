import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function renderSetup(state, onAction) {
  let entry, cursor = 0, values = [undefined, '', 0, state, false, undefined];
  const jsx = (type, props) => ({ type, props });
  const react = { useEffect() {}, useState(initial) {
    const index = cursor++;
    if (index >= values.length) values[index] = typeof initial === 'function' ? initial() : initial;
    return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next; }];
  } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    URL, window: { __ModuleLoader__: { load(value) { entry = value.factory(name => name === 'react' ? react : { jsx, jsxs: jsx }); } } },
  });
  const entries = [];
  entry.apply({ sessions: {}, slots: { inject(_name, fn) { fn(); }, register(options, view) { entries.push({ options, view }); }, registerFactory() {} } });
  const dashboard = entries.find(e => e.options.name === 'main').view({});
  const component = dashboard.props.children.type;
  values = []; cursor = 0;
  const render = () => { cursor = 0; return component({ state, onAction }); };
  return { render };
}
const flatten = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(flatten)
  : [tree, ...flatten(tree.props?.children)];
const text = tree => Array.isArray(tree) ? tree.map(text).join('') : tree && typeof tree === 'object' ? text(tree.props?.children) : String(tree ?? '');
const state = { phase: 'configured', fields: { address: 'example.test:25565', username: 'DemoAgent', goal: '自主生存', hasSession: true, dshPreset: '' }, model: { provider: 'fixture', model: 'fixture' } };
test('fresh panel previews both server goals and changes to bounded only for a custom task',async()=>{
  const calls=[],ui=renderSetup({phase:'unconfigured',model:state.model},async (kind,value)=>calls.push({kind,value}));
  const enter=(placeholder,value)=>flatten(ui.render()).find(n=>n.props?.placeholder===placeholder).props.onChange({target:{value}});
  enter('mc.example.com:25565','example.invalid');
  enter('游戏账号，与角色显示名分开','Demo');
  assert.match(text(ui.render()),/末影龙/);
  enter('mc.example.com:25565','micro.kangqiang.site:25702');
  assert.match(text(ui.render()),/RPG 成长/);assert.doesNotMatch(text(ui.render()),/末影龙/);
  const toggle=()=>flatten(flatten(ui.render()).find(n=>n.type==='label'&&text(n).startsWith('持续自主运行'))).find(n=>n.type==='input');
  assert.equal(toggle().props.checked,true);
  flatten(ui.render()).find(n=>n.type==='textarea').props.onChange({target:{value:'观察出生点'}});
  assert.equal(toggle().props.checked,false);
  await flatten(ui.render()).find(n=>n.type==='button'&&text(n)==='仅保存配置').props.onClick();
  assert.equal(calls[0].value.goal,'观察出生点');assert.equal(calls[0].value.goalMode,'custom');
  assert.equal(calls[0].value.autonomousWake,false);
});

test('shipped configuration offers session reset without changing a preset and sends an owner save, never a connect', async () => {
  const calls = [], ui = renderSetup(state, async (kind, config) => { calls.push({ kind, config }); return { fields: { ...state.fields, hasSession: false } }; });
  const reset = flatten(ui.render()).find(node => node.type === 'button' && text(node) === '重置会话并保存配置');
  assert.ok(reset); assert.equal(reset.props.type, 'button'); assert.equal(reset.props.disabled, false);
  await reset.props.onClick();
  assert.equal(calls.length, 0, 'reset must be confirmed before saving');
  await flatten(ui.render()).find(node => node.type === 'button' && text(node) === '确认新建并保存').props.onClick();
  assert.equal(calls.length, 1); assert.equal(calls[0].kind, 'save'); assert.equal(calls[0].config.newSession, true);
  assert.equal(calls[0].config.goal, '自主生存'); assert.equal(calls[0].config.dshPreset, '');
  assert.match(text(ui.render()), /新会话已准备/);
});

test('standalone new-session checkbox reaches normal save and is cleared after success', async () => {
  const calls = [], ui = renderSetup(state, async (kind, config) => { calls.push({ kind, config }); return { fields: state.fields }; });
  const checkbox = flatten(ui.render()).find(node => node.type === 'label' && /新建会话/.test(text(node)));
  assert.ok(checkbox);
  flatten(checkbox).find(node => node.type === 'input').props.onChange({ target: { type: 'checkbox', checked: true } });
  const save = flatten(ui.render()).find(node => node.type === 'button' && text(node) === '仅保存配置'); await save.props.onClick();
  assert.equal(calls[0].config.newSession, true);
  const updated = flatten(ui.render()).find(node => node.type === 'label' && /新建会话/.test(text(node)));
  assert.equal(flatten(updated).find(node => node.type === 'input').props.checked, false);
});

test('a live body must be stopped before resetting its session', () => {
  const ui = renderSetup({ ...state, phase: 'enabled' }, () => assert.fail('Read-only rendering cannot request a reset'));
  const tree = ui.render();
  assert.equal(flatten(tree).find(node => node.type === 'fieldset').props.disabled, true);
  assert.equal(flatten(tree).find(node => node.type === 'button' && text(node) === '重置会话并保存配置').props.disabled, true);
  assert.ok(flatten(tree).find(node => node.type === 'button' && text(node) === '停止并修改配置'));
});

test('the assembled setup offers one opt-in on the ordinary connect form with the same account and session', async () => {
  const calls = [];
  const ui = renderSetup({ ...state, managedGoalsAvailable: true }, async (kind, config) => {
    calls.push({ kind, config });
    return { fields: { ...state.fields, managedGoals: config.managedGoals } };
  });
  const initial = flatten(ui.render());
  const label = initial.find(node => node.type === 'label' && text(node).startsWith('启用托管任务'));
  assert.ok(label);
  assert.match(text(label), /DSH 默认模型/);
  const toggle = flatten(label).find(node => node.type === 'input');
  assert.equal(toggle.props.disabled, false);
  assert.equal(toggle.props.checked, false);
  toggle.props.onChange({ target: { type: 'checkbox', checked: true } });
  flatten(ui.render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'configure');
  assert.equal(calls[0].config.managedGoals, true);
  assert.equal(calls[0].config.address, state.fields.address);
  assert.equal(calls[0].config.username, state.fields.username);
  assert.equal(calls[0].config.newSession, false);
});

test('the unbundled setup explains availability and allows switching an existing opt-in off', async () => {
  const option = ui => flatten(ui.render()).find(node => node.type === 'label' && text(node).startsWith('启用托管任务'));
  const unavailable = renderSetup({ ...state, managedGoalsAvailable: false }, () => assert.fail('Rendering must not call setup'));
  const warning = option(unavailable);
  assert.match(text(warning), /包含托管核心/);
  assert.equal(flatten(warning).find(node => node.type === 'input').props.disabled, true);
  const calls = [];
  const previouslyEnabled = renderSetup({ ...state, managedGoalsAvailable: false, fields: { ...state.fields, managedGoals: true } },
    async (kind, config) => { calls.push({ kind, config }); });
  const toggle = flatten(option(previouslyEnabled)).find(node => node.type === 'input');
  assert.equal(toggle.props.checked, true);
  assert.equal(toggle.props.disabled, false);
  toggle.props.onChange({ target: { type: 'checkbox', checked: false } });
  await flatten(previouslyEnabled.render()).find(node => node.type === 'button' && text(node) === '仅保存配置').props.onClick();
  assert.equal(calls[0].kind, 'save');
  assert.equal(calls[0].config.managedGoals, false);
});

test('an identity switch submits explicit edits and lets the destination load its saved preferences', async () => {
  const calls = [];
  const ui = renderSetup({ ...state, managedGoalsAvailable: true, fields: {
    ...state.fields, name: 'Alpha', dshPreset: 'alpha-tools', personality: 'alpha persona', version: '1.21.1', managedGoals: true,
  } }, async (kind, config) => { calls.push({ kind, config }); });
  const tree = flatten(ui.render());
  tree.find(node => node.type === 'input' && node.props.placeholder === 'mc.example.com:25565')
    .props.onChange({ target: { value: 'beta.example.test:25565' } });
  tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'Go to the new base' } });
  const save = flatten(ui.render()).find(node => node.type === 'button' && text(node) === '仅保存配置');
  await save.props.onClick();
  assert.equal(calls[0].kind, 'save');
  assert.deepEqual(Object.keys(calls[0].config).sort(), ['address', 'auth', 'goal', 'username']);
  assert.equal(calls[0].config.address, 'beta.example.test:25565');
  assert.equal(calls[0].config.goal, 'Go to the new base');
});

test('shipped plugin settings check the saved external index without a model or connect request',async()=>{
  const calls=[],ui=renderSetup({...state,model:null,fields:{...state.fields,minedojoIndexFile:'D:/datasets/minedojo/wiki.sqlite'}},async(kind,args)=>{
    calls.push({kind,args});return{status:'ready',index:{pages:22,chunks:570}};
  });
  flatten(ui.render()).find(node=>node.type==='button'&&text(node)==='DSH 插件').props.onClick();
  const tree=ui.render();assert.match(text(tree),/CPU 词元向量是词面相似度/);
  const check=flatten(tree).find(node=>node.type==='button'&&text(node)==='检查已保存的索引');assert.equal(check.props.disabled,false);
  await check.props.onClick();assert.equal(calls.length,1);assert.equal(calls[0].kind,'knowledge');assert.equal(calls[0].args.action,'help');
  assert.match(text(ui.render()),/22 页，570 个片段/);
});

const element = (ui,tag,title) => {
  const result=flatten(ui.render()).find(node=>node.type===tag&&text(node)===title);
  assert.ok(result,title);
  return result.props;
};
const click=(ui,title)=>element(ui,'button',title).onClick();
const byPlaceholder=(ui,value)=>flatten(ui.render()).find(node=>node.props?.placeholder===value).props;
const input=value=>({target:{value}});

test('a saved profile connects as-is once, but changing the form starts exactly the edited configuration', async()=>{
  const calls=[];
  const ui=renderSetup(state,async(kind,config)=>{calls.push({kind,config});});
  const start=element(ui,'button','开始游戏');
  await Promise.all([start.onClick(),start.onClick()]);
  assert.deepEqual(calls,[{kind:'connect',config:undefined}]);
  flatten(ui.render()).find(node=>node.type==='textarea').props.onChange(input('探索海边'));
  await click(ui,'保存并开始游戏');
  assert.equal(calls.length,2);
  assert.equal(calls[1].kind,'configure');
  assert.equal(calls[1].config.goal,'探索海边');
});

test('changing account discards the outgoing password and goal, and offers explicit portable card reuse',async()=>{
  const calls=[];
  const card={id:'shared',name:'Willow',hasSkin:true};
  const ui=renderSetup({...state,fields:{...state.fields,name:card.name,characterId:card.id},characters:[card]},
    async(kind,config)=>{calls.push({kind,config});});
  flatten(ui.render()).find(n=>n.props?.type==='password').props.onChange(input('test-only'));
  byPlaceholder(ui,'mc.example.com:25565').onChange(input('elsewhere.example.test'));
  assert.equal(flatten(ui.render()).find(n=>n.type==='textarea').props.value,'');
  await click(ui,'沿用「Willow」的卡和记忆');
  await click(ui,'仅保存配置');
  assert.equal(calls.length,1);
  assert.deepEqual({...calls[0].config},{address:'elsewhere.example.test',auth:'offline',username:'DemoAgent',characterId:'shared',useLocalSkin:true});
});

test('changing the card of a legacy session clears its goal and opens a new session without copying its persona',async()=>{
  const calls=[];
  const card={id:'second',name:'Willow',hasSkin:false};
  const ui=renderSetup({...state,characters:[card],fields:{...state.fields,personality:'wrong persona',useLocalSkin:true}},
    async(kind,config)=>{calls.push({kind,config});});
  await click(ui,'角色卡与记忆');
  flatten(ui.render()).find(node=>node.props?.onSelect).props.onSelect(card);
  assert.match(text(ui.render()),/自动新建会话/);
  await click(ui,'仅保存配置');
  const {kind,config}=calls[0];
  assert.equal(kind,'save');
  assert.equal(config.characterId,card.id);
  assert.equal(config.newSession,true);
  assert.equal(config.goal,'');
  assert.equal(config.useLocalSkin,false);
  assert.equal('personality' in config,false);
});

test('ending from settings is explicit and can be cancelled without making a request',async()=>{
  const calls=[];
  const ui=renderSetup({...state,phase:'enabled'},async kind=>calls.push(kind));
  await click(ui,'停止并修改配置');
  await click(ui,'继续游玩');
  assert.deepEqual(calls,[]);
  await click(ui,'停止并修改配置');
  await click(ui,'确认结束');
  assert.deepEqual(calls,['stop']);
});

test('update check uses the selected channel, discards the previous offer, and installs the confirmed version only',async()=>{
  const calls=[];
  const update={channel:'prerelease',currentVersion:'1.0.0',updateAvailable:true,canAutoInstall:true,latest:{version:'2.0.0-rc.1'}};
  const ui=renderSetup({...state,update},async(kind,config)=>{
    calls.push({kind,...config});
    return {update:{...update,channel:'stable',latest:{version:'1.1.0'}}};
  });
  await click(ui,'版本更新 •');
  const select=flatten(ui.render()).find(n=>n.type==='select'&&n.props.value==='prerelease');
  select.props.onChange(input('stable'));
  assert.doesNotMatch(text(ui.render()),/2\.0\.0-rc/);
  assert.equal(flatten(ui.render()).some(n=>n.type==='button'&&text(n)==='安装更新'),false);
  await click(ui,'检查更新');
  await click(ui,'安装更新');
  assert.equal(calls.length,1);
  await click(ui,'确认安装 v1.1.0');
  assert.deepEqual(calls,[{kind:'update',op:'check',channel:'stable'},{kind:'update',op:'install',channel:'stable',version:'1.1.0'}]);
});

test('update installation is gated by active play, unsaved work and pending restart',async()=>{
  const update={channel:'prerelease',updateAvailable:true,canAutoInstall:true,latest:{version:'1.2.3'}};
  for(const active of [true,false]){
    const ui=renderSetup({...state,phase:active?'enabled':'configured',update},()=>assert.fail());
    if(!active)flatten(ui.render()).find(n=>n.type==='textarea').props.onChange(input('an edit'));
    await click(ui,'版本更新 •');
    assert.equal(element(ui,'button','安装更新').disabled,true);
    assert.equal(element(ui,'button','检查更新').disabled,false);
  }
  const pending=renderSetup({...state,update:{...update,restartRequired:true,installedVersion:'1.2.3',updateAvailable:false}},()=>assert.fail());
  assert.match(text(pending.render()),/完全退出并重启 DSH/);
  assert.equal(flatten(pending.render()).some(n=>n.type==='button'&&text(n)==='开始游戏'),false);
});
