import {bindFormFeedback,showFormFailure,clearFormFeedback} from './form-feedback.js';
import {rememberForms,acceptForm,hasDrafts} from './drafts.js';
import {koreaNow} from './domain.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states={draft:'임시 저장',published:'게시 중',archived:'게시 중단'};
const period=row=>`${row.starts_on}부터${row.ends_on?' '+row.ends_on+'까지':' · 종료일 없음'}`;
const author=row=>row.author_login||'관리자';
const stamp=value=>new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false});
const accountMessage='로그인 계정이 변경되었습니다. 상단 새로고침으로 계정을 확인하세요.';
const validOwner=(data,me)=>data?.ownerId===me.id;
const statusLabel=(row,today)=>row.status==='published'?(row.starts_on>today?'게시 예정':row.ends_on&&row.ends_on<today?'게시 종료':'게시 중'):states[row.status]||'상태 확인';
function noticeCard(row,{manage=false,today=''}={}){
  return `<article class="announcement-item ${row.important?'announcement-important':''}" data-notice-id="${esc(row.id)}">
    <details><summary><span class="announcement-title">${row.important?'<span class="announcement-badge">중요</span>':''}<strong>${esc(row.title)}</strong>${manage?`<span class="badge ${row.status==='published'?'green':'neutral'}">${esc(statusLabel(row,today))}</span>`:''}</span><span class="announcement-meta">${esc(author(row))} · ${esc(row.starts_on)}</span></summary>
    <div class="announcement-body">${esc(row.body)}</div><p class="small announcement-period">게시 기간: ${esc(period(row))} · 한국 시간 기준${manage?`<br>최근 수정 ${esc(stamp(row.updated_at))} · 버전 ${row.version}`:''}</p></details>
    ${manage?`<button type="button" class="secondary" data-notice-edit="${esc(row.id)}">수정</button>`:''}</article>`;
}

export function mountNoticeBoard({root,api,me,onManage=()=>{}}){
  let rows=[],page=0,total=0,hasMore=false,visible=5,serial=0,loading=false,locked=false;
  root.innerHTML=`<div class="section-heading"><h2>공지사항</h2><div class="announcement-toolbar">${me.role==='admin'?'<button type="button" class="secondary" data-notice-manage>공지 관리</button>':''}<button type="button" class="secondary" data-notice-refresh>새로고침</button></div></div><div data-notice-board-list></div><p class="small" role="status" data-notice-board-status></p><button type="button" class="secondary" data-notice-more hidden>공지 더 보기</button>`;
  const list=root.querySelector('[data-notice-board-list]'),status=root.querySelector('[data-notice-board-status]'),more=root.querySelector('[data-notice-more]'),reload=root.querySelector('[data-notice-refresh]');
  function draw(){
    list.innerHTML=rows.slice(0,visible).map(row=>noticeCard(row)).join('')||'<p class="announcement-empty">현재 게시된 공지가 없습니다.</p>';
    more.hidden=visible>=rows.length&&!hasMore;more.disabled=loading||locked;reload.disabled=loading||locked;
    status.textContent=rows.length?`전체 ${total.toLocaleString('ko-KR')}건 중 ${Math.min(rows.length,visible)}건 · 제목을 누르면 내용을 볼 수 있습니다.`:'';
  }
  async function refresh({append=false}={}){
    if(locked||!root.isConnected)return;
    const current=++serial;loading=true;reload.disabled=true;more.disabled=true;status.textContent='공지를 불러오는 중입니다.';
    try{
      const target=append?page+1:0,result=await api('/api/operations/notices?page='+target);
      if(current!==serial||!root.isConnected)return;
      if(!validOwner(result,me)){locked=true;throw Error(accountMessage);}
      rows=append?[...rows,...result.rows]:result.rows;page=result.page;total=result.total;hasMore=result.hasMore;visible=append?rows.length:5;
      loading=false;draw();
    }catch(error){
      if(current!==serial||!root.isConnected)return;
      // Do not leave expired or withdrawn notices looking current after a failed refresh.
      rows=[];page=0;total=0;hasMore=false;list.replaceChildren();more.hidden=true;status.textContent=error.message;
    }finally{if(current===serial){loading=false;reload.disabled=locked;more.disabled=locked;}}
  }
  reload.onclick=()=>refresh();
  more.onclick=()=>{if(loading||locked)return;if(visible<rows.length){visible=Math.min(visible+5,rows.length);draw();}else refresh({append:true});};
  root.querySelector('[data-notice-manage]')?.addEventListener('click',onManage);
  refresh();return {refresh};
}

