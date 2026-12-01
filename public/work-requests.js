import {attachSavedDrafts,clearSavedDraft} from './saved-drafts.js';
import {attendanceCsv} from './attendance-report.js';
import {attendanceReportView} from './attendance-view.js';
import { captureDrafts, restoreDrafts, acceptForm, hasDrafts } from './drafts.js';
import {bindFormFeedback,showFormFailure,clearFormFeedback} from './form-feedback.js';
const types = {overtime:'야근·추가 근무',annual:'연차',monthly:'월차',early:'조퇴',absence:'결근·기타 부재'};
const statuses = {pending:'대기',approved:'승인',rejected:'반려'};
const actions = {created:'최초 신청',revised:'수정·재신청',approved:'승인',rejected:'반려',reopen:'재검토'};
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock = minute => `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
const stamp = value => value ? new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}) : '—';
const options = (items,value) => Object.entries(items).map(([key,label])=>`<option value="${esc(key)}" ${key===value?'selected':''}>${esc(label)}</option>`).join('');
const entryGroup = (title,fields,extra='') => `<fieldset class="entry-group wide ${extra}"><legend>${title}</legend><div class="entry-fields">${fields}</div></fieldset>`;
const period = r => `${esc(r.start_date)} ~ ${esc(r.end_date)} · ${r.all_day?'종일':`${clock(r.start_minute)} ~ ${clock(r.end_minute)} (매일)`}`;
function requestFieldErrors(form) {
  const value=name=>form.elements.namedItem(name)?.value||'',errors={};
  if(form.id==='work-form'){
    const start=value('startDate'),end=value('endDate');
    for(const [name,date] of [['startDate',start],['endDate',end]])if(date&&(date<'1900-01-01'||date>'9999-12-31'))errors[name]='1900년부터 9999년 사이의 날짜를 입력하세요.';
    if(start&&end&&end<start)errors.endDate='종료일은 시작일과 같거나 이후여야 합니다.';
    else if(start&&end&&(Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z'))/86400000>=366)errors.endDate='신청 기간은 최대 366일입니다. 기간을 나누어 신청하세요.';
    if(value('allDay')==='true'){
      if(['overtime','early'].includes(value('type')))errors.allDay='야근·추가 근무와 조퇴는 시간 지정을 선택하세요.';
    }else{
      const from=value('startTime'),to=value('endTime');
      if(/^([01]\d|2[0-3]):[0-5]\d$/.test(from)&&/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(to)&&to<=from)errors.endTime='종료 시각은 시작 이후여야 합니다. 자정을 넘으면 날짜별로 나누어 신청하세요.';
    }
  }else if(form.id==='work-filter'&&value('from')&&value('to')&&value('to')<value('from'))errors.to='조회 종료일은 시작일과 같거나 이후여야 합니다.';
  return errors;
}
function rejectedField(form,error) {
  if(error.field)return error.field;
  const message=error.message;
  if(form.id==='work-form'){
    if(message==='신청 기간은 순서대로 최대 366일입니다.')return 'endDate';
    if(message==='추가 근무·조퇴는 필요한 시간을 입력하세요.')return 'allDay';
    if(message==='종료 시각은 시작 이후여야 합니다. 자정을 넘으면 날짜별로 나누어 신청하세요.')return 'endTime';
  }
  if(form.id==='work-filter'&&message==='조회 기간 순서를 확인하세요.')return 'to';
  if(form.id==='work-report'&&message==='조회 연도를 확인하세요.')return 'year';
}
export function mountWorkRequests({root,api,me,employees,today,mode='requests',onChange=()=>{}}) {
  const admin = me.role === 'admin';
  let items=[], filters={}, editing=null, history=null, report=null, serial=0;
  let reportFilters={year:today.slice(0,4),month:'',employeeId:''};
  let pending=null,drawPending=false,refreshPending=false,draftNotice='';
  const employeeOptions = () => '<option value="">전체 직원</option>'+employees.map(e=>`<option value="${esc(e.id)}">${esc(e.number)} · ${esc(e.name)}</option>`).join('');
  function form(r={}) {
    return `<form id="work-form" class="request-form structured-form" data-version="${r.version||''}">
      ${entryGroup('1. 신청 내용',`<label class="wide">신청 유형<select name="type">${options(types,r.type)}</select></label>
        <label>시작일<input type="date" name="startDate" value="${esc(r.start_date||today)}" required></label><label>종료일<input type="date" name="endDate" value="${esc(r.end_date||today)}" required></label>
        <div class="work-date-shortcuts wide"><button type="button" class="secondary" data-request-today>오늘 날짜</button><button type="button" class="secondary" data-request-same-day>하루만 신청</button><span>하루 신청은 시작일과 종료일을 같게 맞춥니다.</span></div>`)}
      ${entryGroup('2. 신청 시간',`<label class="wide">시간 구분<select name="allDay"><option value="false" ${!r.all_day?'selected':''}>시간 지정</option><option value="true" ${r.all_day?'selected':''}>종일 부재</option></select></label>
        <label data-time-field>시작 시각<input type="time" name="startTime" value="${clock(r.start_minute??18*60)}"></label><label data-time-field>종료 시각<input name="endTime" placeholder="예: 20:00 · 자정은 24:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00" value="${clock(r.end_minute??20*60)}"></label>
        <p class="form-help wide" data-all-day-note hidden>종일 부재는 시각을 입력하지 않아도 됩니다.</p>`)}
      ${entryGroup('3. 사유와 확인',`<label class="wide">신청 사유<textarea name="reason" maxlength="500" placeholder="신청하는 이유를 적어 주세요." required>${esc(r.reason)}</textarea></label>
        ${r.id?'<label class="wide">변경 사유<textarea name="changeReason" maxlength="500" placeholder="기존 신청에서 바꾸는 내용을 적어 주세요." required></textarea></label>':''}
        <p class="entry-preview wide" data-request-preview role="status" aria-live="polite"></p>`)}
      <details class="form-help wide"><summary>기간·시간 입력 안내</summary><p>여러 날을 선택하면 주말·공휴일을 포함해 매일 같은 시간이 적용됩니다. 제외할 날짜와 자정을 넘는 근무는 나누어 신청하세요.</p><p>종일 부재는 00:00~24:00 기록입니다. 연차·월차 잔여 일수나 자동 차감은 계산하지 않습니다. 대기·승인된 신청과 같은 시간으로 중복 신청할 수 없습니다.</p></details>
      <div class="form-actions wide">${r.id?'<button type="button" class="secondary" id="cancel-edit">수정 취소</button>':''}<button class="primary">${r.id?'수정 후 재신청':'신청하기'}</button></div><p role="alert" class="task-error wide"></p></form>`;
  }
  function draw() {
    if(!root.isConnected)return;
    if(pending){drawPending=true;return;}
    const drafts=captureDrafts(root);
    root.innerHTML = mode==='report' ? `<section class="card"><h2>신청·생산 참고 내역</h2><form id="work-report" class="request-form structured-form entry-filter-form">${entryGroup('조회 조건',`<label>연도<input name="year" type="number" inputmode="numeric" step="1" min="1900" max="9998" value="${today.slice(0,4)}" required></label><label>월<select name="month"><option value="">연간 전체</option>${Array.from({length:12},(_,i)=>`<option value="${String(i+1).padStart(2,'0')}">${i+1}월</option>`).join('')}</select></label><label class="wide">직원<select name="employeeId">${employeeOptions()}</select></label><div class="form-actions wide"><button class="secondary">집계 조회</button></div>`,'entry-filter')}<p role="alert" class="task-error wide"></p></form><div id="report-result">${report?reportView(report):'<p>연도와 월을 선택해 조회하세요.</p>'}</div>      <div data-work-history>${history?`<h3>변경·처리 이력</h3>${history.map(h=>`<article class="request-item"><strong>버전 ${h.version} · ${esc(actions[h.action])} · ${esc(h.actor_login)} · ${stamp(h.occurred_at)}</strong><p class="request-text">${esc(h.comment)}</p><p>${esc(types[h.snapshot.type])} · ${esc(statuses[h.snapshot.status])} · ${period(h.snapshot)}</p><p class="request-text">신청 사유: ${esc(h.snapshot.reason)}</p></article>`).join('')}`:''}</div><p data-work-error role="alert" class="task-error"></p></section>` : `<section class="card" id="work-requests"><h2>${admin?'근무 변경 신청 관리':'내 근무 변경 신청'}</h2>${draftNotice?`<p role="status" class="ops-result-message">${esc(draftNotice)}</p>`:''}
      <p class="small">${admin?'직원의 신청을 확인하고 승인·반려를 기록하세요.':'신청 내용과 시간을 입력한 뒤 사유를 확인해 제출하세요.'}</p>
      ${admin?'':form(editing||{})}
      <form id="work-filter" class="request-form structured-form entry-filter-form">${entryGroup('신청 내역 조회',`<label>조회 시작일<input name="from" type="date" value="${esc(filters.from)}"></label><label>조회 종료일<input name="to" type="date" value="${esc(filters.to)}"></label>
        ${admin?`<label class="wide">직원<select name="employeeId">${employeeOptions()}</select></label>`:''}<label>신청 유형<select name="type"><option value="">전체 유형</option>${options(types,filters.type)}</select></label><label>처리 상태<select name="status"><option value="">전체 상태</option>${options(statuses,filters.status)}</select></label>
        <p class="form-help wide">날짜를 비우면 전체 기간을 조회합니다. 선택 기간과 겹치는 신청도 표시합니다.</p><div class="form-actions wide"><button class="secondary">조회</button></div>`,'entry-filter')}<p role="alert" class="task-error wide"></p></form>
      <div class="request-list">${items.map(r=>`<article class="request-item"><h3>${esc(types[r.type])} <span class="badge ${r.status==='approved'?'green':r.status==='rejected'?'red':'amber'}">${esc(statuses[r.status])}</span> ${admin?`· ${esc(r.employee_number)} ${esc(r.employee_name)}`:''}</h3><p>${period(r)}</p><p class="request-text">${esc(r.reason)}</p>
        <p class="small">신청 ${stamp(r.created_at)} · 버전 ${r.version}</p><p class="request-text">최근 관리자 처리: ${esc(r.actor_login||'—')} · ${stamp(r.decided_at)} · ${esc(r.comment||'—')}</p>
        <div class="employee-actions"><button class="secondary" data-history="${esc(r.id)}">변경·처리 이력</button>${!admin&&r.status!=='approved'?`<button class="secondary" data-edit="${esc(r.id)}">수정·재신청</button>`:''}</div>
        ${admin?`<form data-decision="${esc(r.id)}" data-version="${r.version}" class="request-form structured-form">${entryGroup('신청 처리',`<label class="wide">처리 방법<select name="action">${r.status==='pending'?'<option value="approved">승인</option><option value="rejected">반려</option>':'<option value="reopen">재검토로 되돌리기</option>'}</select></label><label class="wide">관리자 의견·정정 사유<textarea name="comment" maxlength="500" placeholder="처리 이유를 남겨 주세요." required></textarea></label>`)}<div class="form-actions wide"><button class="primary">처리 저장</button></div><p role="alert" class="task-error wide"></p></form>`:''}</article>`).join('')||'<p class="empty">신청이 없습니다.</p>'}</div>
      <div data-work-history>${history?`<h3>변경·처리 이력</h3>${history.map(h=>`<article class="request-item"><strong>버전 ${h.version} · ${esc(actions[h.action])} · ${esc(h.actor_login)} · ${stamp(h.occurred_at)}</strong><p class="request-text">${esc(h.comment)}</p><p>${esc(types[h.snapshot.type])} · ${esc(statuses[h.snapshot.status])} · ${period(h.snapshot)}</p><p class="request-text">신청 사유: ${esc(h.snapshot.reason)}</p></article>`).join('')}`:''}</div>
      <details class="form-help"><summary>승인·수정 처리 안내</summary><p>승인된 신청은 관리자가 재검토로 돌린 후 직원이 수정합니다. 재검토 중에는 승인 집계에서 제외되며 이전 처리 이력은 보존합니다.</p><p>연차·월차 부여, 잔여 일수, 자동 차감은 계산하지 않습니다.</p></details><p data-work-error role="alert" class="task-error"></p></section>
