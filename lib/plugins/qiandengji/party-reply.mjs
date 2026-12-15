// Native guild party chat is a distinct server channel. Never turn a public
// or private chat refusal into a party reply. Only an explicit host opt-in,
// a fresh native gather and an online two-player roster may expose this choice.
export const PARTY_CHAT='/mycli guild party chat'
export function replyPeers(config,selected){
  const a=config?.autonomy, names=a?.companions
  if(a?.partyReplies!==true||a.mode!=='continuous'||a.partyAssist===false||config.managedGoals||
     config.serverPack!=='qiandengji'||config.minecraft?.serverSafety?.publicChat===false||
     !['mymc_chat','mymc_query','mymc_command'].every(k=>selected.includes(k))||
     !Array.isArray(names)||!names.length||!names.every(n=>typeof n==='string'&&/^[A-Za-z0-9_]{3,16}$/.test(n)))return []
  return [...new Set(names)]
}
export function partyWords(text){
  if(typeof text!=='string'||text!==text.trim()||![...text].length||[...text].length>42)return false
  const plain=text.normalize('NFKC')
  return /^[\p{L}\p{N}][\p{L}\p{N} ,.!?、。…~～，！？‘’“”()（）-]*$/u.test(plain)&&
    !/(?:https?|www|token|密码|口令|验证码|凭据|密钥|私聊|账号|登录|api.?key|password|secret|[\w-]+\.[\w.-]{2,}|\d{5,}|(?:\d+\.){2})/iu.test(plain)
}
export function replyArgs(args){
  return args?.action==='run'&&args.command===PARTY_CHAT&&typeof args.partyPermit==='string'&&
    partyWords(args.partyText)&&Object.keys(args).every(k=>['action','command','partyText','partyPermit'].includes(k))
}
export function replyPrompt(p){
  if(!p?.gather?.confirmed||!p.partnerReady||!p.replyPermit)return
  return {tool:'mymc_command',action:'run',command:PARTY_CHAT,partyPermit:p.replyPermit,
    note:(p.separateWorlds?'本人和队长目前在不同世界，距离不可比。':'')+'当前双人队伍远距文字通道。自行决定是否同行、暂缓或拒绝。若暂缓或拒绝，可补充 partyText 用自己的一句短话说明真实原因，最多42字。不要复读、照抄命令或用附近聊天远喊。提交不证明送达，未知不重试。'}
}
