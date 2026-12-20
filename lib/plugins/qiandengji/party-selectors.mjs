import {partySelectors} from '../qiandengji-access.mjs'
import {partyQueries} from './party.mjs'

// The internal state machine calls the guild lookup 'party.status'. Never
// expose it under that ID. Upstream owns the public roster ID and its parser.
export function combinePartyQueries(definitions,identity,session) {
  const selectors=partySelectors(definitions)
  if(!selectors)return definitions
  const [guild,plan,roster]=partyQueries(identity,session)
  const extra=[{...guild,id:selectors.invitation},plan]
  if(selectors.roster===roster.id)return [...definitions,...extra,roster]
  const stock=definitions.map(d=>{
    if(d.id!==selectors.roster||!session)return d
    let correlate=false
    return {...d,
      // Only the named query may change our pending roster correlation.
      commandRoute:false,
      command(args){
        const value=d.command(args)
        correlate=!!value&&session.beginRead('party.roster',args,identity())
        return value
      },
      matchReply(text,args,username){
        const reply=d.matchReply(text,args,username)
        if(!reply?.ok)return reply
        const self=identity()
        if(reply.data?.selfUuid===self?.uuid&&reply.data.inParty===false)
          session.revokeMembership(self)
        else if(correlate)roster.matchReply(text,args,username)
        correlate=false
        // Preserve the pack's complete typed response and truncation rules.
        return reply
      }}
  })
  return [...stock,...extra]
}

export const publicQuery=(name,ids)=>name==='party.status'?ids.invitation:name==='party.roster'?ids.roster:name
export async function readPartyQuery(input,ids,call){
  const query=publicQuery(input.query,ids)
  const result=await call({...input,query})
  if(query===input.query||result?.data?.query!==query)return result
  // Translate only for internal correlation. Never rewrite the stored receipt.
  return {...result,data:{...result.data,query:input.query}}
}
