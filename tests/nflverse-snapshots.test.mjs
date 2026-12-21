import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import ts from 'typescript';
import {deriveNflverseRows,createNflverseSnapshots,parseWeeklyPlayers,parseSeasonTeams} from '../app/lib/nflverse-snapshots.ts';
const csv='player_id,player_display_name,team,season,season_type,week,passing_yards,passing_tds,rushing_yards,rushing_tds,receiving_yards,receiving_tds,def_tackles_solo,def_tackle_assists,def_sacks,def_interceptions\np1,"Player, One",KC,2026,REG,1,100,1,20,0,0,0,1,2,0.5,1\np1,"Player, One",KC,2026,REG,2,200,2,30,1,0,0,2,3,1,0\np2,Two,KC,2026,REG,2,0,0,0,0,40,1,0,0,0,0\np3,Old,KC,2025,REG,1,999,0,0,0,0,0,0,0,0,0';
const compile=s=>`data:text/javascript;base64,${Buffer.from(ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64')}`;
const teamProjection=compile(await readFile(new URL('../app/lib/nfl-weekly-team-stats.ts',import.meta.url),'utf8'));
const seasonProjection=compile((await readFile(new URL('../app/lib/nfl-season-team-stats.ts',import.meta.url),'utf8')).replace("'./nfl-weekly-team-stats'",JSON.stringify(teamProjection)));
test('shared downloads/profile parses, concurrent work, expiry and upstream failures',async()=>{let clock=0,calls=0,parses=0,fail=false;const load=createNflverseSnapshots(async()=>{calls++;if(fail)return new Response('',{status:503});return new Response(csv)},()=>clock);const parser=s=>{parses++;return parseWeeklyPlayers(s)};const [a,b]=await Promise.all([load('player','weekly',parser),load('player','weekly',parser)]);assert.equal(calls,1);assert.equal(parses,1);assert.strictEqual(a.rows,b.rows);await load('player','weekly',parser);assert.equal(calls,1);await load('player','performance',parser);assert.equal(calls,1);assert.equal(parses,2);clock=300000;fail=true;assert.equal((await load('player','weekly',parser)).status,503);assert.equal((await load('player','weekly',parser)).status,503);assert.equal(calls,3);fail=false;await load('player','weekly',parser);assert.equal(calls,4);assert.equal(parses,3);});
test('network errors and parser errors recover without poisoning pending work',async()=>{let calls=0;const load=createNflverseSnapshots(async()=>{if(++calls===1)throw Error('network');return new Response(csv)});await assert.rejects(load('player','weekly',parseWeeklyPlayers),/network/);await assert.rejects(load('player','weekly',()=>{throw Error('parser')}),/parser/);assert.equal((await load('player','weekly',parseWeeklyPlayers)).rows.length,3);assert.equal(calls,2);});
test('player parity and retained NFL team snapshots avoid player-derived team totals',async()=>{
 const oldFetch=globalThis.fetch;let downloads=0;
 globalThis.fetch=async url=>String(url).includes('espn')?new Response('',{status:503}):(downloads++,new Response(String(url).includes('stats_team')?'team,passing_yards\\nKC,300':csv));
 const key='__snapshotTest'+Date.now();globalThis[key]=createNflverseSnapshots((...args)=>fetch(...args));
  const liveStub='data:text/javascript,'+encodeURIComponent('export const loadNflLiveStats=async()=>null;export const loadNflLiveSource=async()=>null;');
 try{
  let playerSource=await readFile(new URL('../app/api/nfl/stats/route.ts',import.meta.url),'utf8');
  playerSource=playerSource.replace('from \"../live-stats\"','from '+JSON.stringify(liveStub)).replace(\"from '../live-stats'\",'from '+JSON.stringify(liveStub))
   .replace(/import \{[^\n]+\} from '\.\.\/\.\.\/\.\.\/lib\/nflverse-snapshots';/, 'import {deriveNflverseRows,parseWeeklyPlayers,parseSeasonTeams} from '+JSON.stringify(new URL('../app/lib/nflverse-snapshots.ts',import.meta.url).href)+';const loadNflverseSnapshot=globalThis['+JSON.stringify(key)+'];')
   .replace('import { NextResponse } from "next/server";','const NextResponse={json:Response.json};');
  const playerRoute=await import(compile(playerSource));
  const oldPlayer=await readFile(new URL('./fixtures/nfl-player-before.txt',import.meta.url),'utf8');
  const oldSource=oldPlayer.replace('import { NextResponse } from "next/server";','const NextResponse={json:Response.json};').replace('import { loadLiveNflStats } from "../live-stats";','const loadLiveNflStats=async()=>null;');
  const oldRoute=await import(compile(oldSource));
  for(const query of ['mode=weekly&week=1','mode=weekly&week=2','mode=weekly&week=99','mode=season','']){
   const request=new Request('https://test/?'+query);
   assert.deepEqual(await(await playerRoute.GET(request)).json(),await(await oldRoute.GET(request)).json());
  }

  const history=JSON.parse(await readFile(new URL('../app/lib/nfl-team-history-2026.json',import.meta.url),'utf8'));
  const retainedSource=(await readFile(new URL('../app/lib/retained-team-stats.ts',import.meta.url),'utf8'))
   .replace("import history from './nfl-team-history-2026.json';",'const history = '+JSON.stringify(history)+';')
   .replace("import { teamNumber } from './nfl-weekly-team-stats';",'import { teamNumber } from '+JSON.stringify(teamProjection)+';');
  const retainedProjection=compile(retainedSource);
  let teamSource=await readFile(new URL('../app/api/nfl/team-stats/route.ts',import.meta.url),'utf8');
  teamSource=teamSource.replace('from \"../live-stats\"','from '+JSON.stringify(liveStub)).replace(\"from '../live-stats'\",'from '+JSON.stringify(liveStub))
   .replace('import { projectWeeklyTeams } from "../../../lib/nfl-weekly-team-stats";','import { projectWeeklyTeams } from '+JSON.stringify(teamProjection)+';')
   .replace('import { retainedNflTeams } from "../../../lib/retained-team-stats";','import { retainedNflTeams } from '+JSON.stringify(retainedProjection)+';')
   .replace('import { NextResponse } from "next/server";','const NextResponse={json:Response.json};');
  const teamRoute=await import(compile(teamSource));
  downloads=0;
  for(const week of [1,2]){
   const response=await teamRoute.GET(new Request('https://test/?mode=weekly&week='+week));
   assert.equal(response.status,200);const body=await response.json();
   assert.equal(body.week,week);assert.ok(body.stats.length>0);
   assert.ok(body.stats.every(row=>row.team_stat_source==='espn-team-boxscore'&&typeof row.total_yards==='number'));
  }
  const seasonResponse=await teamRoute.GET(new Request('https://test/?mode=season'));
  assert.equal(seasonResponse.status,200);const season=await seasonResponse.json();
  assert.equal(season.throughWeek,6);assert.ok(season.stats.length>0);
  assert.ok(season.stats.every(row=>row.aaw_season_verified==='1'&&row.team_stat_source==='espn-team-boxscore-season'));
  assert.match(season.coverage,/through Week 6/);
  const unavailable=await teamRoute.GET(new Request('https://test/?mode=weekly&week=99'));
  assert.equal(unavailable.status,503);assert.match((await unavailable.json()).error,/Weeks 1–6 remain available/);
  assert.equal(downloads,0,'retained team snapshots must not download player or team CSVs');
 }finally{globalThis.fetch=oldFetch;delete globalThis[key];}
});
test('weekly legacy player live ESPN path is invoked per request and never cached as nflverse data',async()=>{const key='__liveNfl'+Date.now();let calls=0;globalThis[key]={load:createNflverseSnapshots(async()=>new Response(csv)),live:async()=>({week:2,players:[{passing_yards:++calls}],teams:[{passing_yards:++calls}]})};try{for(const kind of ['stats']){let source=await readFile(new URL('../app/api/nfl/'+kind+'/route.ts',import.meta.url),'utf8');source=source.replace('\"../../../lib/nfl-season-team-stats\"',JSON.stringify(seasonProjection)).replace('import { projectWeeklyTeams, unavailableTeam, weeklyTeamCode } from "../../../lib/nfl-weekly-team-stats";',`import { projectWeeklyTeams, unavailableTeam, weeklyTeamCode } from ${JSON.stringify(teamProjection)};`).replace('import { loadNflLiveSource } from "../live-stats";','const loadNflLiveSource=async()=>null;').replace(/import \{[^\n]+\} from '\.\.\/\.\.\/\.\.\/lib\/nflverse-snapshots';/,`import {deriveNflverseRows,parseWeeklyPlayers,parseSeasonTeams} from ${JSON.stringify(new URL('../app/lib/nflverse-snapshots.ts',import.meta.url).href)};const loadNflverseSnapshot=globalThis[${JSON.stringify(key)}].load;`).replace('import { NextResponse } from "next/server";','const NextResponse={json:Response.json};').replace('import { loadLiveNflStats } from "../live-stats";',`const loadLiveNflStats=globalThis[${JSON.stringify(key)}].live;`);const route=await import(compile(source));const a=await(await route.GET(new Request('https://test/?week=2'))).json();const b=await(await route.GET(new Request('https://test/?week=2'))).json();assert.notDeepEqual(a.stats,b.stats);assert.equal(a.week,2);}}finally{delete globalThis[key]}});

test('identity register revalidation reuses parsed pairs, preserves first observation and handles corrections',async()=>{
 let clock=1000,downloads=0,parses=0,corrected=false;
 const load=createNflverseSnapshots(async(url,options)=>{downloads++;if(downloads>1){assert.equal(options.headers['If-None-Match'],'"v1"');if(!corrected)return new Response(null,{status:304});}return new Response(corrected?'new':'old',{headers:{etag:corrected?'"v2"':'"v1"'}});},()=>clock);
 const parser=text=>{parses++;return [{value:text}];};
 const first=await load('identity','stats-v2',parser);clock+=300000;
 const unchanged=await load('identity','stats-v2',parser);assert.strictEqual(first.rows,unchanged.rows);assert.equal(parses,1);assert.equal(unchanged.firstObservedAt,1000);assert.equal(unchanged.observedAt,301000);
 clock+=300000;corrected=true;const correction=await load('identity','stats-v2',parser);assert.equal(correction.rows[0].value,'new');assert.equal(parses,2);assert.equal(correction.firstObservedAt,clock);
});
