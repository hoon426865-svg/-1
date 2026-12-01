import assert from 'node:assert/strict';

export async function operationsSearchScenario(f){
  const exec=async(sql,...args)=>{const stmt=f.db.prepare(sql);return typeof stmt.bind==='function'?stmt.bind(...args).run():stmt.run(...args);};
  const admin=f.client(),employee=f.client(),reviewer=f.client();
  for(const [client,login] of [[admin,'ADMIN'],[employee,'001'],[reviewer,'002']])assert.equal((await client.login(login)).status,200);
  const get=async(client,path)=>{const r=await client.call('/api/operations/'+path);assert.equal(r.status,200,JSON.stringify(r.data));return r.data;};
  const query=(path,params)=>path+'?'+new URLSearchParams(params);
  for(const [id,drawing,name,kind] of [['item','GC1-PR-9001','검색용 부품','part'],['special','GC1-PR-9002','예전 특수 품목','part'],['assembly','GC1-AS-9001','합성 조립품','assembly']]){
    await exec('INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES(?,?,?,?,?,?,?,?,?,?)',id,drawing,name,'TEST',kind,'EA','','','','');
  }
  const lot=async(id,item,code,stamp,status='pending',balance=10)=>exec('INSERT INTO ops_lots(id,item_id,code,supplier,origin,received,balance,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',id,item,code,'합성 공급자','receipt',10,balance,status,'admin',stamp);
  for(let i=0;i<55;i++)await lot('fill-'+i,'item','FILL-'+String(i).padStart(3,'0'),'2026-12-02T00:00:00.000Z');
  await lot('old','special','OLD-SEARCH','2025-01-01T00:00:00.000Z','held');
  await lot('percent','special','literal%lot','2025-01-01T00:00:00.000Z');
  await lot('underscore','special','literal_lot','2025-01-01T00:00:00.000Z');
  await lot('slash','special','slash\\lot','2025-01-01T00:00:00.000Z');
  for(const [id,stamp] of [['before','2026-11-30T14:59:59.999Z'],['start','2026-11-30T15:00:00.000Z'],['end','2026-12-01T14:59:59.999Z'],['after','2026-12-01T15:00:00.000Z']])await lot(id,'item','BND-'+id,stamp);
  await lot('released','item','AVAILABLE','2026-12-01T01:00:00.000Z','released');
  await lot('empty-held','item','EMPTY-HELD','2026-12-01T01:00:00.000Z','held',0);
  let list=await get(admin,'materials');assert.equal(list.rows.length,50);assert.equal(list.total,65);assert.equal(list.hasMore,true);
  list=await get(admin,query('materials',{q:'OLD-SEARCH'}));assert.equal(list.total,1);assert.equal(list.rows[0].id,'old');assert.equal(list.hasMore,false);
  list=await get(admin,query('materials',{q:'gc1pr9002'}));assert.equal(list.total,4);
  assert.equal((await get(admin,query('materials',{q:'gc1 pr_9002'}))).total,4);
  for(const q of ['%','_','\\'])assert.equal((await get(admin,query('materials',{q}))).total,1,'wildcard is literal: '+q);
  assert.equal((await get(admin,query('materials',{q:"' OR 1=1 --"}))).total,0);
  assert.deepEqual((await get(admin,query('materials',{q:'BND-',from:'2026-12-01',to:'2026-12-01'}))).rows.map(r=>r.id).sort(),['end','start']);
  assert.equal((await get(admin,query('quality',{status:'held'}))).total,2);
  assert.equal((await get(admin,query('materials',{q:'FILL',page:1}))).rows.length,5);
  assert.equal((await get(admin,query('materials',{q:'FILL',page:1}))).total,55);
  for(const params of [{q:'x'.repeat(81)},{status:'approved'},{from:'2026-02-30'},{to:'2026-13-01'},{from:'2026-12-02',to:'2026-12-01'},{page:'-1'}])assert.equal((await admin.call('/api/operations/'+query('materials',params))).status,400);
  assert.equal((await employee.call('/api/operations/'+query('materials',{q:'OLD'}))).status,403);
  assert.deepEqual((await get(employee,'workqueue')).counts,{});
  // Both employees have records; ordinary employees can never search another person's production.
  for(const id of ['e1','e2']){
    await exec('INSERT INTO production(id,employee_id,task_id,task_name,date,recorded_at,good,bad,request_key) VALUES(?,?,?,?,?,?,?,?,?)','prod-'+id,id,'t1','조립','2026-12-01','2026-11-30T15:10:00.000Z',5,0,'key-'+id);
    await exec('INSERT INTO ops_runs(production_id,item_id,lot_code,process,note,status) VALUES(?,?,?,?,?,?)','prod-'+id,'item','OWNER-'+id,'Frame','','pending');
  }
  assert.equal((await get(employee,query('production',{q:'OWNER-e2'}))).total,0);
  assert.equal((await get(employee,query('production',{from:'2026-12-01',to:'2026-12-01'}))).total,1);
  assert.equal((await get(admin,query('production',{status:'pending'}))).total,2);
  for(const [id,status] of [['as-pending','pending'],['as-held','held'],['as-ready','released'],['as-done','delivered'],['as-cancel','cancelled']]){
    await exec('INSERT INTO ops_deliveries(id,item_id,code,customer,quantity,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)',id,'assembly',id,'합성 납품처',10,status,'admin','2026-11-30T15:30:00.000Z');
  }
  list=await get(admin,query('quality/deliveries',{q:'gc1as9001',status:'released',from:'2026-12-01',to:'2026-12-01'}));assert.equal(list.total,1);assert.equal(list.rows[0].id,'as-ready');
  assert.equal((await employee.call('/api/work-requests',{type:'annual',startDate:'2026-12-10',endDate:'2026-12-10',allDay:true,reason:'합성 신청'})).status,200);
  await exec('INSERT INTO ops_permissions(user_id,production_review,materials,quality) VALUES(?,?,?,?)','ue2',1,0,1);
  const ownQueue=await get(reviewer,'workqueue');
  assert.equal(ownQueue.counts.productionReviewPending,1);assert.equal(ownQueue.counts.qualityLotsHeld,1);assert.equal(ownQueue.counts.qualityLotsPending,62);
  assert.deepEqual([ownQueue.counts.asPending,ownQueue.counts.asHeld,ownQueue.counts.asReady],[1,1,1]);
  assert.ok(!Object.hasOwn(ownQueue.counts,'materialsAvailableLots'));assert.ok(!Object.hasOwn(ownQueue.counts,'workRequestsPending'));
  const allQueue=await get(admin,'workqueue');assert.equal(allQueue.counts.productionReviewPending,2);assert.equal(allQueue.counts.materialsAvailableLots,1);assert.equal(allQueue.counts.workRequestsPending,1);
  assert.match(allQueue.asOf,/^\d{4}-\d{2}-\d{2}T/);
  // Revoking a department permission immediately stops counts and protected searches.
  await exec('UPDATE ops_permissions SET production_review=0,quality=0 WHERE user_id=?','ue2');
  assert.deepEqual((await get(reviewer,'workqueue')).counts,{});
  assert.equal((await reviewer.call('/api/operations/quality')).status,403);
  assert.equal((await get(reviewer,query('production',{q:'OWNER-e1'}))).total,0);
  // A registered full drawing is an item lookup, not a prefix that includes a
  // different drawing with an extra digit. Partial or ambiguous text still searches.
  for(const [id,drawing] of [['prefix-long','GC1-PR-90021'],['ambiguous-a','GC8-PR-2000'],['ambiguous-b','GC8_PR_2000']]){
    await exec('INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES(?,?,?,?,?,?,?,?,?,?)',id,drawing,'합성 검색 확인','TEST','part','EA','','','','');
    await lot(id+'-lot',id,id+'-LOT','2026-12-01T00:00:00.000Z');
  }
  for(const q of ['gc1pr9002','GC1-PR-9002','gc1 pr_9002']){
    list=await get(admin,query('materials',{q}));assert.equal(list.total,4);assert.ok(list.rows.every(row=>row.item_id==='special'));
  }
  assert.equal((await get(admin,query('materials',{q:'gc1pr900'}))).total,66,'unregistered partial drawing searches across all pages');
  assert.equal((await get(admin,query('materials',{q:'GC8PR2000'}))).total,2,'ambiguous normalization retains partial search');
  list=await get(admin,query('materials',{q:'GC8-PR-2000'}));assert.equal(list.total,1);assert.equal(list.rows[0].item_id,'ambiguous-a','exact spelling resolves normalized ambiguity');
}
