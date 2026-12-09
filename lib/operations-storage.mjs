import {readFileSync} from 'node:fs';
import {operations} from '../worker/operations.mjs';
import {check} from '../worker/d1.mjs';
import {transaction} from './db.mjs';

export const operationsTables=['ops_permissions','ops_items','ops_runs','ops_lots','ops_movements','ops_inspections','ops_requests','ops_deliveries','ops_delivery_inspections','form_drafts','notices'];
export function installOperations(db){
  for(const [marker,file,tables] of [
    ['ops_items','0008_operations.sql',operationsTables.slice(0,7)],
    ['ops_deliveries','0009_quality_deliveries.sql',operationsTables.slice(7,9)],
  ]){
    if(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(marker))continue;
    transaction(db,()=>{
      db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8').split('-- worker_revision exists only on D1.')[0]);
      for(const table of tables)for(const action of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER operations_${table}_${action} AFTER ${action} ON ${table} BEGIN UPDATE attendance_report_revision SET revision=revision+1 WHERE id=1; END;`);
    });
  }
  if(!db.prepare('PRAGMA table_info(ops_items)').all().some(column=>column.name==='checklist'))transaction(db,()=>{
    db.exec(readFileSync(new URL('../migrations/0010_quality_checklists.sql',import.meta.url),'utf8'));
  });
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='form_drafts'").get())transaction(db,()=>{
    db.exec(readFileSync(new URL('../migrations/0011_form_drafts.sql',import.meta.url),'utf8').split('-- worker_revision exists only on D1.')[0]);
    for(const action of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER operations_form_drafts_${action} AFTER ${action} ON form_drafts BEGIN UPDATE attendance_report_revision SET revision=revision+1 WHERE id=1; END;`);
  });
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='notices'").get())transaction(db,()=>{
    db.exec(readFileSync(new URL('../migrations/0012_notices.sql',import.meta.url),'utf8').split('-- worker_revision exists only on D1.')[0]);
    for(const action of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER operations_notices_${action} AFTER ${action} ON notices BEGIN UPDATE attendance_report_revision SET revision=revision+1 WHERE id=1; END;`);
  });

}
export async function operationsRoute(db,user,url,method,body,stamp){
  if(!url.pathname.startsWith('/api/operations/'))return null;
  const wrap=(sql,args=[])=>({bind:(...args)=>wrap(sql,args),first:()=>db.prepare(sql).get(...args)||null,all:()=>({results:db.prepare(sql).all(...args)})});
  const revision=()=>db.prepare('SELECT revision FROM attendance_report_revision WHERE id=1').get().revision;
  const initial=revision(),writes=[],tx={add:(sql,...args)=>writes.push([sql,args])};
  const result=await operations({prepare:wrap},tx,user,url,method,body,stamp);
  check(initial===revision(),409,'다른 변경이 있습니다. 다시 조회하세요.');
  if(writes.length)transaction(db,()=>{for(const [sql,args] of writes)db.prepare(sql).run(...args);});
  return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json; charset=utf-8'}});
}
