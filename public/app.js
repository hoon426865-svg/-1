import {mountNoticeBoard,mountNoticeManager} from './notices.js';
import {mountWorkqueue} from './workqueue.js';
import {mountOperations} from './operations.js';
import {mountAdminAccounts} from './admin-accounts.js';
import { totals, needsReview } from './domain.js';
import { mountWorkRequests } from './work-requests.js';
import { mountAttendanceReports } from './attendance-reports.js';
import { mountTestDataReset } from './test-data-reset.js';
import { collectPages } from './worker-pages.js';
import { renderPasskeyLogin, authorizePasskeyOperation, showEnrollmentInvite, clearEnrollmentInvites } from './passkeys.js';
import { attendanceStartTime } from './attendance-report.js';
import { reportAuthFailure } from './auth-diagnostics.js';
import { mountNavigation, resetNavigation, menuItems, navIcon } from './navigation.js';
import { captureDrafts, restoreDrafts, acceptForm, hasDrafts } from './drafts.js';

const screen = document.querySelector('#screen');
const account = document.querySelector('#account');
let me = null, state = null, selectedDate = '', epoch = 0;
let authMode = 'password';
let requestPanels = new Map(),queuedWork=null,workqueuePanel=null,noticeBoardPanel=null;
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const time = value => value ? esc(value.slice(0, 5)) : '—';
const notice = message => { document.querySelector('#notice').textContent = message; };
const values = form => Object.fromEntries(new FormData(form));

