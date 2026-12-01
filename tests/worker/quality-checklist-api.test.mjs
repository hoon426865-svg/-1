import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.mjs';
import {qualityChecklistApiScenario} from '../quality-checklist-api-scenario.mjs';

test('D1 검사 양식의 관리자 권한·결과 검증·개정 충돌과 검사 시점 근거를 보존한다',async()=>{
  const f=await fixture();
  try{
    await qualityChecklistApiScenario(f);
    assert.equal((await f.db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
  }finally{await f.close();}
});
