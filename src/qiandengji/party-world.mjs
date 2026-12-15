import {MinecraftWorldProxy} from 'agent-mc-world/extension'
import {MymcWorld,mymcEngineConfig,bindServerProfile} from 'agent-mc-qiandengji'
import {declarations} from './party-engine.mjs'
export function createPartyWorld({cfg,dataDir,timezone,agentName,partyReplyPeers=[]}){
 const bound=bindServerProfile(cfg)
 if(bound.provider==='java-client'||bound.serverPack&&bound.serverPack!=='qiandengji')throw Error('Requires the explicit Qiandengji Mineflayer profile')
 const opts={cfg:bound,dataDir,timezone,botName:agentName??bound.username}
 const engine=new MinecraftWorldProxy({...opts,cfg:mymcEngineConfig(bound),
   extension:{module:new URL('./party-engine.mjs',import.meta.url).href,tools:declarations,config:{partyReplyPeers}}})
 const world=new MymcWorld(opts,engine)
 // .110 disables its own startup integrity checks for injected proxies. Require
 // those same checks and refuse other versions without the expected capability.
 if(!Object.hasOwn(world,'requireProtectSupport')||world.requireProtectSupport!==false)throw Error('Unknown server pack preflight contract')
 world.requireProtectSupport=true
 if(world.requireProtectSupport!==true)throw Error('Server pack integrity check unavailable')
 return world
}