function clearSession(message = '') {
  clearEnrollmentInvites();
  epoch++;
  me = null; state = null; selectedDate = '';
  requestPanels.clear();queuedWork=null;workqueuePanel=null;noticeBoardPanel=null;resetNavigation();
  account.replaceChildren();
  history.replaceState(null, '', '/login');
  renderLogin();
  notice(message);
}
async function api(path, body, singlePage = false, options = {}) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
  let response, data;
  try {
    response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'same-origin',
      signal: controller.signal,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': me?.csrf || '', 'X-Onwork-Origin': location.origin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try { data = await response.json(); }
    catch (cause) {
      if (controller.signal.aborted) throw cause;
      throw Object.assign(Error('서버 응답을 읽지 못했습니다. 잠시 후 다시 시도해주세요.'), { code: 'INVALID_RESPONSE', status: response.status });
    }
    if (!data || typeof data !== 'object') throw Object.assign(Error('서버 응답 형식이 올바르지 않습니다. 잠시 후 다시 시도해주세요.'), { code: 'INVALID_RESPONSE', status: response.status });
  } catch (failure) {
    if (failure.code === 'INVALID_RESPONSE') { failure.requestId = response?.headers.get('X-Onwork-Request-ID'); throw failure; }
    throw Object.assign(Error(controller.signal.aborted ? '서버 응답이 지연되고 있습니다. 잠시 후 다시 시도해주세요.' : '서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.'), { code: controller.signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR' });
  } finally { clearTimeout(timer); }
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/login' && !path.startsWith('/api/passkeys/') && !options.preserveLoginForm) clearSession('로그인이 필요합니다.');
    if (response.status === 403 && me && path !== '/api/password' && path !== '/api/logout') {
      // A password reset can invalidate permissions while this page is open.
      const current = await fetch('/api/me', { cache: 'no-store' });
      if (current.status === 401) clearSession('다시 로그인해 주세요.');
      else if (current.ok) {
        const user=await current.json();
        if (me && (me.id!==user.id || me.role!==user.role || me.employeeId!==user.employeeId)) {
          clearSession();await load();
        } else {me=user;if(me.mustChange)renderPassword();}
      }
    }
    const error = Error(data.error || '요청에 실패했습니다.');
    error.status = response.status;
    error.code = 'HTTP_ERROR';
    error.requestId = response.headers.get('X-Onwork-Request-ID');
    throw error;
  }
  return body === undefined && !singlePage ? collectPages(path, data, page => api(page, undefined, true)) : data;
}
function bindForm(selector, action) {
  const form = screen.querySelector(selector);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    const error = form.querySelector('[role="alert"]');
    error.textContent = '';
    try { await action(values(form), form); }
    catch (failure) { if (form.isConnected) error.textContent = failure.message; else notice(failure.message); }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  });
}
function renderLogin() {
  if(authMode==='passkey'){renderPasskeyLogin(screen,bindForm,api,load,login=>{
    clearSession('패스키 등록이 완료되었습니다. 이제 패스키로 로그인 버튼을 눌러주세요.');
    screen.querySelector('#passkey-login input[name="login"]').value=login||'';
  });return;}
  screen.innerHTML = `<section class="card auth-card"><h1>로그인</h1><p class="muted">발급받은 계정으로 로그인하세요. 직원은 사번을 사용합니다.</p>
    <form id="login-form"><label>계정<input name="login" autocomplete="username" maxlength="30" required></label>
    <label>비밀번호<input name="password" type="password" autocomplete="current-password" maxlength="128" required></label>
    <p role="alert" class="task-error"></p><button class="primary" type="submit">로그인</button></form></section>`;
  bindForm('#login-form', async body => { await api('/api/login', body); await load(); });
}
function renderSetup() {
  me = null; state = null;
  requestPanels.clear();queuedWork=null;workqueuePanel=null;noticeBoardPanel=null;resetNavigation();
  account.replaceChildren();
  history.replaceState(null, '', '/setup');
  screen.innerHTML = `<section class="card auth-card"><h1>최초 관리자 설정</h1><p>온워크를 관리할 첫 계정을 만드세요. 최초 한 번만 생성할 수 있으며, 직원 계정은 이후 관리자 화면에서 등록합니다.</p>
    <form id="setup-form"><label>관리자 계정<input name="login" autocomplete="username" pattern="[A-Za-z0-9-]{1,30}" maxlength="30" required></label>
    <label>비밀번호 (12~128자)<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <label>비밀번호 확인<input name="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <p role="alert" class="task-error"></p><button class="primary" type="submit">관리자 계정 만들기</button></form></section>`;
  bindForm('#setup-form', async (body, form) => {
    if (body.password !== body.confirmation) throw Error('비밀번호 확인이 일치하지 않습니다.');
    try {
      await api('/api/setup', body);
      form.reset();
      clearSession('관리자 계정을 만들었습니다. 설정한 계정으로 로그인하세요.');
    } catch (error) {
      if (error.status !== 409) throw error;
      const setup = await api('/api/setup');
      if (setup.required) throw error;
      form.reset();
      clearSession('초기 설정이 이미 완료되었습니다. 관리자 계정으로 로그인하세요.');
    }
  });
}
function renderAccount() {
  account.innerHTML = `<span class="account-identity"><span class="account-avatar" aria-hidden="true">${esc(me.login.slice(0,1).toUpperCase())}</span><span class="account-name">${esc(me.login)}<span class="account-role">${me.role === 'admin' ? '관리자' : '직원'}</span></span></span><button class="secondary" id="refresh">새로고침</button><button class="secondary" id="logout">로그아웃</button>`;
  document.querySelector('#refresh').onclick = () => load().catch(error => notice(error.message));
  document.querySelector('#logout').onclick = async () => {
    if (hasDrafts(screen) && !confirm('작성 중인 내용이 있습니다. 내용을 버리고 로그아웃할까요?')) return;
    try { await api('/api/logout', {}); clearSession('로그아웃했습니다.'); }
    catch (error) { notice(error.message); }
  };
}
function renderPassword() {
  clearEnrollmentInvites();
  state = null;
  requestPanels.clear();queuedWork=null;workqueuePanel=null;noticeBoardPanel=null;resetNavigation();
  renderAccount();
  screen.innerHTML = `<section class="card auth-card"><h1>임시 비밀번호 변경</h1><p>계속하려면 본인만 아는 12~128자의 새 비밀번호를 설정하세요.</p><form id="password-form">
    <label>현재 비밀번호<input name="currentPassword" type="password" autocomplete="current-password" required></label>
    <label>새 비밀번호<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <label>새 비밀번호 확인<input name="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <p role="alert" class="task-error"></p><button class="primary">비밀번호 변경</button></form></section>`;
  bindForm('#password-form', async body => {
    if (body.password !== body.confirmation) throw Error('새 비밀번호가 일치하지 않습니다.');
    await api('/api/password', { currentPassword: body.currentPassword, password: body.password });
    clearSession('비밀번호를 변경했습니다. 새 비밀번호로 로그인하세요.');
  });
}
async function load({afterLogin=false} = {}) {
  const requestEpoch = ++epoch;
  const setup = await api('/api/setup');
  authMode = setup.authMode || 'password';
  if (requestEpoch !== epoch) return;
  if (location.origin !== setup.appOrigin) {
    me = null; state = null;
    requestPanels.clear();queuedWork=null;workqueuePanel=null;noticeBoardPanel=null;resetNavigation();
    account.replaceChildren();
    screen.innerHTML = `<section class="card auth-card"><h1>앱 접속 주소 확인</h1><p>현재 미리보기 주소가 서버에 설정된 주소와 다릅니다. 아래 주소를 별도 브라우저 탭에서 열어 주세요.</p><a href="${esc(setup.appOrigin)}/login" target="_blank" rel="noopener noreferrer">${esc(setup.appOrigin)}</a></section>`;
    return;
  }
  // Diagnose the real forwarded POST before asking for any credentials.
  try { await api('/api/origin-check', {}); }
  catch (error) {
    me = null; state = null; account.replaceChildren();
    requestPanels.clear();queuedWork=null;workqueuePanel=null;noticeBoardPanel=null;resetNavigation();
    screen.innerHTML = `<section class="card auth-card"><h1>접속 확인</h1><p role="alert">${esc(error.message)}</p><button class="primary" id="retry-origin">다시 확인</button></section>`;
    document.querySelector('#retry-origin').onclick = () => load().catch(failure => notice(failure.message));
    return;
  }
  if (requestEpoch !== epoch) return;
  if (setup.required) { renderSetup(); return; }
  let user;
  try { user = await api('/api/me', undefined, false, { preserveLoginForm: afterLogin }); }
  catch (error) {
    error.stage = 'session-check';
    if (afterLogin && error.status === 401) {
      error.code = 'SESSION_NOT_STORED';
      error.message = '기기 인증은 완료됐지만 로그인 세션을 확인하지 못했습니다. 앱 주소를 별도 탭에서 열고 사이트 쿠키가 허용되어 있는지 확인한 뒤 다시 로그인해주세요.';
    }
    throw error;
  }
  if (requestEpoch !== epoch) return;
  if (me && (me.id !== user.id || me.role !== user.role || me.employeeId !== user.employeeId)) {
    // Another tab may have switched the shared login cookie. Never restore
    // the previous account's panels or draft values into this account.
    clearEnrollmentInvites();requestPanels.clear();screen.replaceChildren();selectedDate='';resetNavigation();
    history.replaceState(null,'',location.pathname+'#home');
  }
  me = {...user,operations:me?.operations};
  renderAccount();
  if (me.mustChange) { renderPassword(); return; }
  let snapshot;
  try { snapshot = await api('/api/state'); }
  catch (error) { error.stage = 'state-load'; throw error; }
  if (requestEpoch !== epoch) return;
  const operationsContext=await api('/api/operations/context');
  if(requestEpoch!==epoch)return;
  if(JSON.stringify(me.operations)!==JSON.stringify(operationsContext.permissions))requestPanels.clear();
  me.operations=operationsContext.permissions;
  state = snapshot;
  selectedDate ||= state.today;
  history.replaceState(null, '', (me.role === 'admin' ? '/admin' : '/employee') + location.hash);
  try { render(); notice(''); }
  catch {
    throw Object.assign(Error('로그인은 완료됐지만 업무 화면을 표시하지 못했습니다. 상단 새로고침 버튼을 눌러주세요.'), { code: 'CLIENT_RUNTIME_ERROR', stage: 'screen-render' });
  }
}
function render() {
  if (!me || !state) return;
  const drafts = captureDrafts(screen);workqueuePanel=null;noticeBoardPanel=null;
  const legacyOpen = Boolean(screen.querySelector('.legacy-production[open]'));
  if (me.role === 'admin') renderAdmin(); else renderEmployee();
  if (!me || !state) return;
  screen.insertAdjacentHTML('beforeend', `<div data-page="requests" hidden>${heading('근무 신청',me.role==='admin'?'직원의 신청을 검토하고 처리 이력을 확인하세요.':'내 근무 변경 신청과 처리 이력을 확인하세요.')}<div data-request-slot="requests"></div></div>${me.role==='admin'?`<div data-page="reports" hidden>${heading('통계·보고서','직원별 월간·연간 기록을 조회하세요.')}<div data-request-slot="attendance-report"></div><div data-request-slot="report"></div></div>`:''}<div data-page="settings" hidden>${heading('설정','현재 로그인한 계정과 앱 정보')}<section class="card"><h2>내 계정</h2><dl class="account-details"><div><dt>계정</dt><dd>${esc(me.login)}</dd></div><div><dt>권한</dt><dd>${me.role==='admin'?'관리자':'직원'}</dd></div><div><dt>로그인 방식</dt><dd>${authMode==='passkey'?'패스키 · 기기 PIN 또는 생체인증':'비밀번호'}</dd></div><div><dt>시간 기준</dt><dd>한국 시간 (Asia/Seoul)</dd></div></dl><div class="employee-actions"><button type="button" class="secondary" id="settings-refresh">최신 자료 불러오기</button><button type="button" class="secondary" id="settings-logout">로그아웃</button></div></section>${me.role==='admin'?'<div data-request-slot="notices-admin"></div><div data-request-slot="test-reset"></div>':''}</div>`);
  screen.querySelector('[data-page="production"] .page-heading').insertAdjacentHTML('afterend','<div data-request-slot="ops-production"></div>');
  for(const [key,label] of [['materials','자재 관리'],['quality','품질 관리']])if(me.operations?.[key])screen.insertAdjacentHTML('beforeend',`<div data-page="${key}" hidden>${heading(label,key==='materials'?'LOT별 입출고·재고와 처리 이력':'검사 결과와 부적합 LOT 관리')}<div data-request-slot="ops-${key}"></div></div>`);
  if(me.role==='admin')screen.querySelector('[data-page="settings"]').insertAdjacentHTML('beforeend','<div data-request-slot="ops-settings"></div>');
  if(me.role==='admin'&&authMode==='passkey')screen.querySelector('[data-page="settings"] .card').insertAdjacentHTML('afterend','<div data-request-slot="admin-accounts"></div>');
  for (const [mode,panel] of requestPanels) {
    const slot=screen.querySelector(`[data-request-slot="${mode}"]`);
    if (slot) {slot.append(panel.root);panel.refresh({employees:state.employees,today:state.today,tasks:state.tasks});}
  }
  restoreDrafts(screen,drafts);
  const legacy=screen.querySelector('.legacy-production');
  if(legacy&&(legacyOpen||drafts.has('production-form')))legacy.open=true;
  const quantityForm=screen.querySelector('#production-form');
  if(quantityForm){
    const preview=quantityForm.querySelector('[data-quantity-preview]');
    const sync=()=>{
      const good=Number(quantityForm.elements.good.value),bad=Number(quantityForm.elements.bad.value);
      preview.textContent=quantityForm.elements.good.value!==''&&quantityForm.elements.bad.value!==''&&Number.isSafeInteger(good)&&Number.isSafeInteger(bad)&&good>=0&&bad>=0?`이번에 기록할 수량: 양품 ${good.toLocaleString('ko-KR')} + 불량 ${bad.toLocaleString('ko-KR')} = 총 ${(good+bad).toLocaleString('ko-KR')}개`:'양품과 불량을 0 이상의 정수로 입력하세요.';
    };
    quantityForm.addEventListener('input',sync);sync();
  }
  document.querySelector('#settings-refresh').onclick=()=>document.querySelector('#refresh').click();
  document.querySelector('#settings-logout').onclick=()=>document.querySelector('#logout').click();
  mountNavigation(me,page=>{
    notice('');
    if(page==='home'){if(noticeBoardPanel)noticeBoardPanel.refresh();else{const root=screen.querySelector('[data-notice-board]');if(root)noticeBoardPanel=mountNoticeBoard({root,api,me,onManage:()=>{location.hash='settings';}});}if(workqueuePanel)workqueuePanel.refresh();else{const root=screen.querySelector('[data-workqueue]');if(root)workqueuePanel=mountWorkqueue({root,api,me,onOpen:(page,filter)=>{queuedWork={page,filter};location.hash=page;}});}}
    for(const mode of page==='requests'?['requests']:page==='reports'?['attendance-report','report']:page==='settings'&&me.role==='admin'?['notices-admin',...(authMode==='passkey'?['admin-accounts']:[]),'ops-settings','test-reset']:page==='production'?['ops-production']:['materials','quality'].includes(page)?['ops-'+page]:[]){
      if(requestPanels.has(mode))continue;
      const root=document.createElement('div');
      screen.querySelector(`[data-request-slot="${mode}"]`).append(root);
      const mount=mode==='notices-admin'?mountNoticeManager:mode==='admin-accounts'?mountAdminAccounts:mode.startsWith('ops-')?mountOperations:mode==='test-reset'?mountTestDataReset:mode==='attendance-report'?mountAttendanceReports:mountWorkRequests;
      const controller=mount({root,api,me,tasks:state.tasks,employees:state.employees,today:state.today,mode,onChange:async()=>{if(mode==='notices-admin'){noticeBoardPanel?.refresh();return;}if(mode.startsWith('ops-')){await load();return;}if(mode==='test-reset'){await load();notice('선택한 테스트 기록을 삭제했습니다.');return;}requestPanels.get('report')?.refresh();requestPanels.get('attendance-report')?.refresh();}});
      requestPanels.set(mode,{root,...controller});
    }
    if(queuedWork?.page===page){const requested=queuedWork;queuedWork=null;requestPanels.get(page==='requests'?'requests':'ops-'+page)?.applyFilter?.(requested.filter);}
  });
}
async function save(path, body, message, form) {
  await api(path, body);
  acceptForm(form);
  await load();
  notice(message);
}
function stat(label, value) { return `<div class="stat"><span>${label}</span><strong>${value.toLocaleString('ko-KR')}</strong></div>`; }
function attendanceLabel(record) { return !record ? '미출근' : !record.out ? '근무 중' : needsReview(record) ? '야근 검토' : '퇴근 완료'; }
function attendanceBadge(record) { return `<span class="badge ${!record?'neutral':!record.out?'green':needsReview(record)?'amber':'neutral'}">${attendanceLabel(record)}</span>`; }
function heading(title,description) { return `<div class="page-heading"><div><h1 tabindex="-1">${title}</h1><p>${esc(description)}</p></div></div>`; }
function homeMetric(label,value,{unit='',icon='reports',tone='',status=false}={}) {
  const display=typeof value==='number'?value.toLocaleString('ko-KR'):value;
  return `<div class="stat ${tone}"><span>${esc(label)}</span><span class="metric-icon" aria-hidden="true">${navIcon(icon)}</span><strong${status?' class="status-value"':''}>${esc(display)}${unit?`<small>${esc(unit)}</small>`:''}</strong></div>`;
}
function home(person) {
  const admin=me.role==='admin',today=state.attendance.filter(r=>r.date===state.today),sum=totals(state.production,state.today);
  const metrics=[
    admin?homeMetric('출근 인원',today.length,{unit:'명',icon:'employees'}):homeMetric('내 출퇴근',attendanceLabel(today[0]),{icon:'attendance',status:true}),
    homeMetric('양품',sum.good,{unit:'개',icon:'production',tone:'metric-good'}),
    homeMetric('불량',sum.bad,{unit:'개',icon:'quality',tone:'metric-bad'}),
    admin?homeMetric('야근 검토',today.filter(needsReview).length,{unit:'건',icon:'requests',tone:'metric-review'}):homeMetric('기본집계 시작',attendanceStartTime(today[0])?.slice(0,5)||'—',{icon:'attendance'}),
  ].join('');
  const links=menuItems.filter(item=>['attendance','production','materials','quality','requests',...(admin?['employees','reports']:[])].includes(item.id)&&(!item.permission||me.operations?.[item.permission])).map(item=>`<a href="#${item.id}"><span class="quick-icon" aria-hidden="true">${navIcon(item.id)}</span><span class="quick-content"><strong>${item.label}</strong><span class="quick-description">${item.description||({employees:'직원 정보와 계정 관리',reports:'월간·연간 내역 조회',materials:'도번으로 입고 · 재고 확인',quality:'AS 납품 검사 · 부품 입고 검사'}[item.id]||'업무 화면 열기')}</span></span><span class="quick-arrow" aria-hidden="true">›</span></a>`).join('');
  return `<div data-page="home" hidden>${heading('홈',`${person?person.name+' · ':''}${state.today} 오늘의 업무 현황`)}<section class="card announcement-board" data-notice-board></section><section class="card overview-card"><div class="section-heading"><h2>오늘의 현황</h2><span class="overview-date">${navIcon('attendance')}한국 시간 기준</span></div><div class="home-stats">${metrics}</div></section><section class="card" data-workqueue></section><section class="card"><h2>자주 쓰는 기능</h2><div class="quick-links">${links}</div></section></div>`;
}
function renderEmployee() {
  const person = state.employees.find(item => item.id === me.employeeId);
  if (!person) { clearSession('직원 정보를 확인할 수 없습니다.'); return; }
  const today = state.attendance.find(item => item.date === state.today);
  const open = state.attendance.find(item => !item.out);
  const sum = totals(state.production, state.today);
  screen.innerHTML = `${home(person)}<div data-page="attendance" hidden>${heading('출퇴근',`${person.name} · ${person.number} · ${person.team}`)}<section class="card"><div class="section-heading"><h2>오늘 출퇴근</h2>${attendanceBadge(today)}</div><div class="clock-pair"><div><span>출근 · 기본집계 시작</span><strong>${time(attendanceStartTime(today))}</strong><span>실제 출근 ${time(today?.in)}</span></div><div><span>퇴근</span><strong>${time(today?.out)}</strong></div></div>
    ${open && open.date !== state.today ? `<p>${esc(open.date)}의 미퇴근 기록이 있습니다.</p>` : ''}
    <form id="attendance-form"><div class="button-pair"><button class="primary" name="action" value="in" ${today || open ? 'disabled' : ''}>출근하기</button><button class="secondary" name="action" value="out" ${open ? '' : 'disabled'}>퇴근하기</button></div><p role="alert" class="task-error"></p></form><p class="small">로그인한 본인의 기록을 서버 시각으로 저장합니다.</p></section>
    <section class="card"><h2>내 출퇴근 기록</h2>${state.attendance.slice().reverse().map(record => `<div class="history-row"><strong>${esc(record.date)}</strong><span>집계 출근 ${time(attendanceStartTime(record))} (실제 ${time(record.in)}) · 퇴근 ${record.outDate && record.outDate !== record.date ? esc(record.outDate) : ''} ${time(record.out)}</span>${attendanceBadge(record)}</div>`).join('') || '<p class="empty">기록이 없습니다.</p>'}</section>
</div><div data-page="production" hidden>${heading('생산 관리','작업 수량을 입력하고 내 생산 기록을 확인하세요.')}    <details class="card legacy-production"><summary><strong>간단 수량 기록</strong><span>품목·LOT 미연결 · 필요한 경우에만 사용</span></summary><p class="inline-note">위 품목·LOT 생산과 이 입력 중 하나만 사용하세요. 같은 수량을 두 곳에 입력하면 생산량이 중복됩니다.</p><div class="stats">${stat('오늘 양품', sum.good)}${stat('오늘 불량', sum.bad)}</div>
    <form id="production-form"><label>작업<select name="taskId" required>${state.tasks.map(task => `<option value="${esc(task.id)}">${esc(task.name)}</option>`).join('')}</select></label>
    <div class="quantity-grid"><label>양품 수량<input name="good" type="number" inputmode="numeric" min="0" max="999999" step="1" value="0" aria-describedby="quantity-preview" required></label><label>불량 수량<input name="bad" type="number" inputmode="numeric" min="0" max="999999" step="1" value="0" aria-describedby="quantity-preview" required></label></div>
    <p id="quantity-preview" class="quantity-preview" data-quantity-preview role="status" aria-live="polite"></p><p role="alert" class="task-error"></p><button class="primary" ${state.tasks.length ? '' : 'disabled'}>수량 기록하기</button></form></details>
    <section class="card"><h2>내 생산 기록</h2>${state.production.slice().reverse().map(record => `<div class="history-row"><div><strong>${esc(record.task)}</strong><p>${esc(record.date)} · ${time(record.time)}</p></div><span>양품 ${record.good} · 불량 ${record.bad}</span></div>`).join('') || '<p class="empty">기록이 없습니다.</p>'}</section></div>`;
  const form = document.querySelector('#attendance-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const action = event.submitter.value;
    const buttons = [...form.querySelectorAll('button')];
    const disabled = buttons.map(button => button.disabled);
    buttons.forEach(button => { button.disabled = true; });
    try { await save('/api/attendance', { action }, action === 'in' ? '출근을 기록했습니다.' : '퇴근을 기록했습니다.'); }
    catch (error) { if (form.isConnected) form.querySelector('[role="alert"]').textContent = error.message; }
    finally { buttons.forEach((button, i) => { button.disabled = disabled[i]; }); }
  };
  let requestKey = crypto.randomUUID();
  bindForm('#production-form', async (body,form) => {
    await api('/api/production', { ...body, requestKey });
    requestKey = crypto.randomUUID();
    acceptForm(form);
    await load(); notice('생산량을 저장했습니다.');
  });
}
function renderAdmin() {
  const records = state.attendance.filter(record => record.date === selectedDate);
  const sum = totals(state.production, selectedDate);
  const dateField = `<label class="date-filter">조회 날짜<input class="admin-date" type="date" value="${esc(selectedDate)}"></label>`;
  screen.innerHTML = `${home()}<div data-page="attendance" hidden>${heading('출퇴근','날짜별 직원 출퇴근 기록')}${dateField}
    <section class="card"><h2>직원별 출퇴근</h2><div class="table-wrap"><table><thead><tr><th>직원</th><th>기본집계 시작 / 실제 출근</th><th>퇴근</th><th>상태</th></tr></thead><tbody>${state.employees.map(person => {
      const record=records.find(item=>item.employeeId===person.id);
      return `<tr><td>${esc(person.name)}<span class="team">${esc(person.number)} · ${esc(person.team)}${person.active?'':' · 퇴사'}</span></td><td>${time(attendanceStartTime(record))}<span class="team">실제 ${time(record?.in)}</span></td><td>${record?.outDate&&record.outDate!==record.date?esc(record.outDate):''} ${time(record?.out)}</td><td>${attendanceBadge(record)}</td></tr>`;
    }).join('')||'<tr><td colspan="4">등록된 직원이 없습니다.</td></tr>'}</tbody></table></div></section></div>
    <div data-page="employees" hidden>${heading('직원 관리','직원 정보와 계정 관리')}
    <section class="card"><h2>직원 관리</h2><p>${authMode === 'passkey' ? '직원에게 일회용 등록권을 전달하면 본인의 기기에 패스키를 등록할 수 있습니다. 계정 발급과 복구에는 관리자 패스키 재인증이 필요합니다.' : '사번이 로그인 계정이 됩니다. 임시 비밀번호는 첫 로그인 후 변경해야 합니다.'}</p>
    <form id="add-employee-form" class="employee-form">${employeeFields()}${authMode === 'passkey' ? '' : '<label>임시 비밀번호<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>'}${reasonField()}<button class="primary">직원 추가</button><p role="alert" class="task-error"></p></form>
    <div class="employee-list">${state.employees.map(person => `<form class="employee-form edit-employee-form" data-id="${esc(person.id)}" data-version="${person.version}"><div class="employee-status"><strong>${esc(person.name)} · ${person.active ? '재직' : '퇴사'}</strong></div>${employeeFields(person)}${reasonField()}<div class="employee-actions"><button class="secondary">정보 수정</button><button class="secondary toggle-employee" type="button">${person.active ? '퇴사 처리' : '다시 활성화'}</button></div><p role="alert" class="task-error"></p></form><form class="employee-form reset-password-form" data-id="${esc(person.id)}" data-version="${person.version}">${authMode === 'passkey' ? `<label><input name="identityConfirmed" type="checkbox" required> ${esc(person.number)} 직원의 본인을 직접 확인했습니다.</label>${reasonField()}<button class="secondary">분실 패스키 복구</button><p class="small">기존 패스키와 모든 세션을 폐기하고 일회용 등록권을 발급합니다.</p>` : `<label>${esc(person.number)} 새 임시 비밀번호<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label><label>임시 비밀번호 확인<input name="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>${reasonField()}<button class="secondary">비밀번호 재설정</button><p class="small">이 직원의 모든 로그인 세션이 종료되며, 다음 로그인 시 비밀번호를 변경해야 합니다.</p>`}<p role="alert" class="task-error"></p></form>`).join('')}</div></section>
    </div><div data-page="production" hidden>${heading('생산 관리','직원별 생산량과 작업 종류 관리')}${dateField}
    <div class="stats">${stat('양품 합계',sum.good)}${stat('불량 합계',sum.bad)}</div>
    <section class="card"><h2>직원별 생산량</h2><div class="table-wrap"><table><thead><tr><th>직원</th><th>양품</th><th>불량</th></tr></thead><tbody>${state.employees.map(person=>{const sum=totals(state.production,selectedDate,person.id);return `<tr><td>${esc(person.name)}<span class="team">${esc(person.number)} · ${esc(person.team)}</span></td><td>${sum.good}</td><td>${sum.bad}</td></tr>`;}).join('')||'<tr><td colspan="3">등록된 직원이 없습니다.</td></tr>'}</tbody></table></div></section>
    <section class="card"><h2>작업 종류 관리</h2><form id="add-task-form" class="task-form"><label>새 작업 이름<input name="name" maxlength="40" required></label>${reasonField()}<button class="primary">작업 추가</button><p role="alert" class="task-error"></p></form>
    ${state.tasks.map(task => `<form class="task-form edit-task-form" data-id="${esc(task.id)}" data-version="${task.version}"><label>작업 이름<input name="name" value="${esc(task.name)}" maxlength="40" required></label>${reasonField()}<button class="secondary">이름 수정</button><p role="alert" class="task-error"></p></form>`).join('')}</section></div>`;
  screen.querySelectorAll('.admin-date').forEach(input=>input.onchange=event=>{if(event.target.value){selectedDate=event.target.value;render();}});
  bindForm('#add-employee-form', async (body,form) => {
    if (authMode !== 'passkey') return save('/api/admin/employee', body, '직원 계정을 추가했습니다.',form);
    const authorization = await authorizePasskeyOperation(api, 'create', body);
    const result = await api('/api/admin/employee', { ...body, authorization });
    acceptForm(form); await load(); showEnrollmentInvite(result);
  });
  document.querySelectorAll('.edit-employee-form').forEach((form, i) => {
    const person = state.employees[i];
    bindForm(`.edit-employee-form[data-id="${person.id}"]`, (body,form) => save('/api/admin/employee', { ...body, id: person.id, version:Number(form.dataset.version) }, '직원 정보를 수정했습니다.',form));
    form.querySelector('.toggle-employee').onclick = async event => {
      if (!form.reportValidity()) return;
      event.target.disabled = true;
      try { await save('/api/admin/employee-status', { id: person.id, version:Number(form.dataset.version), active: !person.active, reason: values(form).reason }, '재직 상태를 변경했습니다.',form); }
      catch (error) { if (form.isConnected) form.querySelector('[role="alert"]').textContent = error.message; }
      finally { event.target.disabled = false; }
    };
  });
  state.employees.forEach(person => bindForm(`.reset-password-form[data-id="${person.id}"]`, async (body, form) => {
    if (authMode === 'passkey') {
      const details = { id: person.id, version:Number(form.dataset.version), reason: body.reason, identityConfirmed: body.identityConfirmed === 'on' };
      const authorization = await authorizePasskeyOperation(api, 'recover', details);
      const result = await api('/api/admin/passkeys/recover', { ...details, authorization });
      form.reset(); acceptForm(form); await load(); showEnrollmentInvite(result); return;
    }
    if (body.password !== body.confirmation) throw Error('임시 비밀번호 확인이 일치하지 않습니다.');
    await api('/api/admin/reset-password', { id: person.id, password: body.password, reason: body.reason });
    form.reset(); acceptForm(form);
    await load();
    notice('임시 비밀번호를 재설정했습니다. 직원에게 안전하게 전달하세요.');
  }));
  bindForm('#add-task-form', (body,form) => save('/api/admin/task', body, '작업을 추가했습니다.',form));
  state.tasks.forEach(task => bindForm(`.edit-task-form[data-id="${task.id}"]`, (body,form) => save('/api/admin/task', { ...body, id: task.id, version:Number(form.dataset.version) }, '작업 이름을 수정했습니다.',form)));
}
function employeeFields(person = {}) {
  return `<label>이름<input name="name" value="${esc(person.name)}" maxlength="40" required></label><label>사번<input name="number" value="${esc(person.number)}" pattern="[A-Za-z0-9-]{1,30}" maxlength="30" required></label><label>소속 팀<input name="team" value="${esc(person.team)}" maxlength="40" required></label>`;
}
function reasonField() { return '<label>변경 사유<input name="reason" maxlength="500" required></label>'; }
document.querySelector('.brand').addEventListener('click',event=>{if(me&&state){event.preventDefault();location.hash='home';}});
window.addEventListener('beforeunload',event=>{if(me&&state&&hasDrafts(screen)){event.preventDefault();event.returnValue='';}});
window.addEventListener('pageshow', event => { if (event.persisted) { state = null; screen.replaceChildren(); load().catch(error => notice(error.message)); } });
window.addEventListener('error', () => reportAuthFailure('client-runtime', {code:'CLIENT_RUNTIME_ERROR'}));
window.addEventListener('unhandledrejection', () => reportAuthFailure('client-runtime', {code:'CLIENT_RUNTIME_ERROR'}));
load().catch(error => {
  if (!me) renderLogin();
  notice(error.message);
});
