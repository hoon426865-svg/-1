import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {formDrafts} from '../worker/form-drafts.mjs';

const employee=id=>({id,role:'employee'}),admin={id:'admin',role:'admin'};
function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES(\'one\'),(\'two\'),(\'admin\');');
  db.exec(readFileSync(new URL('../migrations/0011_form_drafts.sql',import.meta.url),'utf8').split('-- worker_revision exists only on D1.')[0]);
  const wrap=(sql,args=[])=>({bind:(...args)=>wrap(sql,args),first:()=>db.prepare(sql).get(...args)||null});
  let now='2026-12-01T00:00:00.000Z';
  const request=async(user,kind,body,permissions={})=>{
    const writes=[],tx={add:(sql,...args)=>writes.push([sql,args])};
    const result=await formDrafts({prepare:wrap},tx,user,new URL('https://onwork.test/api/operations/drafts?kind='+kind),body?'POST':'GET',body||{},now,permissions);
    db.exec('BEGIN');try{for(const [sql,args] of writes)db.prepare(sql).run(...args);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
    return result;
  };
  return {db,request,setTime:value=>{now=value;}};
}
const save=(kind,version,fields,expectedOwnerId='one')=>({kind,expectedOwnerId,action:'save',version,fields});
const del=(kind,version,expectedOwnerId='one')=>({kind,expectedOwnerId,action:'delete',version});
const status=code=>error=>error.status===code;

test('계정별 임시 저장: 재접속 조회·소유자 분리·업무 권한과 허용 입력만 보관',async()=>{
  const f=fixture(),kind='new-production';try{
    assert.deepEqual(await f.request(employee('one'),kind),{ownerId:'one',kind,version:0,draft:null});
    const first=await f.request(employee('one'),kind,save(kind,0,{drawing:'SYNTH-PR-01',lotCode:'합성-1',good:'12',bad:'0',note:'진행 중'}));
    assert.equal(first.ownerId,'one');assert.equal(first.version,1);assert.equal(first.draft.fields.good,'12');
    assert.deepEqual(await f.request(employee('two'),kind),{ownerId:'two',kind,version:0,draft:null});
    assert.deepEqual(await f.request(employee('one'),kind),first);
    await assert.rejects(f.request(employee('two'),kind,del(kind,0,'one')),status(403));
    await assert.rejects(f.request(employee('one'),kind,del(kind,1,'two')),status(403));
    assert.deepEqual(await f.request(employee('one'),kind),first);
    assert.deepEqual(await f.request(employee('two'),kind),{ownerId:'two',kind,version:0,draft:null});
    await assert.rejects(f.request(admin,kind,save(kind,0,{good:'1'})),status(403));
    await assert.rejects(f.request(employee('one'),'material-receipt'),status(403));
    const material=save('material-receipt',0,{supplier:'합성 업체',quantity:'',keepContext:'true'});
    assert.equal((await f.request(employee('one'),'material-receipt',material,{materials:true})).version,1);
    await assert.rejects(f.request(employee('one'),'material-receipt'),status(403));
    await assert.rejects(f.request(employee('one'),kind,save(kind,1,{requestKey:'do-not-store'})),status(400));
    await assert.rejects(f.request(employee('one'),kind,{...save(kind,1,{good:'1'}),userId:'two'}),status(400));
    await assert.rejects(f.request(employee('one'),kind,save(kind,1,{good:1})),status(400));
    await assert.rejects(f.request(employee('one'),kind,save(kind,1,{note:'x'.repeat(501)})),status(400));
    assert.equal((await f.request(employee('one'),kind)).version,1);
  }finally{f.db.close();}
});

