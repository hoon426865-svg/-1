import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers.mjs';
import {noticesScenario} from './notices-scenario.mjs';
import {createHttpServer} from '../lib/http.mjs';

test('공지 관리: 관리자·본인 계정·CSRF·게시 기간·버전·재시도·이력과 직원 공개 범위',async()=>{
  const f=fixture();try{await noticesScenario(f);assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length,0);}finally{f.db.close();}
});

test('공지 게시 시작·종료는 한국 자정 경계를 포함하고 초안·보관 공지는 계속 숨긴다',async()=>{
  const f=fixture();try{
    f.setTime('2026-12-09T14:59:59.999Z');
    const admin=f.client(),employee=f.client();await admin.login('ADMIN');await employee.login('001');
    const create=async(title,startsOn,endsOn,status='published')=>{
      const r=await admin.call('/api/operations/notices',{title,body:'합성 경계 확인',important:false,status,startsOn,endsOn,version:0,expectedOwnerId:'admin',reason:'한국 날짜 경계 검증',requestKey:randomUUID()});
      assert.equal(r.status,200,JSON.stringify(r.data));return r.data.id;
    };
    const ending=await create('9일 종료','2026-12-09','2026-12-09'),starting=await create('10일 시작','2026-12-10','2026-12-10');
    await create('10일 초안','2026-12-10','','draft');await create('10일 보관','2026-12-10','','archived');
    const ids=async()=>{const r=await employee.call('/api/operations/notices');assert.equal(r.status,200);return r.data.rows.map(n=>n.id);};
    assert.deepEqual(await ids(),[ending]);f.setTime('2026-12-09T15:00:00.000Z');assert.deepEqual(await ids(),[starting]);
    f.setTime('2026-12-10T14:59:59.999Z');await employee.login('001');assert.deepEqual(await ids(),[starting]);
    f.setTime('2026-12-10T15:00:00.000Z');assert.deepEqual(await ids(),[]);
  }finally{f.db.close();}
});

test('공지 감사 저장 실패는 본문·요청 키를 함께 롤백하고 같은 요청을 다시 처리할 수 있다',async()=>{
  const f=fixture();try{
    const admin=f.client();await admin.login('ADMIN');
    const body={title:'합성 원자성 공지',body:'합성 본문',important:false,status:'draft',startsOn:'2026-12-09',endsOn:'',version:0,expectedOwnerId:'admin',reason:'합성 실패 검증',requestKey:randomUUID()};
    f.db.exec("CREATE TRIGGER fail_notice_audit BEFORE INSERT ON audit WHEN NEW.action='operations_notices' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
    assert.notEqual((await admin.call('/api/operations/notices',body)).status,200);
    assert.equal(f.db.prepare('SELECT count(*) n FROM notices').get().n,0);
    assert.equal(f.db.prepare('SELECT count(*) n FROM ops_requests WHERE request_key=?').get(body.requestKey).n,0);
    f.db.exec('DROP TRIGGER fail_notice_audit');
    const saved=await admin.call('/api/operations/notices',body);assert.equal(saved.status,200);
    assert.deepEqual((await admin.call('/api/operations/notices',body)).data,saved.data);
    assert.equal(f.db.prepare('SELECT count(*) n FROM notices').get().n,1);
  }finally{f.db.close();}
});

test('공지 상한과 보관은 기존 기록을 삭제하지 않는다',async()=>{
  const f=fixture();try{
    const admin=f.client();await admin.login('ADMIN');
    f.db.exec("WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<1000) INSERT INTO notices(id,title,body,status,starts_on,created_by,updated_by,created_at,updated_at) SELECT 'notice-'||n,'합성 공지','합성 내용','archived','2026-12-09','admin','admin','2026-12-09T00:00:00.000Z','2026-12-09T00:00:00.000Z' FROM numbers;");
    const body={title:'한도 확인',body:'합성 본문',important:false,status:'draft',startsOn:'2026-12-09',endsOn:'',version:0,expectedOwnerId:'admin',reason:'합성 한도 검증',requestKey:randomUUID()};
    assert.equal((await admin.call('/api/operations/notices',body)).status,409);
    assert.equal((await admin.call('/api/operations/notices',{...body,id:'notice-1',version:1,status:'published',requestKey:randomUUID()})).status,200);
    assert.equal(f.db.prepare('SELECT count(*) n FROM notices').get().n,1000);
  }finally{f.db.close();}
});

test('HTTP 스트리밍 한도는 공지 POST만 32KB이며 다른 요청은 16KB를 유지한다',async()=>{
  const server=createHttpServer(async request=>new Response(String((await request.arrayBuffer()).byteLength)),'http://127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  try{
    const origin=`http://127.0.0.1:${server.address().port}`;
    const send=async(path,size,method='POST')=>{
      const bytes=new Uint8Array(size).fill(32);
      const body=new ReadableStream({start(controller){controller.enqueue(bytes.slice(0,6000));controller.enqueue(bytes.slice(6000));controller.close();}});
      const response=await fetch(origin+path,{method,headers:{'content-type':'application/json'},body,duplex:'half'});
      const content=await response.text();return {status:response.status,content};
    };
    assert.deepEqual(await send('/api/operations/notices',32768),{status:200,content:'32768'});
    assert.equal((await send('/api/operations/notices',32769)).status,413);
    assert.deepEqual(await send('/api/origin-check',16384),{status:200,content:'16384'});
    for(const [path,method] of [['/api/origin-check','POST'],['/api/operations/notices/manage','POST'],['/api/operations/notices','PUT']])assert.equal((await send(path,16385,method)).status,413);
  }finally{
    const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await closed;
  }
});
