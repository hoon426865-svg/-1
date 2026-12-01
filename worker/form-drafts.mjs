import {check,one} from './d1.mjs';

// Drafts are unfinished new entries, not business records or authorizations.
export const draftFields = Object.freeze({
  'new-production': {drawing:80,taskId:80,process:80,lotCode:80,good:20,bad:20,note:500},
  'material-receipt': {drawing:80,supplier:100,lotCode:80,quantity:20,reason:500,keepContext:5},
  'as-delivery': {drawing:80,customer:120,lotCode:80,quantity:20,reason:500,dueDate:10,keepContext:5},
  'work-request': {type:30,startDate:10,endDate:10,allDay:5,startTime:5,endTime:5,reason:500},
});
const lifetime = 7 * 86400000;
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const objectKeys = (object,allowed) => check(Object.keys(object).every(key=>allowed.includes(key)),400,'임시 저장 요청 항목을 확인하세요.');
const revision = value => {check(Number.isSafeInteger(value)&&value>=0&&value<Number.MAX_SAFE_INTEGER,400,'임시 저장 버전을 확인하세요.');return value;};
function permitted(kind,user,permissions) {
  check(Object.hasOwn(draftFields,kind),400,'임시 저장할 업무를 확인하세요.');
  const allowed = kind==='new-production'||kind==='work-request' ? user.role==='employee' : Boolean(permissions[kind==='material-receipt'?'materials':'quality']);
  check(allowed,403,'이 업무의 임시 저장 권한이 없습니다.');
}
function fields(kind,value) {
  check(plain(value),400,'임시 저장할 입력값을 확인하세요.');
  objectKeys(value,Object.keys(draftFields[kind]));
  const output={};
  for(const [name,raw] of Object.entries(value)) {
    check(typeof raw==='string'&&raw.length<=draftFields[kind][name],400,'임시 저장 입력값의 길이나 형식을 확인하세요.');
    if(name==='keepContext'||name==='allDay')check(raw==='true'||raw==='false',400,'임시 저장 선택값을 확인하세요.');
    output[name]=raw;
  }
  const json=JSON.stringify(output);
  check(new TextEncoder().encode(json).length<=10240,413,'임시 저장할 내용이 너무 큽니다.');
  return json;
}
function snapshot(kind,row,now,ownerId) {
  return {ownerId,kind,version:row?.version||0,draft:row?.fields_json&&row.expires_at>now ? {fields:JSON.parse(row.fields_json),updatedAt:row.updated_at,expiresAt:row.expires_at}:null};
}
export async function formDrafts(db,tx,user,url,method,body,stamp,permissions={}) {
  check(method==='GET'||method==='POST',405,'허용되지 않는 요청입니다.');
  const kind=method==='GET'?url.searchParams.get('kind'):body.kind;
  permitted(kind,user,permissions);
  if(method==='POST'){
    objectKeys(body,['kind','action','version','fields','expectedOwnerId']);
    check(typeof body.expectedOwnerId==='string'&&body.expectedOwnerId===user.id,403,'로그인 계정이 변경되었습니다. 새로고침 후 다시 시도하세요.');
  }
  const now=Date.parse(stamp);
  check(Number.isFinite(now),500,'서버 시각을 확인하지 못했습니다.');
  const row=await one(db,'SELECT fields_json,version,updated_at,expires_at FROM form_drafts WHERE user_id=? AND kind=?',user.id,kind);
  if(method==='GET')return snapshot(kind,row,now,user.id);
  check(body.action==='save'||body.action==='delete',400,'임시 저장 처리 방법을 확인하세요.');
  check(revision(body.version)===(row?.version||0),409,'다른 화면에서 임시 저장이 변경되었습니다. 불러오기로 최신 내용을 확인하세요.');
  check(body.action!=='delete'||body.fields===undefined,400,'임시 저장 삭제 요청을 확인하세요.');
  const encoded=body.action==='save'?fields(kind,body.fields):null;
  const next={fields_json:encoded,version:body.version+1,updated_at:stamp,expires_at:encoded===null?0:now+lifetime};
  // Keep the tombstone version so an old tab cannot recreate a deleted draft.
  // Expired values are hidden on reads and cleared on this user's next write.
  tx.add('UPDATE form_drafts SET fields_json=NULL WHERE user_id=? AND expires_at<=? AND fields_json IS NOT NULL',user.id,now);
  if(row)tx.add('UPDATE form_drafts SET fields_json=?,version=?,updated_at=?,expires_at=? WHERE user_id=? AND kind=? AND version=?',next.fields_json,next.version,next.updated_at,next.expires_at,user.id,kind,body.version);
  else tx.add('INSERT INTO form_drafts(user_id,kind,fields_json,version,updated_at,expires_at) VALUES(?,?,?,?,?,?)',user.id,kind,next.fields_json,next.version,next.updated_at,next.expires_at);
  return snapshot(kind,next,now,user.id);
}
