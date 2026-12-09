import {all,one,check,audit} from './d1.mjs';
import {koreaNow} from '../public/domain.js';

const text=(value,label,max,optional=false)=>{
  check(typeof value==='string'&&(optional||value.trim())&&value.trim().length<=max,400,`${label}: ${optional?'':'필수, '}최대 ${max}자로 입력하세요.`);
  return value.trim();
};
const integer=(value,label,min=0,max=100000)=>{
  check(['number','string'].includes(typeof value)&&String(value).trim()!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=min&&Number(value)<=max,400,`${label}을 확인하세요.`);
  return Number(value);
};
const date=(value,label,optional=false)=>{
  const result=text(value,label,10,optional);
  if(optional&&!result)return '';
  check(/^\d{4}-\d{2}-\d{2}$/.test(result)&&Number(result.slice(0,4))>=1900&&Number(result.slice(0,4))<=9998&&Number.isFinite(Date.parse(result))&&new Date(result).toISOString().slice(0,10)===result,400,`${label}을 올바른 날짜로 입력하세요.`);
  return result;
};
const canonical=value=>JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))));

export async function notices(db,tx,user,url,method,body,stamp){
  const manage=url.pathname==='/api/operations/notices/manage';
  check(manage||url.pathname==='/api/operations/notices',404,'공지 API를 찾을 수 없습니다.');
  // Enforce the role before looking up an idempotency key or any hidden notice.
  if(manage||method!=='GET')check(user.role==='admin',403,'공지 관리는 관리자만 할 수 있습니다.');
  if(method==='GET'){
    const page=integer(url.searchParams.get('page')||0,'공지 페이지'),today=koreaNow(new Date(stamp)).date;
    const where=manage?'':" WHERE n.status='published' AND n.starts_on<=? AND (n.ends_on='' OR n.ends_on>=?)";
    const args=manage?[]:[today,today];
    const [rows,count]=await Promise.all([
      all(db,`SELECT n.*,creator.login author_login,editor.login editor_login FROM notices n JOIN users creator ON creator.id=n.created_by JOIN users editor ON editor.id=n.updated_by${where} ORDER BY n.important DESC,n.starts_on DESC,n.created_at DESC,n.id DESC LIMIT 51 OFFSET ?`,...args,page*50),
      one(db,`SELECT count(*) total FROM notices n${where}`,...args),
    ]);
    return {rows:rows.slice(0,50),total:count.total,page,hasMore:rows.length>50,ownerId:user.id,asOf:stamp};
  }
  check(method==='POST'&&!manage,405,'허용되지 않는 공지 요청입니다.');
  check(body&&typeof body==='object'&&!Array.isArray(body),400,'공지 입력 내용을 확인하세요.');
  check(body.expectedOwnerId===user.id,403,'로그인 계정이 변경되었습니다. 새로고침 후 다시 확인하세요.');
  const requestKey=text(body.requestKey,'요청 식별자',80);
  check(/^[a-zA-Z0-9-]{16,80}$/.test(requestKey),400,'요청 식별자를 확인하세요.');
  const payload=canonical({...body,path:'notices'}),prior=await one(db,'SELECT * FROM ops_requests WHERE user_id=? AND request_key=?',user.id,requestKey);
  if(prior){check(prior.payload===payload,409,'이미 다른 내용으로 사용한 요청 식별자입니다.');return JSON.parse(prior.result);}

  const id=body.id===undefined||body.id===''?null:text(body.id,'공지 식별자',80);
  const expectedVersion=integer(body.version,'공지 버전',0,Number.MAX_SAFE_INTEGER);
  const before=id?await one(db,'SELECT * FROM notices WHERE id=?',id):null;
  if(id){check(before,404,'공지를 찾을 수 없습니다.');check(before.version===expectedVersion,409,'다른 관리자가 공지를 변경했습니다. 다시 조회하고 수정하세요.');}
  else{
    check(expectedVersion===0,409,'신규 공지의 버전을 확인하세요.');
    check((await one(db,'SELECT count(*) total FROM notices')).total<1000,409,'공지 1,000개 한도입니다. 관리자에게 문의하세요.');
  }
  const title=text(body.title,'공지 제목',120),content=text(body.body,'공지 내용',5000),reason=text(body.reason,'등록·수정 사유',500);
  check(typeof body.important==='boolean',400,'중요 공지 여부를 확인하세요.');
  check(['draft','published','archived'].includes(body.status),400,'공지 게시 상태를 확인하세요.');
  const startsOn=date(body.startsOn,'게시 시작일'),endsOn=date(body.endsOn??'','게시 종료일',true);
  check(!endsOn||endsOn>=startsOn,400,'게시 종료일은 시작일보다 빠를 수 없습니다.');
  const target=id||crypto.randomUUID();
  const after={id:target,title,body:content,important:Number(body.important),status:body.status,starts_on:startsOn,ends_on:endsOn,created_by:before?.created_by||user.id,updated_by:user.id,created_at:before?.created_at||stamp,updated_at:stamp,version:(before?.version||0)+1};
  if(before)tx.add('UPDATE notices SET title=?,body=?,important=?,status=?,starts_on=?,ends_on=?,updated_by=?,updated_at=?,version=version+1 WHERE id=? AND version=?',title,content,after.important,after.status,startsOn,endsOn,user.id,stamp,target,expectedVersion);
  else tx.add('INSERT INTO notices(id,title,body,important,status,starts_on,ends_on,created_by,updated_by,created_at,updated_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',...Object.values(after));
  const result={ok:true,id:target,version:after.version,ownerId:user.id};
  audit(tx,user,'operations_notices',target,reason,before,after,stamp);
  tx.add('INSERT INTO ops_requests VALUES(?,?,?,?)',user.id,requestKey,payload,JSON.stringify(result));
  return result;
}
