import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,applySql} from './helpers.mjs';
import {begin} from '../../worker/d1.mjs';
import {formDrafts} from '../../worker/form-drafts.mjs';

const user={id:'ue1',role:'employee'},kind='material-receipt',permissions={materials:true};
const url=new URL('https://onwork.test/api/operations/drafts?kind='+kind);
const body=(version,quantity)=>({kind,expectedOwnerId:'ue1',action:'save',version,fields:{drawing:'SYNTH-PR-01',quantity}});
const stamp='2026-12-01T00:00:00.000Z';

test('D1 임시 저장 동시 쓰기는 전체 트랜잭션 충돌을 검출하고 다른 계정 조회는 분리한다',async()=>{
  const f=await fixture();try{
    if(!await f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='form_drafts'").first())await applySql(f.db,'migrations/0011_form_drafts.sql');
    const first=await begin(f.db),second=await begin(f.db);
    await formDrafts(f.db,first,user,url,'POST',body(0,'10'),stamp,permissions);
    await formDrafts(f.db,second,user,url,'POST',body(0,'20'),stamp,permissions);
    await first.commit();
    await assert.rejects(second.commit(),error=>error.status===409);
    const tx=await begin(f.db),current=await formDrafts(f.db,tx,user,url,'GET',{},stamp,permissions);
    assert.equal(current.version,1);assert.equal(current.draft.fields.quantity,'10');
    const other=await formDrafts(f.db,tx,{id:'ue2',role:'employee'},url,'GET',{},stamp,permissions);
    assert.deepEqual(other,{ownerId:'ue2',kind,version:0,draft:null});
    await assert.rejects(formDrafts(f.db,tx,{id:'ue2',role:'employee'},url,'POST',{kind,expectedOwnerId:'ue1',action:'delete',version:0},stamp,permissions),error=>error.status===403);
    assert.equal((await formDrafts(f.db,tx,user,url,'GET',{},stamp,permissions)).version,1);
    await assert.rejects(formDrafts(f.db,tx,user,url,'GET',{},stamp,{}),error=>error.status===403);
    const deleted=await formDrafts(f.db,tx,user,url,'POST',{kind,expectedOwnerId:'ue1',action:'delete',version:1},stamp,permissions);
    await tx.commit();assert.equal(deleted.version,2);assert.equal(deleted.draft,null);
    const stale=await begin(f.db);
    await assert.rejects(formDrafts(f.db,stale,user,url,'POST',body(0,'30'),stamp,permissions),error=>error.status===409);
    assert.equal((await f.db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
  }finally{await f.close();}
});