export function mountNoticeManager({root,api,me,today,onChange=()=>{}}){
  if(me.role!=='admin'){root.replaceChildren();return {refresh(){}};}
  let rows=[],page=0,total=0,hasMore=false,serial=0,pending=false,refreshPending=false,locked=false,requestKeys=new Map();
  root.innerHTML=`<section class="card announcement-manager"><div class="section-heading"><h2>공지사항 관리</h2><button type="button" class="secondary" data-notice-list-refresh>목록 새로고침</button></div><p class="small">게시 중인 공지는 모든 직원의 홈에 표시됩니다. 중요한 공지는 목록 맨 위에 표시합니다.</p>
    <details class="announcement-editor" data-notice-editor><summary><strong data-notice-editor-title>공지 작성</strong></summary>
    <form id="notice-form" class="request-form structured-form" data-version="0"><input type="hidden" name="id" value="">
      <fieldset class="entry-group wide"><legend>공지 내용</legend><div class="entry-fields"><label class="wide">제목<input name="title" maxlength="120" placeholder="직원이 한눈에 알아볼 제목" required></label><label class="wide">내용<textarea name="body" maxlength="5000" rows="7" placeholder="전달할 내용을 입력하세요." required></textarea></label><label class="wide ops-check"><input type="checkbox" name="important"> 중요 공지 · 홈 목록 맨 위에 표시</label></div></fieldset>
      <fieldset class="entry-group wide"><legend>게시 설정</legend><div class="entry-fields"><label class="wide">게시 상태<select name="status"><option value="draft">임시 저장 · 직원에게 숨김</option><option value="published">게시 중 · 설정한 기간에 표시</option><option value="archived">게시 중단 · 직원에게 숨김</option></select></label><label>게시 시작일<input type="date" name="startsOn" min="1900-01-01" max="9998-12-31" value="${esc(today)}" required></label><label>게시 종료일 <span class="field-optional">선택</span><input type="date" name="endsOn" min="1900-01-01" max="9998-12-31"></label><p class="small wide">한국 시간 기준으로 시작일 00시부터 종료일 24시 전까지 표시합니다. 종료일을 비우면 계속 표시합니다. 게시를 중단한 공지는 다시 게시할 수 있습니다.</p><p class="entry-preview wide" data-notice-preview role="status"></p></div></fieldset>
      <label class="wide">등록·수정 사유<input name="reason" maxlength="500" placeholder="예: 작업 일정 안내 등록" required></label>
      <div class="form-actions wide"><button type="button" class="secondary" data-notice-new>새 공지 작성</button><button type="submit" class="primary">공지 저장</button></div><p class="task-error wide" role="alert"></p>
    </form></details><p class="ops-result-message" role="status" data-notice-result></p><div class="announcement-list" data-notice-manage-list></div><div class="ops-pagination"><button type="button" class="secondary" data-notice-prev disabled>이전</button><button type="button" class="secondary" data-notice-next disabled>다음</button></div><p class="small" role="status" data-notice-list-status></p></section>`;
  const form=root.querySelector('#notice-form'),editor=root.querySelector('[data-notice-editor]'),list=root.querySelector('[data-notice-manage-list]'),listStatus=root.querySelector('[data-notice-list-status]'),resultMessage=root.querySelector('[data-notice-result]');
  const field=name=>form.elements.namedItem(name);
  function preview(){
    const selected=field('status').value,start=field('startsOn').value,end=field('endsOn').value;
    root.querySelector('[data-notice-preview]').textContent=selected==='draft'?'임시 저장합니다. 직원 홈에는 표시되지 않습니다.':selected==='archived'?'게시를 중단합니다. 직원 홈에는 표시되지 않습니다.':start?`게시 기간: ${start}부터${end?' '+end+'까지':' · 종료일 없음'}${start>today?' (게시 예정)':''}${end&&end<today?' (기간 종료)':''}`:'게시 시작일을 입력하세요.';
  }
  function lock(){locked=true;++serial;root.innerHTML=`<section class="card"><h2>공지사항 관리</h2><p role="alert">${accountMessage}</p></section>`;}
  function checkOwner(data){if(!validOwner(data,me)){lock();throw Error(accountMessage);}}
  function setEditor(row){
    form.reset();clearFormFeedback(form);field('id').value=row?.id||'';form.dataset.version=String(row?.version||0);
    for(const name of ['title','body'])field(name).value=row?.[name]||'';
    field('important').checked=Boolean(row?.important);field('status').value=row?.status||'draft';field('startsOn').value=row?.starts_on||today;field('endsOn').value=row?.ends_on||'';field('reason').value='';
    root.querySelector('[data-notice-editor-title]').textContent=row?'공지 수정':'공지 작성';editor.open=true;preview();acceptForm(form);requestKeys=new Map();
  }
  function allowEditorChange(){return !hasDrafts(root)||confirm('작성 중인 공지가 있습니다. 내용을 버리고 다른 공지를 작성할까요?');}
  function drawList(){
    list.innerHTML=rows.map(row=>noticeCard(row,{manage:true,today})).join('')||'<p class="announcement-empty">등록한 공지가 없습니다. 공지 작성을 열어 첫 공지를 등록하세요.</p>';
    root.querySelector('[data-notice-prev]').disabled=pending||page===0;root.querySelector('[data-notice-next]').disabled=pending||!hasMore;
    listStatus.textContent=`전체 ${total.toLocaleString('ko-KR')}건 · ${page+1}페이지 · 페이지당 최대 50건`;
    list.querySelectorAll('[data-notice-edit]').forEach(button=>button.onclick=()=>{if(pending||locked||!allowEditorChange())return;const row=rows.find(item=>item.id===button.dataset.noticeEdit);if(!row)return;setEditor(row);field('title').focus({preventScroll:true});editor.scrollIntoView({block:'start',behavior:'instant'});});
    const existing=field('id').value&&rows.find(row=>row.id===field('id').value);
    if(existing&&Number(form.dataset.version)!==existing.version)form.querySelector('[role="alert"]').textContent='작성 중인 공지가 다른 곳에서 변경되었습니다. 입력 내용을 보관한 뒤 목록에서 최신 공지를 다시 선택하세요.';
  }
  async function refresh(context={}){
    if(context.today)today=context.today;
    if(pending){refreshPending=true;return;}
    if(locked||!root.isConnected)return;
    const current=++serial,target=Number.isInteger(context.page)?context.page:page;
    listStatus.textContent='공지 목록을 불러오는 중입니다.';
    try{
      const result=await api('/api/operations/notices/manage?page='+target);
      if(current!==serial||!root.isConnected)return;
      checkOwner(result);today=koreaNow(new Date(result.asOf)).date;rows=result.rows;page=result.page;total=result.total;hasMore=result.hasMore;drawList();preview();
    }catch(error){if(current===serial&&root.isConnected&&!locked)listStatus.textContent='목록 조회 실패: '+error.message+' 이전 목록이 표시될 수 있습니다.';}
  }
  bindFormFeedback(form,{validate:()=>{const start=field('startsOn').value,end=field('endsOn').value;return start&&end&&end<start?{endsOn:'게시 종료일은 시작일과 같거나 이후여야 합니다.'}:{};}});
  form.addEventListener('input',preview);form.addEventListener('change',preview);
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(pending||locked)return;
    const body={...(field('id').value?{id:field('id').value}:{}),version:Number(form.dataset.version),title:field('title').value,body:field('body').value,important:field('important').checked,status:field('status').value,startsOn:field('startsOn').value,endsOn:field('endsOn').value,reason:field('reason').value,expectedOwnerId:me.id};
    const signature=JSON.stringify(body);if(!requestKeys.has(signature))requestKeys.set(signature,crypto.randomUUID());body.requestKey=requestKeys.get(signature);
    pending=true;++serial;root.setAttribute('aria-busy','true');resultMessage.textContent='';
    const controls=[...root.querySelectorAll('input,textarea,select,button')],disabled=controls.map(control=>control.disabled);controls.forEach(control=>control.disabled=true);
    let failure=null,saved=false;
    try{
      const result=await api('/api/operations/notices',body);
      if(!root.isConnected)return;checkOwner(result);saved=true;
      acceptForm(form);setEditor(null);editor.open=false;resultMessage.textContent=body.status==='published'?'공지 게시 설정을 저장했습니다. 게시 기간에 맞춰 직원 홈에 표시됩니다.':body.status==='archived'?'공지 게시를 중단했습니다. 직원 홈에서는 숨겨집니다.':'공지를 임시 저장했습니다.';
      onChange();
    }catch(error){failure=error;}
    finally{
      pending=false;root.removeAttribute('aria-busy');controls.forEach((control,index)=>control.disabled=disabled[index]);
      if(!root.isConnected||locked)return;
      if(failure)showFormFailure(form,failure);
      if(saved||refreshPending){refreshPending=false;await refresh();}
    }
  });
  root.querySelector('[data-notice-new]').onclick=()=>{if(pending||locked||!allowEditorChange())return;setEditor(null);field('title').focus();};
  root.querySelector('[data-notice-list-refresh]').onclick=()=>refresh();root.querySelector('[data-notice-prev]').onclick=()=>{if(!pending&&page>0)refresh({page:page-1});};root.querySelector('[data-notice-next]').onclick=()=>{if(!pending&&hasMore)refresh({page:page+1});};
  rememberForms(root);preview();refresh();return {refresh};
}