test('임시 저장 CAS와 삭제 tombstone은 다른 탭 덮어쓰기·옛 요청 재생을 막는다',async()=>{
  const f=fixture(),kind='work-request',user=employee('one');try{
    await f.request(user,kind,save(kind,0,{type:'annual',reason:'합성 초안'}));
    await assert.rejects(f.request(user,kind,save(kind,0,{reason:'옛 화면'})),status(409));
    await assert.rejects(f.request(user,kind,del(kind,0)),status(409));
    assert.equal((await f.request(user,kind,del(kind,1))).version,2);
    assert.deepEqual(await f.request(user,kind),{ownerId:'one',kind,version:2,draft:null});
    await assert.rejects(f.request(user,kind,save(kind,0,{reason:'재생'})),status(409));
    await assert.rejects(f.request(user,kind,save(kind,1,{reason:'재생'})),status(409));
    assert.equal((await f.request(user,kind,save(kind,2,{allDay:'true',reason:'새 초안'}))).version,3);
    await assert.rejects(f.request(user,kind,del(kind,2)),status(409));
    assert.equal((await f.request(user,kind)).draft.fields.reason,'새 초안');
  }finally{f.db.close();}
});

test('7일 만료 내용은 반환하지 않고 다음 쓰기에 제거하며 계정 삭제 시 초안도 삭제한다',async()=>{
  const f=fixture(),kind='as-delivery',user=employee('one'),rights={quality:true,materials:true};try{
    const first=await f.request(user,kind,save(kind,0,{drawing:'SYNTH-AS-01',quantity:'3'}),rights);
    f.setTime('2026-12-07T23:59:59.999Z');assert.ok((await f.request(user,kind,undefined,rights)).draft);
    f.setTime('2026-12-08T00:00:00.000Z');assert.deepEqual(await f.request(user,kind,undefined,rights),{ownerId:'one',kind,version:first.version,draft:null});
    await f.request(user,'material-receipt',save('material-receipt',0,{drawing:'SYNTH-PR-02'}),rights);
    assert.equal(f.db.prepare('SELECT fields_json FROM form_drafts WHERE user_id=? AND kind=?').get(user.id,kind).fields_json,null);
    assert.equal((await f.request(user,kind,save(kind,1,{drawing:'SYNTH-AS-02'}),rights)).version,2);
    f.db.prepare('DELETE FROM users WHERE id=?').run(user.id);
    assert.equal(f.db.prepare('SELECT count(*) n FROM form_drafts').get().n,0);
  }finally{f.db.close();}
});

test('임시 저장 HTTP 경로는 로그인·CSRF·업무 권한을 검증하고 응답 소유자를 알려준다',async()=>{
  const {fixture:appFixture}=await import('./helpers.mjs');
  const f=appFixture(),kind='new-production';try{
    const anon=f.client();assert.equal((await anon.call('/api/operations/drafts?kind='+kind)).status,401);
    const one=f.client(),two=f.client(),adminClient=f.client();
    await one.login('001');await two.login('002');await adminClient.login('ADMIN');
    const first=await one.call('/api/operations/drafts',save(kind,0,{drawing:'SYNTH-PR-01',good:'1'},'ue1'));
    assert.equal(first.status,200);assert.equal(first.data.ownerId,'ue1');
    const other=await two.call('/api/operations/drafts?kind='+kind);
    assert.equal(other.status,200);assert.deepEqual(other.data,{ownerId:'ue2',kind,version:0,draft:null});
    assert.equal((await one.call('/api/operations/drafts?kind=material-receipt')).status,403);
    assert.equal((await adminClient.call('/api/operations/drafts?kind=work-request')).status,403);
    assert.equal((await one.call('/api/operations/drafts',del(kind,1,'ue1'),'POST',{'x-csrf-token':'wrong-token'})).status,403);
    assert.equal((await one.call('/api/operations/drafts?kind='+kind)).data.version,1);
    assert.equal((await two.call('/api/operations/drafts',del(kind,0,'ue1'))).status,403);
    assert.equal((await one.call('/api/operations/drafts',del(kind,1,'ue2'))).status,403);
    assert.equal((await one.call('/api/operations/drafts?kind='+kind)).data.version,1);
    assert.equal((await two.call('/api/operations/drafts?kind='+kind)).data.version,0);
  }finally{f.db.close();}
});
