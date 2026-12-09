import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {koreaNow} from '../public/domain.js';

// Shared HTTP scenarios run against Node SQLite and real Worker/D1. All text is synthetic.
export async function noticesScenario(f){
  const first=async(sql,...args)=>{const s=f.db.prepare(sql);return s.bind?s.bind(...args).first():s.get(...args);};
  const exec=async(sql,...args)=>{const s=f.db.prepare(sql);return s.bind?s.bind(...args).run():s.run(...args);};
  const admin=f.client(),employee=f.client(),anonymous=f.client();
  for(const route of ['notices','notices/manage'])assert.equal((await anonymous.call('/api/operations/'+route)).status,401);
  assert.equal((await admin.login('ADMIN')).status,200);assert.equal((await employee.login('001')).status,200);
  const rawGet=async(client,path='notices')=>{const r=await(client.raw||client.call)('/api/operations/'+path);assert.equal(r.status,200,JSON.stringify(r.data));return r.data;};
  const initial=await rawGet(employee),today=koreaNow(new Date(initial.asOf)).date;
  const shift=days=>new Date(Date.parse(today+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
  assert.deepEqual(initial.rows,[]);assert.equal(initial.ownerId,'ue1');assert.equal(initial.total,0);
  const base={title:'합성 공지',body:'합성 회사 안내\n직원에게 공개할 내용',important:false,status:'published',startsOn:today,endsOn:'',version:0,reason:'합성 공지 등록',expectedOwnerId:'admin'};
  const send=(client,change={},extra={})=>client.call('/api/operations/notices',{...base,requestKey:randomUUID(),...change},'POST',extra);
  const ok=async promise=>{const r=await promise;assert.equal(r.status,200,JSON.stringify(r.data));return r.data;};
  const count=async(table,where='',...args)=>(await first(`SELECT count(*) n FROM ${table}${where?' WHERE '+where:''}`,...args)).n;
  assert.equal((await employee.call('/api/operations/notices/manage')).status,403);
  assert.equal((await send(employee,{expectedOwnerId:'ue1'})).status,403);
  assert.equal((await send(admin,{expectedOwnerId:'ue1'})).status,403);
  assert.equal((await send(admin,{}, {'x-csrf-token':'wrong'})).status,403);
  assert.equal((await send(admin,{}, {origin:'https://other.invalid'})).status,403);
  for(const change of [{title:' '},{title:'x'.repeat(121)},{body:''},{body:'x'.repeat(5001)},{important:1},{status:'deleted'},{startsOn:'2026-02-30'},{startsOn:'1899-12-31'},{startsOn:'9999-01-01'},{endsOn:shift(-1)},{endsOn:'2026-13-01'},{reason:''},{version:-1},{version:undefined}]){
    const response=await send(admin,change);assert.equal(response.status,400,JSON.stringify({change,response}));
  }
  assert.equal(await count('notices'),0);assert.equal(await count('ops_requests'),0);assert.equal(await count('audit',"action='operations_notices'"),0);
  assert.equal((await send(admin,{id:'unknown',version:1})).status,404);
  assert.equal((await send(admin,{version:1})).status,409);

  const requestKey=randomUUID(),literal='<img src=x onerror=alert(1)>\n& <script>window.BAD=true</script>';
  const ordinary=await ok(send(admin,{title:'일반 합성 공지',body:literal,requestKey}));
  assert.deepEqual(ordinary,{ok:true,id:ordinary.id,version:1,ownerId:'admin'});
  assert.deepEqual(await ok(send(admin,{title:'일반 합성 공지',body:literal,requestKey})),ordinary);
  assert.equal(await count('notices'),1);assert.equal(await count('audit',"action='operations_notices'"),1);
  assert.equal((await send(admin,{title:'재시도 내용 바꿈',body:literal,requestKey})).status,409);
  assert.equal((await send(employee,{title:'일반 합성 공지',body:literal,requestKey,expectedOwnerId:'ue1'})).status,403);
  const important=await ok(send(admin,{title:'중요 합성 공지',important:true,startsOn:shift(-1),endsOn:today}));
  const draft=await ok(send(admin,{title:'숨긴 초안',status:'draft'}));
  await ok(send(admin,{title:'내일 게시',startsOn:shift(1),important:true}));
  await ok(send(admin,{title:'게시 종료',startsOn:shift(-2),endsOn:shift(-1),important:true}));
  await ok(send(admin,{title:'보관한 공지',status:'archived',important:true}));
  const active=await rawGet(employee);
  assert.deepEqual(active.rows.map(n=>n.id),[important.id,ordinary.id]);assert.equal(active.total,2);assert.equal(active.hasMore,false);
  assert.equal(active.rows[1].body,literal);assert.equal(active.rows[1].author_login,'ADMIN');assert.equal(active.rows[1].editor_login,'ADMIN');
  assert.equal((await rawGet(admin,'notices/manage')).total,6);
  assert.deepEqual((await rawGet(employee,'notices?manage=true&status=draft&ownerId=admin')).rows,active.rows,'extra query parameters cannot reveal unpublished records');
  for(const page of ['-1','NaN','1.2','100001'])assert.equal((await employee.call('/api/operations/notices?page='+page)).status,400);

  const published=await ok(send(admin,{id:draft.id,version:1,title:'초안 게시 완료'}));assert.equal(published.version,2);
  assert.equal((await rawGet(employee)).total,3);
  assert.equal((await send(admin,{id:draft.id,version:1,title:'오래된 편집'})).status,409);
  assert.equal((await first('SELECT title FROM notices WHERE id=?',draft.id)).title,'초안 게시 완료');
  const archive=await ok(send(admin,{id:draft.id,version:2,status:'archived',title:'초안 게시 완료'}));assert.equal(archive.version,3);
  assert.equal((await rawGet(employee)).total,2);
  const restored=await ok(send(admin,{id:draft.id,version:3,title:'다시 게시'}));assert.equal(restored.version,4);
  assert.equal((await rawGet(employee)).total,3);
  const evidence=await first("SELECT * FROM audit WHERE action='operations_notices' AND target_id=? AND after_json LIKE '%다시 게시%'",draft.id);
  assert.equal(JSON.parse(evidence.before_json).status,'archived');assert.equal(JSON.parse(evidence.after_json).version,4);assert.equal(evidence.actor_id,'admin');

  // A second admin preserves authorship, records the editor, and cannot submit
  // a form that still belongs to the first account after a shared-cookie switch.
  await exec("INSERT INTO users(id,login,password_hash,role,must_change) SELECT 'second-admin','ADMIN2',password_hash,'admin',0 FROM users WHERE id='admin'");
  const second=f.client();assert.equal((await second.login('ADMIN2')).status,200);
  assert.equal((await send(second,{id:ordinary.id,version:1})).status,403);
  const revised=await ok(send(second,{id:ordinary.id,version:1,title:'두 번째 관리자 수정',expectedOwnerId:'second-admin'}));
  const row=await first('SELECT * FROM notices WHERE id=?',ordinary.id);
  assert.equal(row.created_by,'admin');assert.equal(row.updated_by,'second-admin');assert.equal(row.version,revised.version);
  assert.equal((await send(admin,{id:ordinary.id,version:1})).status,409);
  const editAudit=await first("SELECT * FROM audit WHERE action='operations_notices' AND target_id=? AND actor_id='second-admin'",ordinary.id);
  assert.equal(JSON.parse(editAudit.before_json).body,literal);assert.equal(JSON.parse(editAudit.after_json).title,row.title);

  // Authorize before idempotency: a demoted account cannot replay its cached save.
  await exec("INSERT INTO employees(id,number,name,team,site_id) VALUES('notice-demotion','NOTICE-DEMOTION','합성 권한 변경','합성 팀','site-1')");
  await exec("UPDATE users SET role='employee',employee_id='notice-demotion' WHERE id='admin'");
  assert.equal((await send(admin,{title:'일반 합성 공지',body:literal,requestKey})).status,403);
  assert.equal((await admin.call('/api/operations/notices/manage')).status,403);
  await exec("UPDATE users SET role='admin',employee_id=NULL WHERE id='admin'");

  // Pagination filters the entire dataset and keeps important notices first.
  for(let i=0;i<51;i++)await exec("INSERT INTO notices(id,title,body,important,status,starts_on,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,0,'published',?,'admin','admin',?,?)",'page-'+String(i).padStart(3,'0'),'합성 페이지 '+i,'합성 본문',today,initial.asOf,initial.asOf);
  const firstPage=await rawGet(employee),nextPage=await rawGet(employee,'notices?page=1');
  assert.equal(firstPage.rows.length,50);assert.equal(firstPage.total,54);assert.equal(firstPage.hasMore,true);assert.equal(firstPage.rows[0].id,important.id);
  assert.equal(nextPage.rows.length,4);assert.equal(nextPage.total,54);assert.equal(nextPage.hasMore,false);
  assert.equal(new Set([...firstPage.rows,...nextPage.rows].map(n=>n.id)).size,54);
  assert.equal((await rawGet(employee,'notices?page=2')).rows.length,0);

  // Character limits must remain usable with Korean UTF-8 at every maximum.
  const korean={...base,title:'가'.repeat(120),body:'나'.repeat(5000),reason:'다'.repeat(500),status:'draft',requestKey:randomUUID()};
  assert.ok(Buffer.byteLength(JSON.stringify(korean))>16384);
  const maximum=await ok(send(admin,korean));
  const maximumRow=await first('SELECT title,body FROM notices WHERE id=?',maximum.id);
  assert.equal(maximumRow.title,korean.title);assert.equal(maximumRow.body,korean.body);
  assert.equal((await send(admin,{padding:'x'.repeat(32768)})).status,413);
  assert.equal((await admin.call('/api/origin-check',{padding:'x'.repeat(16384)})).status,413);
  assert.equal((await admin.call('/api/operations/notices/manage',{padding:'x'.repeat(16384)})).status,413);
  assert.equal((await admin.call('/api/operations/notices',{padding:'x'.repeat(16384)},'PUT')).status,413);
}
