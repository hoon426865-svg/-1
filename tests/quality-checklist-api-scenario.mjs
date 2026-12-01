import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Run the same requests against the real Node application and the Worker/D1
// application. All criteria, people and drawings here are synthetic test data.
export async function qualityChecklistApiScenario(f){
  const admin=f.client(),quality=f.client(),materials=f.client();
  for(const [client,login] of [[admin,'ADMIN'],[quality,'001'],[materials,'002']])assert.equal((await client.login(login)).status,200);
  const post=(client,path,body)=>client.call('/api/operations/'+path,{requestKey:randomUUID(),...body});
  const ok=async promise=>{const response=await promise;assert.equal(response.status,200,JSON.stringify(response.data));return response.data;};
  const first=async(sql,...args)=>{const statement=f.db.prepare(sql);return statement.bind?statement.bind(...args).first():statement.get(...args);};
  const count=async(table,column,id)=>(await first(`SELECT count(*) n FROM ${table}${column?' WHERE '+column+'=?':''}`,...(column?[id]:[]))).n;
  const get=(client,path)=>ok(client.call('/api/operations/'+path));
  for(const [userId,permissions] of [['ue1',{materials:false,quality:true}],['ue2',{materials:true,quality:false}]])await ok(post(admin,'access',{userId,production_review:false,...permissions,version:0,reason:'합성 검사 권한 분리'}));
  const template=[
    {id:'length',label:'길이',criterion:'합성 승인 치수 9.5~10.5',type:'measurement',unit:'mm',min:9.5,max:10.5},
    {id:'appearance',label:'외관',criterion:'합성 외관 기준',type:'check'},
  ];
  const results=[{id:'length',value:10},{id:'appearance',result:'pass'}];
  const base={name:'합성 검사 양식 품목',model:'TEST',kind:'part',unit:'EA',supplier:'합성 공급자',source:'TEST-CP-REV1',criteria:'합성 관리자 확인 기준',warnings:'실제 회사 기준이 아님',active:true,version:0,reason:'합성 검사 양식 등록'};
  for(const client of [quality,materials])assert.equal((await post(client,'items',{...base,drawing:'GC9-PR-9500',checklist:template})).status,403);
  assert.equal(await count('ops_items'),0);
  assert.equal((await post(admin,'items',{...base,drawing:'GC9-PR-9500',checklist:[{...template[0],min:11,max:10}]})).status,400);
  assert.equal(await count('ops_items'),0);

  for(const family of ['PR','AS']){
    const drawing=`GC9-${family}-9501`,item=await ok(post(admin,'items',{...base,drawing,checklist:template}));
    assert.equal(item.version,1);
    let product=await first('SELECT * FROM ops_items WHERE id=?',item.id);
    assert.deepEqual(JSON.parse(product.checklist),template);assert.equal(product.source,base.source);
    for(const client of [quality,materials])assert.equal((await post(client,'items',{...base,drawing,version:1,checklist:[]})).status,403);
    assert.deepEqual(JSON.parse((await first('SELECT * FROM ops_items WHERE id=?',item.id)).checklist),template);
    const asDelivery=family==='AS',parentTable=asDelivery?'ops_deliveries':'ops_lots',inspectionTable=asDelivery?'ops_delivery_inspections':'ops_inspections',parentColumn=asDelivery?'delivery_id':'lot_id';
    const route=asDelivery?'quality/deliveries/inspect':'quality/inspect',listRoute=asDelivery?'quality/deliveries':'quality';
    const registered=await ok(post(asDelivery?quality:materials,asDelivery?'quality/deliveries':'materials/receive',{
      itemId:item.id,drawing,lotCode:`CHECKLIST-${family}`,quantity:10,reason:'합성 검사 준비',...(asDelivery?{customer:'합성 납품처',dueDate:''}:{supplier:'합성 공급자'}),
    }));
    const listed=(await get(quality,listRoute)).rows.find(row=>row.id===registered.id);
    assert.equal(listed.item_version,1);assert.deepEqual(JSON.parse(listed.checklist),template);
    const body={id:registered.id,version:1,itemVersion:1,stage:asDelivery?'shipping':'incoming',sample:2,failed:0,decision:'pass',criteria:base.criteria,criteriaConfirmed:true,measurements:'이 문장은 구조화 결과를 덮어쓰면 안 됨',checklistResults:results,reason:'합성 실제 결과 입력'};
    const reject=async(change,status=400)=>{
      const requestKey=randomUUID(),response=await post(quality,route,{...body,...change,requestKey});
      assert.equal(response.status,status,JSON.stringify(response.data));
      assert.equal(await count(inspectionTable,parentColumn,registered.id),0);
      assert.equal((await first(`SELECT * FROM ${parentTable} WHERE id=?`,registered.id)).version,1);
      assert.equal(await count('ops_requests','request_key',requestKey),0);
      return response;
    };
    await reject({checklistResults:undefined});
    await reject({itemVersion:undefined},409);
    await reject({checklistResults:results.slice(0,1)});
    await reject({checklistResults:[results[0],{id:'different',result:'pass'}]});
    await reject({checklistResults:[results[0],results[0]]});
    await reject({checklistResults:[{id:'length',value:'10'},results[1]]});
    await reject({checklistResults:[{id:'length',value:12},results[1]]});
    await reject({checklistResults:[results[0],{id:'appearance',result:'fail'}]});
    const failedZero=await reject({decision:'fail',failed:0,checklistResults:[{id:'length',value:12},results[1]]});
    assert.match(failedZero.data.error,/불합격 수량/);
    assert.equal((await post(materials,route,body)).status,403);

    // Updating criteria invalidates an already opened inspection even when LOT
    // version and checklist IDs stay the same.
    const revised=template.map(entry=>entry.id==='length'?{...entry,criterion:'합성 개정 기준 9.5~10.5'}:{...entry});
    await ok(post(admin,'items',{...base,drawing,version:1,criteria:'합성 개정 기준',checklist:revised}));
    const stale=await reject({},409);assert.match(stale.data.error,/기준이 변경/);
    const saved=await ok(post(quality,route,{...body,itemVersion:2,criteria:'합성 개정 기준'}));
    const row=await first(`SELECT * FROM ${inspectionTable} WHERE id=?`,saved.id),snapshot=JSON.parse(row.item_snapshot);
    assert.equal(row.measurements,'길이: 10 mm · 기준 충족\n외관: 기준 충족');
    assert.equal(row.criteria,'합성 개정 기준');assert.equal(row.actor_id,'ue1');
    assert.equal(snapshot.id,item.id);assert.equal(snapshot.version,2);assert.equal(snapshot.source,'TEST-CP-REV1');
    assert.deepEqual(JSON.parse(snapshot.checklist),revised);
    assert.deepEqual(snapshot.checklistResults,[{...revised[0],value:10,result:'pass'},{...revised[1],result:'pass'}]);
    const audit=await first('SELECT * FROM audit WHERE target_id=? AND action=?',saved.id,'operations_'+route.replaceAll('/','_'));
    assert.equal(JSON.parse(audit.after_json).item_snapshot,row.item_snapshot);

    // Old clients that omit checklist must preserve it, and changing the current
    // source must never rewrite the previously saved evidence snapshot.
    await ok(post(admin,'items',{...base,drawing,version:2,name:'합성 품명 수정',criteria:'합성 개정 기준',source:'TEST-CP-REV2'}));
    product=await first('SELECT * FROM ops_items WHERE id=?',item.id);
    assert.equal(product.version,3);assert.equal(product.source,'TEST-CP-REV2');assert.deepEqual(JSON.parse(product.checklist),revised);
    assert.equal((await first(`SELECT * FROM ${inspectionTable} WHERE id=?`,saved.id)).item_snapshot,row.item_snapshot);
    assert.equal((await post(quality,route,{...body,version:2,itemVersion:2})).status,409);
    const fail=await ok(post(quality,route,{...body,version:2,itemVersion:3,decision:'fail',failed:1,checklistResults:[{id:'length',value:12},results[1]]}));
    const held=await first(`SELECT * FROM ${parentTable} WHERE id=?`,registered.id);
    assert.equal(held.status,'held');assert.equal(held.version,3);
    const failedSnapshot=JSON.parse((await first(`SELECT * FROM ${inspectionTable} WHERE id=?`,fail.id)).item_snapshot);
    assert.equal(failedSnapshot.checklistResults[0].result,'fail');assert.equal(failedSnapshot.source,'TEST-CP-REV2');

    // Explicit removal also invalidates a structured form; it cannot silently
    // fall back to unrelated free text from an old open page.
    await ok(post(admin,'items',{...base,drawing,version:3,checklist:[]}));
    for(const itemVersion of [3,4])assert.equal((await post(quality,route,{...body,version:3,itemVersion})).status,409);
    assert.equal(await count(inspectionTable,parentColumn,registered.id),2);
    const history=(await get(quality,listRoute+'/history')).rows.filter(entry=>entry[parentColumn]===registered.id);
    assert.equal(history.length,2);assert.ok(history.some(entry=>entry.item_snapshot===row.item_snapshot));
  }

  // Existing products without a checklist retain the free-text request and
  // inspection evidence format, without requiring an itemVersion field.
  const legacy=await ok(post(admin,'items',{...base,drawing:'GC9-PR-9502'}));
  assert.equal((await first('SELECT checklist FROM ops_items WHERE id=?',legacy.id)).checklist,'[]');
  const lot=await ok(post(materials,'materials/receive',{itemId:legacy.id,lotCode:'LEGACY-TEXT',supplier:'합성 공급자',quantity:3,reason:'기존 방식 검증'}));
  const saved=await ok(post(quality,'quality/inspect',{id:lot.id,version:1,stage:'incoming',sample:1,failed:0,decision:'pass',criteria:'기존 서술 기준',measurements:'기존 외관 확인 결과\n추가 실측 메모',criteriaConfirmed:true,reason:'기존 방식 검사'}));
  const row=await first('SELECT * FROM ops_inspections WHERE id=?',saved.id),snapshot=JSON.parse(row.item_snapshot);
  assert.equal(row.criteria,'기존 서술 기준');assert.equal(row.measurements,'기존 외관 확인 결과\n추가 실측 메모');
  assert.equal(snapshot.source,'TEST-CP-REV1');assert.equal(snapshot.checklistResults,undefined);
}
