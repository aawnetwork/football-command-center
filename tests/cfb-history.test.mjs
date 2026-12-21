import test from 'node:test';import assert from 'node:assert/strict';
import {seasonHighEligible,loadCfbPreviousHighs} from '../app/lib/cfb-history.ts';
const stat={playerId:101,gameId:2,category:'passing',stat:'YDS',value:200};
const fact={player_id:'101',game_id:'2',team_id:'10',season:2026,week:2,season_type:'regular',category:'passing',previous_high:100,complete:true,reason:null,revision:1,captured_at:new Date().toISOString(),source:'CFBD'};
test('Completed new high is displayed; ties, first appearances and uncertain history are withheld',()=>{assert.equal(seasonHighEligible(stat,[fact],true,'10'),true);for(const [s,f,done,team] of [[{...stat,value:100},[fact],true,'10'],[stat,[{...fact,complete:false,previous_high:null,reason:'first'}],true,'10'],[stat,[fact],false,'10'],[stat,[fact],true,'wrong'],[stat,[fact,fact],true,'10'],[{...stat,stat:'TD'},[fact],true,'10']])assert.equal(seasonHighEligible(s,f,done,team),false);});
test('Hub reader accepts validated CFBD/ESPN provenance and compact UTC capture timestamps',async()=>{
 const prior={...process.env},original=globalThis.fetch;
 try {
  process.env.SUPABASE_URL='https://example.invalid';process.env.SUPABASE_POLL_READ_KEY='sb_publishable_test';
  const observed={...fact,source:'Validated CFBD and corroborated ESPN observations',captured_at:'20261128T140436Z'};
  globalThis.fetch=async()=>({ok:true,json:async()=>({version:8,records:[observed]})});
  assert.deepEqual(await loadCfbPreviousHighs(['2']),[observed]);
  globalThis.fetch=async()=>({ok:true,json:async()=>({version:8,records:[{...observed,source:'unverified source'}]})});
  assert.deepEqual(await loadCfbPreviousHighs(['2']),[]);
  globalThis.fetch=async()=>({ok:true,json:async()=>({version:8,records:[{...observed,captured_at:'20261328T140436Z'}]})});
  assert.deepEqual(await loadCfbPreviousHighs(['2']),[]);
 } finally {process.env=prior;globalThis.fetch=original;}
});
test('Hub reader fails closed and refuses privileged keys or unrelated fields',async()=>{const prior={...process.env},original=globalThis.fetch;try{process.env.SUPABASE_URL='https://example.invalid';process.env.SUPABASE_POLL_READ_KEY='sb_publishable_test';globalThis.fetch=async()=>Response.json({version:1,records:[fact]});assert.deepEqual(await loadCfbPreviousHighs(['2']),[fact]);globalThis.fetch=async()=>Response.json({version:1,records:[{...fact,private_history:'no'}]});assert.deepEqual(await loadCfbPreviousHighs(['2']),[]);globalThis.fetch=async()=>{throw Error('unavailable')};assert.deepEqual(await loadCfbPreviousHighs(['2']),[]);process.env.SUPABASE_POLL_READ_KEY='sb_secret_never-use';globalThis.fetch=async()=>{throw Error('must not call')};assert.deepEqual(await loadCfbPreviousHighs(['2']),[]);}finally{process.env=prior;globalThis.fetch=original;}});
