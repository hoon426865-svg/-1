import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fixture as nodeFixture} from '../helpers.mjs';
import {fixture,applySql} from './helpers.mjs';
const fingerprint=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
async function portableDump(db){
  const schema=(await db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,rowid").all()).results;
  const sql=schema.filter(r=>r.type!=='trigger').map(r=>r.sql+';');
  for(const table of schema.filter(r=>r.type==='table')){
    for(const row of (await db.prepare(`SELECT * FROM "${table.name}"`).all()).results){
      const quote=value=>value===null?'NULL':typeof value==='number'?String(value):"'"+value.replaceAll("'","''")+"'";
      sql.push(`INSERT INTO "${table.name}" (${Object.keys(row).map(c=>'"'+c+'"').join(',')}) VALUES(${Object.values(row).map(quote).join(',')});`);
    }
  }
  sql.push(...schema.filter(r=>r.type==='trigger').map(r=>r.sql+';'));
  return {schema,sql:sql.join('\n')+'\n'};
}

test('SQLite → D1: 원본 보존·WAL 최신 기록·모든 계정/업무/이력 내용 일치·세션 제외·덮어쓰기 거부',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'onwork-d1-migration-')),source=join(directory,'source.sqlite'),bundle=join(directory,'bundle');
  const old=nodeFixture(source),f=await fixture({empty:true});
  try{
    const e=old.client(),a=old.client();await e.login('001');await a.login('ADMIN');
    assert.equal((await e.call('/api/attendance',{action:'in'})).status,200);
    assert.equal((await e.call('/api/production',{taskId:'t1',good:7,bad:1,requestKey:old.key()})).status,200);
    const request=(await e.call('/api/work-requests',{type:'annual',startDate:'2026-10-01',endDate:'2026-10-01',allDay:true,reason:"자료 보존 '; 테스트"})).data;
    await a.call('/api/admin/work-requests/decision',{id:request.id,version:request.version,action:'approved',comment:'확인'});
    const post=async(path,body)=>{const r=await a.call('/api/operations/'+path,{...body,requestKey:old.key()});assert.equal(r.status,200);return r.data;};
    const item=await post('items',{drawing:'GC9-AS-9001',name:'합성 조립품',model:'TEST',kind:'assembly',unit:'EA',active:true,version:0,reason:'이전 검사'});
    const delivery=await post('quality/deliveries',{itemId:item.id,lotCode:'MIGRATE-AS',customer:'합성 납품처',quantity:10,reason:'이전 검사'});
    await post('quality/deliveries/inspect',{id:delivery.id,version:1,stage:'shipping',sample:2,failed:0,decision:'pass',criteria:'합성 기준',measurements:'이상 없음',criteriaConfirmed:true,reason:'이전 검사'});
    await post('quality/deliveries/complete',{id:delivery.id,version:2,deliveryConfirmed:true,reason:'합성 납품 확인'});
    await post('items',{drawing:'GC9-AS-9001',name:'합성 조립품',model:'TEST',kind:'assembly',unit:'EA',active:true,version:1,checklist:[{id:'visual',label:'합성 외관',criterion:'합성 기준',type:'check'}],reason:'체크표 이전 검사'});
    assert.equal((await e.call('/api/operations/drafts',{expectedOwnerId:'ue1',kind:'work-request',action:'save',version:0,fields:{type:'annual',reason:'미완성 신청 내용'}})).status,200);
    assert.equal((await a.call('/api/operations/drafts',{expectedOwnerId:'admin',kind:'as-delivery',action:'save',version:0,fields:{drawing:'GC9-AS-9001',quantity:'10'}})).status,200);
    assert.equal((await a.call('/api/operations/drafts',{expectedOwnerId:'admin',kind:'as-delivery',action:'delete',version:1})).status,200);
    const noticeBody={expectedOwnerId:'admin',title:'합성 공지',body:"첫 줄 '\n두 번째 줄",important:true,status:'published',startsOn:'2026-09-28',endsOn:'',version:0,reason:'합성 공지 이전'};
    const published=await post('notices',noticeBody);
    await post('notices',{...noticeBody,title:'합성 게시 전 공지',important:false,status:'draft',startsOn:'2027-01-01',endsOn:'2027-01-31'});
    const archived=await post('notices',{...noticeBody,title:'합성 보관 공지'});
    await post('notices',{...noticeBody,id:archived.id,version:archived.version,title:'합성 보관 공지',status:'archived',reason:'공지 상태 이전 검사'});
    assert.ok(statSync(source+'-wal').size>0,'Source must have committed WAL rows');
    const before=[fingerprint(source),fingerprint(source+'-wal')];
    execFileSync('python3',['scripts/export-sqlite-d1.py','--source',source,'--out',bundle]);
    assert.deepEqual([fingerprint(source),fingerprint(source+'-wal')],before);
    assert.throws(()=>execFileSync('python3',['scripts/export-sqlite-d1.py','--source',source,'--out',bundle],{stdio:'pipe'}));
    await applySql(f.db,join(bundle,'import.sql'));
    for(const table of ['ops_items','ops_deliveries','ops_delivery_inspections','form_drafts','notices'])assert.deepEqual((await f.db.prepare('SELECT * FROM '+table+' ORDER BY '+(table==='form_drafts'?'user_id,kind':'id')).all()).results.map(r=>({...r})),old.db.prepare('SELECT * FROM '+table+' ORDER BY '+(table==='form_drafts'?'user_id,kind':'id')).all().map(r=>({...r})));
    const client=f.client();assert.equal((await client.login('001',old.password)).status,200);
    assert.equal((await client.call('/api/state')).data.production[0].good,7);
    assert.equal((await client.call('/api/work-requests')).data[0].status,'approved');
    assert.equal((await client.call('/api/work-requests/history?id='+request.id)).data.length,2);
    assert.deepEqual((await client.call('/api/operations/notices')).data.rows.map(row=>row.id),[published.id]);
    // Verification runs before serving traffic: remove test-created sessions only.
    await f.db.prepare('DELETE FROM sessions').run();
    await f.db.prepare('DELETE FROM login_limits').run();
    // A portable dump restores data before installing capture/audit triggers.
    const {schema,sql}=await portableDump(f.db);
    const dump=join(directory,'d1-export.sql'),verified=join(directory,'verified.sql');writeFileSync(dump,sql);
    execFileSync('python3',['scripts/verify-d1-import.py','--manifest',join(bundle,'manifest.json'),'--d1-export',dump,'--out',verified]);
    assert.match(readFileSync(verified,'utf8'),/verified=1/);
    assert.equal((await f.db.prepare('SELECT verified FROM worker_import WHERE id=1').first()).verified,0);
    await applySql(f.db,verified);assert.equal((await f.db.prepare('SELECT verified FROM worker_import WHERE id=1').first()).verified,1);
    await assert.rejects(applySql(f.db,join(bundle,'import.sql')));
    // Missing or ineffective required revision triggers fail even if an extra
    // trigger preserves the historical total count.
    for(const table of ['form_drafts','notices']){
      const required=schema.find(r=>r.name==='revision_'+table+'_update').sql;
      for(const [name,modified] of [
        ['missing',sql.replace(required+';','')+'\nCREATE TRIGGER revision_extra AFTER UPDATE ON '+table+' BEGIN SELECT 1; END;\n'],
        ['altered',sql.replace(required,required.replace('revision+1','revision+0'))],
      ]){
        writeFileSync(dump,modified);
        assert.throws(()=>execFileSync('python3',['scripts/verify-d1-import.py','--manifest',join(bundle,'manifest.json'),'--d1-export',dump,'--out',join(directory,table+'-'+name+'.sql')],{stdio:'pipe'}),/revision triggers missing or altered/);
      }
    }
    // A damaged content hash, even with identical row counts, must fail.
    writeFileSync(dump,sql.replace("'조립'","'변조된 이름'"));
    assert.throws(()=>execFileSync('python3',['scripts/verify-d1-import.py','--manifest',join(bundle,'manifest.json'),'--d1-export',dump,'--out',join(directory,'bad.sql')],{stdio:'pipe'}));
    assert.equal(old.db.prepare('SELECT good FROM production').get().good,7);
  }finally{await f.close();old.db.close();rmSync(directory,{recursive:true,force:true});}
});

