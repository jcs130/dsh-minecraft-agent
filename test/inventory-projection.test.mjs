import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInventoryReceipt } from '../src/harness-bridge.mjs';

function value(){
  const occupied=Array.from({length:36},(_,i)=>i+9).filter(w=>w!==28&&w!==36).map(w=>({
    windowSlot:w, inventorySlot:w>=36?w-36:w,
    name:w===44||w===18?'rotten_flesh':'stone', count:w===44?64:w===18?7:1, displayName:null,
    lore:['details retained only in the original receipt'.repeat(2)], enchantments:[]}));
  return {structuredContent:{failed:false,control:{requestId:'original'},data:{
    protocol:'agent-mc/inventory-slots/v1', scope:'self', slotSpace:'player-window',
    range:[9,44],filter:null,freeSlots:2,emptyWindowSlots:[28,36],occupied}}};
}
test('all slots including hotbar stay visible in a dense model index and SDK read_text keeps the original',()=>{
  const original=value(),before=structuredClone(original);
  for(const name of ['mc_bag','mymc_bag']){
    let archive;
    const blocks=renderInventoryReceipt(name,original,{budgetChars:3000,save:x=>{archive=x;return 'opaque'}});
    const page=JSON.parse(blocks[0].text);
    assert.ok(blocks[0].text.length<3000);
    assert.equal(page.data.rows.length,34);
    assert.deepEqual(page.data.rows.filter(x=>x[2]==='rotten_flesh'),[[18,18,'rotten_flesh',7],[44,8,'rotten_flesh',64]]);
    assert.equal(page.projection.detailsOmitted,true);
    assert.equal(page.control.requestId,'original');
    assert.deepEqual(page.next_safe_read,{tool:name.replace('_bag','_read_text'),arguments:{handle:'opaque',offset:0}});
    assert.deepEqual(JSON.parse(archive),before.structuredContent);
    assert.deepEqual(original,before);
  }
});
test('tiny budgets show real capacity with a read handle, never a half-list',()=>{
  const page=JSON.parse(renderInventoryReceipt('mc_bag',value(),{budgetChars:500,save:()=> 'h'})[0].text);
  assert.equal(page.projection.indexOmitted,true);
  assert.equal(page.projection.total,34);
  assert.equal(page.data.freeSlots,2);
  assert.equal(page.data.rows,undefined);
  assert.equal(page.next_safe_read.arguments.handle,'h');
});
test('unsupported, external, ambiguous and filtered views preserve the existing rendering',()=>{
  for (const edit of [d=>d.filter='stone',d=>d.scope='other',d=>d.occupied.pop(),d=>d.occupied[0].windowSlot=10,
      d=>d.emptyWindowSlots[1]=26,d=>d.occupied[0].inventorySlot=20,d=>d.occupied[1].count=-1]){
    const v=value();edit(v.structuredContent.data);
    let saved=false;
    assert.equal(renderInventoryReceipt('mc_bag',v,{save:()=>saved=true}),null);
    assert.equal(saved,false);
  }
  const v=value();assert.equal(renderInventoryReceipt('mc_bag',v),null);
  assert.equal(renderInventoryReceipt('mc_bag',v,{save:()=>{throw Error('archive unavailable')}}),null);
  assert.equal(renderInventoryReceipt('mc_do',v,{save:()=> 'unused'}),null);
  v.structuredContent.failed=true;
  assert.equal(renderInventoryReceipt('mc_bag',v,{save:()=> 'unused'}),null);
});
