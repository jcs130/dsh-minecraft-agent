// DSH presentation only. The original client owns permissions, operation IDs,
// handlers and receipts. The World export also handles old census packets.
import {companionFields,companionTerminology,presentCensus} from './cooperation.mjs'

const old='mymc_maids', current='mymc_companions', guide='mymc_guide'
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const help=s=>typeof s==='string'?companionTerminology(s).replaceAll('女仆同伴','伙伴').replaceAll('女仆','伙伴'):s

// Only static guide labels. Keep resource identifiers (e.g. paths), UUIDs
// and protocol names unchanged.
const guideLabels=text=>text.replaceAll('mc_maids','mc_companions').replaceAll('maidId','companionId')
  .replace(/^maids：/gmu,'companions：').replaceAll('女仆同伴','伙伴').replaceAll('女仆','伙伴')

function legacyArgs(args){
  if(!object(args)||!Object.hasOwn(args,'companionId'))return args
  if(Object.hasOwn(args,'maidId'))throw Error('Only one companionId is accepted')
  const {companionId,...other}=args
  return {...other,maidId:companionId}
}
function declaration(tool) {
  if(tool.name===guide){
    const topics=tool.parameters?.properties?.topic?.enum
    if(!topics?.includes('maids'))return tool
    const parameters=structuredClone(tool.parameters)
    parameters.properties.topic.enum=[...new Set(topics.map(x=>x==='maids'?'companions':x))]
    return {...tool,parameters}
  }
  if(tool.name!==old)return tool
  const parameters=structuredClone(tool.parameters)
  const props=parameters.properties
  if(!props?.maidId||props.companionId)throw Error('Unknown companion schema in server pack')
  props.companionId=props.maidId
  delete props.maidId
  for(const p of Object.values(props))if(typeof p?.description==='string')p.description=help(p.description)
  if(parameters.required)parameters.required=parameters.required.map(x=>x==='maidId'?'companionId':x)
  const shown={...tool,name:current,description:help(tool.description),parameters}
  for(const key of ['readOnlyCall','workSubjects','handler']){
    if(typeof tool[key]==='function')shown[key]=(args,...rest)=>tool[key](legacyArgs(args),...rest)
  }
  return shown
}

function presentOperation(result){
  if(!object(result))return result
  const data=result.data, op=data?.maidOperation
  // Translate only the generated, correlated receipt footer. Quoted names,
  // user text, raw operation IDs and any unrecognized diagnostics stay intact.
  let text=result.text
  if(typeof text==='string'&&typeof op?.operationId==='string'&&op.operationId){
    const lines=text.split('\n'), i=lines.length-2
    if(i>=0&&lines[i]==='女仆 operationId='+op.operationId+' · '+op.status+'。' &&
       (!lines[i+1].includes('operationId:')||lines[i+1].includes('operationId:"'+op.operationId+'"'))){
      lines[i]='伙伴'+lines[i].slice(2)
      lines[i+1]=lines[i+1].replace('mc_maids {action:"receipt",maidId:',current+' {action:"receipt",companionId:')
      text=lines.join('\n')
    }
  }
  return {...result,...(text!==undefined?{text}:{}),...(data?{data:companionFields(data)}:{})}
}

function display(name,args,result){
  if(!object(result))return result
  if(name===current)return presentOperation(result)
  if(name===guide&&[undefined,'index','companions','maids'].includes(args?.topic)&&typeof result.text==='string')
    return {...result,text:guideLabels(result.text)}
  if((name==='mymc_query'||name==='mymc_query_receipt')&&object(result.data)){
    const d=result.data
    if(typeof result.text==='string'){
      const census=presentCensus(result.text,d)
      if(census)return {...result,...census}
    }
    const row=d.reply?.data
    if(d.phase==='replied'&&['party.invitation','party.roster','party.status'].includes(d.query)&&
        object(row?.companion)&&Object.hasOwn(row.companion,'maidId')){
      const companion=companionFields(row.companion)
      const data={...d,reply:{...d.reply,data:{...row,companion}}}
      return {...result,data}
    }
  }
  return result
}

// This facade is used only at the DSH MCP boundary. No change to an
// existing SDK instance, its private fields, its journal or other clients.
export function companionSurface(client){
  const names=new Set(client.tools().map(t=>t.name))
  if(!names.has(old))return client
  const native=names.has(current)
  const legacyTopics=client.tools().find(t=>t.name===guide)?.parameters?.properties?.topic?.enum
  const wire=(name,args)=>name===current?[old,legacyArgs(args)]
    :name===guide&&args?.topic==='companions'&&legacyTopics?.includes('maids')&&!legacyTopics.includes('companions')
      ?[name,{...args,topic:'maids'}]:[name,args]
  return new Proxy(client,{get(target,key){
    if(key==='tools')return native?()=>target.tools().filter(t=>t.name!==old):()=>target.tools().map(declaration)
    if(!native&&key==='inspectCall')return (name,args,...rest)=>target.inspectCall(...wire(name,args),...rest)
    if(!native&&key==='call')return async(name,args,...rest)=>{
      const reply=await target.call(...wire(name,args),...rest)
      return display(name,args,reply)
    }
    const v=Reflect.get(target,key,target)
    return typeof v==='function'?v.bind(target):v
  }})
}

// Honor saved filters across the rename without opting into an excluded tool.
export function companionFilters(config){
  if(![...config?.include??[],...config?.exclude??[]].includes(old))return config
  const normalize=xs=>[...new Set((xs??[]).map(x=>x===old?current:x))]
  const exclude=normalize(config.exclude)
  return {...config,exclude,include:normalize(config.include).filter(x=>x!==current||!exclude.includes(x))}
}