test('구형 품목 열 → 최신 D1: 빈 체크표 기본값만 추가하며 구버전 보고서도 내용 검증한다',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'onwork-d1-older-columns-')),source=join(directory,'source.sqlite'),bundle=join(directory,'bundle');
  const old=nodeFixture(source),f=await fixture({empty:true});
  try{
    old.db.exec("INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES('older-item','GC9-PR-9999','합성 이전 품목','TEST','part','EA','','','',''); ALTER TABLE ops_items DROP COLUMN checklist; DROP TABLE form_drafts; DROP TABLE notices;");
    execFileSync('python3',['scripts/export-sqlite-d1.py','--source',source,'--out',bundle]);
    await applySql(f.db,join(bundle,'import.sql'));
    assert.equal((await f.db.prepare("SELECT checklist FROM ops_items WHERE id='older-item'").first()).checklist,'[]');
    const dump=join(directory,'d1-export.sql'),manifest=join(bundle,'manifest.json');
    writeFileSync(dump,(await portableDump(f.db)).sql);
    execFileSync('python3',['scripts/verify-d1-import.py','--manifest',manifest,'--d1-export',dump,'--out',join(directory,'verified.sql')]);
    const legacy=JSON.parse(readFileSync(manifest,'utf8'));delete legacy.table_columns;legacy.format=1;
    const oldManifest=join(directory,'legacy-manifest.json');writeFileSync(oldManifest,JSON.stringify(legacy));
    execFileSync('python3',['scripts/verify-d1-import.py','--manifest',oldManifest,'--d1-export',dump,'--out',join(directory,'legacy-verified.sql')]);
    await f.db.prepare("UPDATE ops_items SET checklist='[{}]' WHERE id='older-item'").run();
    writeFileSync(dump,(await portableDump(f.db)).sql);
    assert.throws(()=>execFileSync('python3',['scripts/verify-d1-import.py','--manifest',manifest,'--d1-export',dump,'--out',join(directory,'extra-values.sql')],{stdio:'pipe'}),/Unexpected target-only column data/);
    await f.db.prepare("UPDATE ops_items SET checklist='[]' WHERE id='older-item'").run();
    await f.db.prepare("INSERT INTO form_drafts(user_id,kind,fields_json,version,updated_at,expires_at) VALUES('ue1','work-request','{}',1,'2026-12-01T00:00:00Z',9999999999999)").run();
    writeFileSync(dump,(await portableDump(f.db)).sql);
    assert.throws(()=>execFileSync('python3',['scripts/verify-d1-import.py','--manifest',manifest,'--d1-export',dump,'--out',join(directory,'extra-drafts.sql')],{stdio:'pipe'}),/drafts absent from the source/);
    await f.db.prepare('DELETE FROM form_drafts').run();
    await f.db.prepare("INSERT INTO notices(id,title,body,important,status,starts_on,ends_on,created_by,updated_by,created_at,updated_at) VALUES('unexpected-notice','합성 추가 공지','원본에 없는 자료',0,'draft','2026-12-09','','admin','admin','2026-12-09T01:00:00Z','2026-12-09T01:00:00Z')").run();
    writeFileSync(dump,(await portableDump(f.db)).sql);
    assert.throws(()=>execFileSync('python3',['scripts/verify-d1-import.py','--manifest',manifest,'--d1-export',dump,'--out',join(directory,'extra-notices.sql')],{stdio:'pipe'}),/notices absent from the source/);
  }finally{await f.close();old.db.close();rmSync(directory,{recursive:true,force:true});}
});
