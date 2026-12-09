import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers.mjs';
import {noticesScenario} from '../notices-scenario.mjs';
import {begin} from '../../worker/d1.mjs';
import {notices} from '../../worker/notices.mjs';

test('D1 공지: 권한·게시 기간·버전·재시도·작성 이력·직원 공개와 페이지 범위',async()=>{
  const f=await fixture();try{await noticesScenario(f);assert.equal((await f.db.prepare('PRAGMA foreign_key_check').all()).results.length,0);}finally{await f.close();}
});

test('D1 공지 감사 실패는 본문·요청 키를 원자적으로 취소한다',async()=>{
  const f=await fixture();try{
    const admin=f.client();await admin.login('ADMIN');
    await f.db.prepare("CREATE TRIGGER fail_notice_audit BEFORE INSERT ON audit WHEN NEW.action='operations_notices' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END").run();
    const body={title:'합성 원자성 공지',body:'합성 본문',important:false,status:'draft',startsOn:'2026-12-09',endsOn:'',version:0,expectedOwnerId:'admin',reason:'합성 실패 검증',requestKey:randomUUID()};
    assert.equal((await admin.call('/api/operations/notices',body)).status,503);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM notices').first()).n,0);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM ops_requests WHERE request_key=?').bind(body.requestKey).first()).n,0);
    await f.db.prepare('DROP TRIGGER fail_notice_audit').run();
    const saved=await admin.call('/api/operations/notices',body);assert.equal(saved.status,200);
    assert.deepEqual((await admin.call('/api/operations/notices',body)).data,saved.data);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM notices').first()).n,1);
  }finally{await f.close();}
});

test('D1 공지 동시 수정은 한 번만 반영하고 충돌 요청의 감사·요청 키를 남기지 않는다',async()=>{
  const f=await fixture();try{
    const user={id:'admin',login:'ADMIN',role:'admin'},url=new URL('https://onwork-preview.test.workers.dev/api/operations/notices'),stamp='2026-12-09T00:00:00.000Z';
    const body={title:'합성 동시 공지',body:'합성 본문',important:false,status:'draft',startsOn:'2026-12-09',endsOn:'',version:0,expectedOwnerId:user.id,reason:'합성 동시 수정 검증',requestKey:randomUUID()};
    const initial=await begin(f.db),saved=await notices(f.db,initial,user,url,'POST',body,stamp);await initial.commit();
    const first=await begin(f.db),second=await begin(f.db);
    const winning={...body,id:saved.id,version:1,title:'먼저 저장된 수정',requestKey:randomUUID()};
    const losing={...winning,title:'충돌한 수정',requestKey:randomUUID()};
    await notices(f.db,first,user,url,'POST',winning,stamp);await notices(f.db,second,user,url,'POST',losing,stamp);
    await first.commit();await assert.rejects(second.commit(),error=>error.status===409);
    const record=await f.db.prepare('SELECT * FROM notices WHERE id=?').bind(saved.id).first();
    assert.equal(record.title,winning.title);assert.equal(record.version,2);
    assert.equal((await f.db.prepare("SELECT count(*) n FROM audit WHERE action='operations_notices'").first()).n,2);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM ops_requests').first()).n,2);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM ops_requests WHERE request_key=?').bind(losing.requestKey).first()).n,0);
    assert.equal((await f.db.prepare('SELECT count(*) n FROM worker_guard').first()).n,0);
  }finally{await f.close();}
});