`;
    if(admin) {
      const employeeFilter=root.querySelector('#work-filter [name="employeeId"]');
      if(employeeFilter) employeeFilter.value=filters.employeeId||'';
      for(const [key,value] of Object.entries(reportFilters)) {const field=root.querySelector(`#work-report [name="${key}"]`);if(field)field.value=value;}
    }
    restoreDrafts(root,drafts);
    const requestForm=root.querySelector('#work-form');
    if(requestForm) {
      const timeMode=requestForm.elements.allDay;
      const syncTimes=()=>{
        if(pending)return;
        for(const key of ['startTime','endTime']){
          const field=requestForm.elements[key];field.disabled=timeMode.value==='true';field.required=timeMode.value!=='true';
          const label=field.closest('label');label.classList.toggle('field-inactive',field.disabled);label.hidden=field.disabled;
        }
        requestForm.querySelector('[data-all-day-note]').hidden=timeMode.value!=='true';
        const from=requestForm.elements.startDate.value,to=requestForm.elements.endDate.value;
        requestForm.elements.endDate.min=from;
        const preview=requestForm.querySelector('[data-request-preview]');
        if(!from||!to||to<from){preview.textContent='시작일과 종료일을 확인하세요.';return;}
        const span=from===to?from:`${from} ~ ${to}`;
        const hours=timeMode.value==='true'?'종일 부재':`${requestForm.elements.startTime.value||'시작 시각 미입력'} ~ ${requestForm.elements.endTime.value||'종료 시각 미입력'}`;
        preview.textContent=`신청 내용: ${types[requestForm.elements.type.value]} · ${span} · ${hours}${from===to?'':' (기간 내 모든 날짜에 적용)'}`;
      };
      requestForm.addEventListener('input',syncTimes);requestForm.addEventListener('change',syncTimes);
      requestForm.querySelector('[data-request-today]').onclick=()=>{if(pending)return;requestForm.elements.startDate.value=today;requestForm.elements.endDate.value=today;clearFormFeedback(requestForm);syncTimes();};
      requestForm.querySelector('[data-request-same-day]').onclick=()=>{if(pending)return;requestForm.elements.endDate.value=requestForm.elements.startDate.value;clearFormFeedback(requestForm);syncTimes();};
      syncTimes();
    }
    const bind=(selector,fn)=>root.querySelectorAll(selector).forEach(f=>{bindFormFeedback(f,{validate:requestFieldErrors});f.onsubmit=async e=>{
      e.preventDefault();if(pending)return;
      // Capture the submitted values before disabling controls. Parent refreshes
      // retain this panel, so keep its controls and drafts intact until it settles.
      const body=Object.fromEntries(new FormData(f)),error=f.querySelector('[role="alert"]');
      const controls=[...root.querySelectorAll('input,select,textarea,button')],disabled=controls.map(field=>field.disabled);
      const operation={saved:false};pending=operation;++serial;error.textContent='';root.setAttribute('aria-busy','true');
      controls.forEach(field=>field.disabled=true);
      let failure=null;
      try{await fn(body,f,()=>{operation.saved=true;});}
      catch(err){failure=err;if(f.isConnected)error.textContent=operation.saved?'저장은 완료됐지만 목록을 새로 불러오지 못했습니다. 조회를 눌러 확인하세요.':err.message;}
      finally{
        controls.forEach((field,i)=>field.disabled=disabled[i]);root.removeAttribute('aria-busy');pending=null;
        if(failure&&!operation.saved&&f.isConnected)showFormFailure(f,failure,rejectedField(f,failure));
        const repaint=drawPending,refreshAgain=refreshPending;drawPending=false;refreshPending=false;
        if(root.isConnected&&(!failure||operation.saved)){
          if(repaint)draw();
          if(failure)root.querySelector('[data-work-error]').textContent='저장은 완료됐지만 목록을 새로 불러오지 못했습니다. 조회를 눌러 확인하세요.';
          if(refreshAgain)refresh();
        }
      }
    };});
    bind('#work-filter',async(body,f)=>{filters=body;await reload();acceptForm(root.querySelector('#work-filter'));});
    bind('#work-form',async(body,f,committed)=>{
      await api('/api/work-requests',{...body,allDay:body.allDay==='true',...(editing?{id:editing.id,version:Number(f.dataset.version)}:{})});
      committed();if(!root.isConnected)return;
      const cleanup=await clearSavedDraft(f);draftNotice=cleanup.reason||'신청을 저장했습니다.';
      f.reset();acceptForm(f);editing=null;history=null;drawPending=true;onChange();await reload();
    });
    bind('[data-decision]',async(body,f,committed)=>{const r=items.find(r=>r.id===f.dataset.decision);await api('/api/admin/work-requests/decision',{...body,id:r.id,version:Number(f.dataset.version)});committed();if(!root.isConnected)return;acceptForm(f);history=null;drawPending=true;onChange();await reload();});
    bind('#work-report',async(body,f)=>{const current=++serial,result=await api('/api/admin/work-requests/report?'+new URLSearchParams(body));if(current===serial&&f.isConnected){reportFilters=body;acceptForm(f);report=result;draw();}});
    root.querySelector('#cancel-edit')?.addEventListener('click',()=>{if(pending)return;if(!confirm('수정 중인 내용을 버리고 새 신청으로 돌아갈까요?'))return;acceptForm(root.querySelector('#work-form'));editing=null;draw();});
    root.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>{if(pending)return;const f=root.querySelector('#work-form');if(hasDrafts(root)&&!confirm('작성 중인 신청이 있습니다. 내용을 버리고 선택한 신청을 수정할까요?'))return;acceptForm(f);editing=items.find(r=>r.id===b.dataset.edit);draw();root.querySelector('#work-form').scrollIntoView({behavior:'smooth',block:'start'});});
    if(requestForm&&!editing)attachSavedDrafts({form:requestForm,api,kind:'work-request',scope:root,expectedUserId:me.id,isBusy:()=>Boolean(pending)});
    bindReportHistory();
  }
  function bindReportHistory() {
    root.querySelectorAll('[data-attendance-export]').forEach(button=>button.onclick=async()=>{
      if(pending)return;
      const error=root.querySelector('[data-export-error]');error.textContent='';
      button.disabled=true;
      try {
        // Fetch through the admin-only API again before each export. Never export
        // a partial page or silently reuse an old report after filters change.
        const exported=await api('/api/admin/work-requests/report?'+new URLSearchParams(reportFilters));
        if(!root.isConnected)return;
        const data=exported.attendanceReport;
        if(!data)throw Error('근태 자료를 다시 조회해 주세요.');
        const url=URL.createObjectURL(new Blob([attendanceCsv(data,button.dataset.attendanceExport)],{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');link.href=url;
        link.download=`onwork-attendance-${data.from}-${data.to}-${button.dataset.attendanceExport}.csv`;
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }catch(err){if(error.isConnected)error.textContent=err.message;}
      finally{button.disabled=false;}
    });
    root.querySelectorAll('[data-history]').forEach(b=>b.onclick=async()=>{
      if(pending)return;const current=++serial;
      try {const result=await api('/api/work-requests/history?id='+encodeURIComponent(b.dataset.history));if(!root.isConnected||pending||current!==serial)return;history=result;draw();root.querySelector('[data-work-history]').scrollIntoView({behavior:'smooth',block:'start'});}
      catch(error){if(root.isConnected)root.querySelector('[data-work-error]').textContent=error.message;}
    });
  }
  async function reload() {
    if(!root.isConnected)return;
    const current=++serial, result=await api('/api/work-requests?'+new URLSearchParams(filters));
    if(current!==serial||!root.isConnected)return;items=result;draw();
  }
  function refresh(next={}) {
    employees=next.employees||employees;today=next.today||today;
    if(pending){refreshPending=true;return;}
    const current=++serial;
    const operation=mode==='report'
      ? (report?api('/api/admin/work-requests/report?'+new URLSearchParams(reportFilters)).then(result=>{if(current===serial&&root.isConnected){report=result;history=null;draw();}}):Promise.resolve())
      : reload();
    operation.catch(error=>{if(root.isConnected)root.querySelector('[data-work-error]').textContent=error.message;});
  }
  draw();
  refresh();
  return {refresh,applyFilter(next){if(pending)return;if(hasDrafts(root)&&!confirm('작성 중인 내용을 버리고 조회 조건을 바꿀까요?'))return;root.querySelectorAll('form').forEach(acceptForm);filters={status:next.status||''};editing=null;refresh();}};
}
function reportView(report) {
  return `<details class="request-item" data-legacy-attendance><summary>이전 기준 참고 집계 펼치기</summary><p>이전 조회 방식의 참고 자료입니다. 관리자 집계 예외와 월간 확정본은 반영되지 않습니다. 최종 근태 확인과 다운로드는 위 직원별 근태 보고서를 사용하세요.</p>${attendanceReportView(report.attendanceReport)}</details><details class="request-item" data-request-report><summary>신청·승인·생산 내역 펼치기</summary><p>${esc(report.from)} ~ ${esc(report.to)} · 신청 대상 날짜 기준, 최신 처리 상태 집계</p><p class="small">부재 일수는 승인된 부재가 있는 날짜의 중복 없는 수입니다. 부분 시간 부재도 해당 날짜 1일로 표시하며 휴가 차감 일수가 아닙니다. 추가 근무는 승인된 신청 시간으로, 실제 출퇴근 시간과 별개입니다.</p>
    <div class="table-wrap"><table data-request-summary><thead><tr><th>직원</th><th>신청</th><th>대기 / 승인 / 반려</th><th>승인 신청 시간</th><th>승인 부재 날짜 수</th><th>출근 기록</th><th>양품 / 불량</th></tr></thead><tbody>${report.summaries.map(s=>`<tr><td>${esc(s.number)} ${esc(s.name)}</td><td>${s.requests}</td><td>${s.pending} / ${s.approved} / ${s.rejected}</td><td>${(s.overtimeMinutes/60).toLocaleString('ko-KR',{maximumFractionDigits:2})}시간</td><td>${s.absenceDates}일</td><td>${s.attendance.length}건</td><td>${s.production.reduce((n,r)=>n+r.good,0)} / ${s.production.reduce((n,r)=>n+r.bad,0)}</td></tr>`).join('')}</tbody></table></div>
    ${report.summaries.map(s=>`<details class="request-item"><summary>${esc(s.number)} ${esc(s.name)} 상세 내역</summary><h3>신청·처리</h3>${report.requests.filter(r=>r.employee_id===s.id).map(r=>`<p>${esc(types[r.type])} · ${period(r)} · ${esc(statuses[r.status])} · ${esc(r.actor_login||'—')} · ${stamp(r.decided_at)} · ${esc(r.comment||'—')} <button class="secondary" data-history="${esc(r.id)}">이력</button></p>`).join('')||'<p>신청 없음</p>'}<h3>출퇴근</h3>${s.attendance.map(r=>`<p>${esc(r.date)} · ${stamp(r.in_at)} ~ ${stamp(r.out_at)}</p>`).join('')||'<p>기록 없음</p>'}<h3>생산량</h3>${s.production.map(r=>`<p>${esc(r.date)} · ${esc(r.task_name)} · 양품 ${r.good} / 불량 ${r.bad}</p>`).join('')||'<p>기록 없음</p>'}</details>`).join('')}</details>`;
}
