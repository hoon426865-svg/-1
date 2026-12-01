import test from 'node:test';
import {fixture} from './helpers.mjs';
import {operationsSearchScenario} from './operations-search-scenario.mjs';
test('전체 기록 검색·한국 날짜 경계·권한별 처리할 일 집계',async()=>{
  const f=fixture();try{await operationsSearchScenario(f);}finally{f.db.close();}
});
