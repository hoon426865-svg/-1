export const menuItems = [
  {id:'home',label:'홈',group:'workspace',description:'오늘의 현황과 자주 쓰는 기능'},
  {id:'attendance',group:'operations',label:'출퇴근',description:'출근·퇴근 기록 확인'},
  {id:'production',group:'operations',label:'생산 관리',description:'작업과 생산량 관리'},
  {id:'materials',group:'operations',label:'자재 관리',permission:'materials'},
  {id:'quality',group:'operations',label:'품질 관리',permission:'quality'},
  {id:'requests',group:'management',label:'근무 신청',description:'신청과 처리 이력'},
  {id:'employees',group:'management',label:'직원 관리',admin:true},
  {id:'reports',group:'management',label:'통계·보고서',admin:true},
  {id:'settings',group:'management',label:'설정',description:'계정과 로그인 정보'},
];
const groups = [
  {id:'workspace',label:'워크스페이스'},
  {id:'operations',label:'현장 업무'},
  {id:'management',label:'회사 관리'},
];
const iconPaths = {
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z"/>',
  attendance:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5"/>',
  production:'<path d="M3 21V10l6 3V8l6 4V3h5l1 18ZM7 17h1m4 0h1m4 0h1"/>',
  materials:'<path d="m3 7 9-4 9 4v10l-9 4-9-4Zm0 0 9 5 9-5m-9 5v9M7.5 5l9 5v4"/>',
  quality:'<path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6Zm-4 9 3 3 5-6"/>',
  requests:'<path d="M14 3H5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9Zm0 0v6h6M8 13h8m-8 4h5"/>',
  employees:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2m2-15a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 4v2"/>',
  reports:'<path d="M4 3v18h17M9 17v-5m5 5V7m5 10V4"/>',
  settings:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
};
export const navIcon = id => `<svg class="nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${iconPaths[id] || ''}</svg>`;
const nav = document.querySelector('#app-navigation');
const locationLabel = document.querySelector('#workspace-location');
const toggle = document.querySelector('#menu-toggle');
const backdrop = document.querySelector('#menu-backdrop');
let allowed = [], active = 'home', onSelect = () => {};
function closeMenu(returnFocus=false) {
  document.body.classList.remove('menu-open');
  toggle.setAttribute('aria-expanded','false');
  backdrop.hidden = true;
  document.querySelector('main').inert = false;
  if (returnFocus) toggle.focus();
}
function select(focus=false) {
  if (!allowed.length) return;
  const requested = location.hash.slice(1);
  active = allowed.some(item => item.id === requested) ? requested : 'home';
  if (requested !== active) history.replaceState(null,'',location.pathname+location.search+'#'+active);
  for (const panel of document.querySelectorAll('[data-page]')) panel.hidden = panel.dataset.page !== active;
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash === '#'+active) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  closeMenu();
  const current = allowed.find(item => item.id === active);
  document.title = `${current.label} · 온워크`;
  if (locationLabel) {
    locationLabel.hidden = false;
    locationLabel.querySelector('.workspace-section').textContent = groups.find(group => group.id === current.group).label;
    locationLabel.querySelector('#workspace-page').textContent = current.label;
  }
  onSelect(active);
  if (focus) {
    const heading=document.querySelector(`[data-page="${active}"] h1`);
    heading?.focus({preventScroll:true});
    window.scrollTo({top:0,behavior:'instant'});
  }
}
export function mountNavigation(me, callback=()=>{}) {
  allowed = menuItems.filter(item => (!item.admin || me.role === 'admin') && (!item.permission || me.operations?.[item.permission]));
  onSelect = callback;
  nav.innerHTML = groups.map(group => {
    const items = allowed.filter(item => item.group === group.id);
    return items.length ? `<div class="nav-group"><p class="nav-caption">${group.label}</p>${items.map(item => `<a href="#${item.id}">${navIcon(item.id)}<span class="nav-label">${item.label}</span><span class="nav-chevron" aria-hidden="true">›</span></a>`).join('')}</div>` : '';
  }).join('') + `<p class="nav-footnote">${me.role==='admin'?'관리자':'직원'} 화면 · 한국 시간 기준</p>`;
  nav.hidden = false; toggle.hidden = false;
  document.body.classList.add('has-navigation');
  select();
}
export function resetNavigation() {
  allowed=[];onSelect=()=>{};closeMenu();
  nav.replaceChildren();nav.hidden=true;toggle.hidden=true;
  if (locationLabel) {
    locationLabel.hidden = true;
    locationLabel.querySelector('.workspace-section').textContent = '';
    locationLabel.querySelector('#workspace-page').textContent = '';
  }
  document.body.classList.remove('has-navigation');
  document.title='온워크 · 출퇴근과 생산 기록';
}
toggle.addEventListener('click',()=>{
  const open=toggle.getAttribute('aria-expanded')!=='true';
  document.body.classList.toggle('menu-open',open);
  toggle.setAttribute('aria-expanded',String(open));backdrop.hidden=!open;
  document.querySelector('main').inert=open;
  if(open) nav.querySelector('[aria-current="page"]')?.focus();
});
backdrop.addEventListener('click',()=>closeMenu(true));
document.querySelector('.skip-link').addEventListener('click',event=>{event.preventDefault();closeMenu();document.querySelector('#screen').focus();});
nav.addEventListener('click',event=>{if(event.target.closest('a')?.hash==='#'+active) {closeMenu();select(true);}});
window.addEventListener('hashchange',()=>select(true));
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&document.body.classList.contains('menu-open'))closeMenu(true);});
window.matchMedia('(min-width: 901px)').addEventListener('change',()=>closeMenu());
