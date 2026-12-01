import {captureDrafts} from './drafts.js';

const controllers=new WeakMap();
const scopeBindings=new WeakMap();
const fieldNames={
  'new-production':['drawing','taskId','process','lotCode','good','bad','note'],
  'material-receipt':['drawing','supplier','lotCode','quantity','reason','keepContext'],
  'as-delivery':['drawing','customer','lotCode','quantity','reason','dueDate','keepContext'],
  'work-request':['type','startDate','endDate','allDay','startTime','endTime','reason'],
};
const stamp=value=>new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false});
const canonical=value=>JSON.stringify(value,(_key,entry)=>entry&&typeof entry==='object'&&!Array.isArray(entry)?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a<b?-1:a>b?1:0)):entry);
function inputFields(form,kind) {
  const fields={};
  for(const name of fieldNames[kind]||[]) {
    const field=form.elements.namedItem(name);
    if(field&&typeof field.value==='string')fields[name]=field.type==='checkbox'?String(field.checked):field.value;
  }
  return fields;
}
function changed(form,baseline,kind) {
  return captureDrafts(form.parentElement).has(form.id)||JSON.stringify(inputFields(form,kind))!==baseline;
}

// Explicit server-side drafts only. No browser storage and no automatic submit.
export function attachSavedDrafts({form,api,kind,scope=form,expectedUserId,isBusy=()=>false,onRestore=()=>{}}) {
  if(!form||!fieldNames[kind]||typeof expectedUserId!=='string'||!expectedUserId)return null;
  if(controllers.has(form))return controllers.get(form);
  let version=0,known=false,exists=false,pending=false,discovering=true,disposed=false,serial=0,identityMismatch=false;
  const baseline=JSON.stringify(inputFields(form,kind));
  if(!scopeBindings.has(scope))scopeBindings.set(scope,new Map());
  const bindings=scopeBindings.get(scope);
  // An in-app redraw can retain the current entry. A different new entry cannot
  // inherit its predecessor's right to clear a saved draft.
  let binding=bindings.get(kind);
  if(binding&&(binding.ownerId!==expectedUserId||binding.signature!==baseline)){bindings.delete(kind);binding=null;}
  const bindVersion=value=>{binding={ownerId:expectedUserId,version:value,signature:JSON.stringify(inputFields(form,kind))};bindings.set(kind,binding);};
  const track=()=>{if(binding&&bindings.get(kind)===binding)binding.signature=JSON.stringify(inputFields(form,kind));};
  form.addEventListener('input',track);form.addEventListener('change',track);
  const group=document.createElement('div');group.className='saved-drafts wide';
  group.innerHTML='<div class="saved-draft-actions"><button type="button" class="secondary" data-draft-save>임시 저장</button><button type="button" class="secondary" data-draft-load>불러오기</button><button type="button" class="secondary" data-draft-delete>삭제</button></div><p class="small">본인 계정에 7일간 불러올 수 있도록 보관합니다. 임시 저장은 업무 등록·신청이 아닙니다.</p><p class="small" role="status" aria-live="polite" data-saved-draft-message></p>';
  form.append(group);
  const buttons=[...group.querySelectorAll('button')],message=group.querySelector('[data-saved-draft-message]');
  const connected=()=>!disposed&&form.isConnected&&group.isConnected;
  const unavailable=()=>identityMismatch||pending||discovering||isBusy()||form.getAttribute('aria-busy')==='true'||Boolean(form.closest('[aria-busy="true"]'));
  function say(value){if(connected())message.textContent=value;}
  function paint(){if(!connected())return;buttons.forEach(button=>button.disabled=identityMismatch||pending||discovering||button.hasAttribute('data-draft-delete')&&!exists);group.setAttribute('aria-busy',String(pending));}
  function verifyOwner(result){
    if(result.ownerId!==expectedUserId){identityMismatch=true;known=false;throw Error('로그인 계정이 변경되었습니다. 상단 새로고침 후 다시 시도하세요.');}
    return result;
  }
  function remember(result){verifyOwner(result);version=result.version;known=true;exists=Boolean(result.draft);}
  async function fetchDraft(){return verifyOwner(await api('/api/operations/drafts?'+new URLSearchParams({kind})));}
  async function run(action) {
    if(!connected()||unavailable())return;
    pending=true;paint();
    try{await action();}
    catch(error){say(error.message||'임시 저장을 처리하지 못했습니다. 다시 시도하세요.');}
    finally{pending=false;paint();}
  }
  buttons[0].onclick=()=>run(async()=>{
    if(!known){remember(await fetchDraft());if(!connected())return;}
    const fields=inputFields(form,kind);
    const result=await api('/api/operations/drafts',{kind,expectedOwnerId:expectedUserId,action:'save',version,fields});
    if(!connected())return;
    remember(result);bindVersion(result.version);
    say(`임시 저장했습니다. ${stamp(result.draft.updatedAt)} · ${stamp(result.draft.expiresAt)}까지 불러올 수 있습니다.`);
  });
  buttons[1].onclick=()=>run(async()=>{
    const result=await fetchDraft();if(!connected())return;
    remember(result);
    if(!result.draft){say('불러올 임시 저장이 없습니다.');return;}
    if(changed(form,baseline,kind)&&!confirm('현재 작성 중인 내용을 임시 저장한 내용으로 바꿀까요?')){say('불러오기를 취소했습니다. 현재 입력을 유지합니다.');return;}
    for(const name of fieldNames[kind]) {
      if(!Object.hasOwn(result.draft.fields,name))continue;
      const field=form.elements.namedItem(name);if(!field)continue;
      if(field.type==='checkbox')field.checked=result.draft.fields[name]==='true';
      else field.value=result.draft.fields[name];
      if(field.value||field.checked){let parent=field.parentElement;while(parent&&parent!==form){if(parent.tagName==='DETAILS')parent.open=true;parent=parent.parentElement;}}
      // Drawing lookup may supply defaults. Restore the saved supplier afterwards.
      field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));
    }
    bindVersion(result.version);onRestore(form);
    say(`임시 저장한 내용을 불러왔습니다. 도번·날짜·수량을 확인한 뒤 등록하세요. 저장 시각 ${stamp(result.draft.updatedAt)}`);
  });
  buttons[2].onclick=()=>run(async()=>{
    if(!exists)return;
    if(!confirm('서버에 임시 저장한 내용을 삭제할까요? 현재 입력칸의 내용은 유지됩니다.'))return;
    const result=await api('/api/operations/drafts',{kind,expectedOwnerId:expectedUserId,action:'delete',version});
    if(!connected())return;remember(result);if(bindings.get(kind)===binding)bindings.delete(kind);binding=null;say('임시 저장을 삭제했습니다. 현재 입력은 유지합니다.');
  });
  const blockDuringDraft=event=>{if(pending){event.preventDefault();event.stopImmediatePropagation();say('임시 저장 작업이 끝난 뒤 등록해 주세요.');}};
  form.addEventListener('submit',blockDuringDraft,true);
  const controller={
    async requestKey(body){
      if(kind==='work-request')return null;
      if(!connected()||identityMismatch||!binding||binding.ownerId!==expectedUserId||bindings.get(kind)!==binding)return null;
      // Bind retries to the explicitly saved/restored draft and exact submission.
      // A new browser session restoring the same version derives the same key;
      // changed input derives another key. No request key is stored in the draft.
      const bound=binding;
      const payload=canonical({ownerId:expectedUserId,kind,version:bound.version,body});
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload));
      if(!connected()||identityMismatch||binding!==bound||bindings.get(kind)!==bound)throw Error('입력 상태가 변경되었습니다. 현재 내용을 확인한 뒤 다시 등록하세요.');
      return 'draft-'+[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    },
    async clearAfterSubmit(){
      // Merely discovering an older draft does not bind it to this submission.
      if(!connected()||identityMismatch||!binding||binding.ownerId!==expectedUserId||bindings.get(kind)!==binding)return {cleared:false};
      const submittedVersion=binding.version;bindings.delete(kind);binding=null;++serial;
      try{
        const result=verifyOwner(await api('/api/operations/drafts',{kind,expectedOwnerId:expectedUserId,action:'delete',version:submittedVersion}));
        if(connected()){remember(result);paint();}
        return {cleared:true};
      }catch(error){
        return {cleared:false,reason:error.status===409?'다른 화면에서 바뀐 임시 저장은 그대로 보관했습니다.':'업무는 등록됐지만 임시 저장을 지우지 못했습니다. 같은 내용을 다시 등록하지 마세요.'};
      }
    },
    destroy(){disposed=true;form.removeEventListener('submit',blockDuringDraft,true);form.removeEventListener('input',track);form.removeEventListener('change',track);group.remove();controllers.delete(form);},
  };
  controllers.set(form,controller);
  // Status discovery never overwrites typed input. Retry remains possible via Load.
  paint();
  const discovery=serial;
  fetchDraft().then(result=>{if(!connected()||discovery!==serial)return;remember(result);say(result.draft?`임시 저장한 내용이 있습니다. ${stamp(result.draft.updatedAt)}`:'임시 저장한 내용이 없습니다.');}).catch(error=>{if(connected()&&discovery===serial){known=false;say(error.message||'임시 저장 상태를 확인하지 못했습니다. 불러오기를 눌러 다시 확인하세요.');}}).finally(()=>{discovering=false;paint();});
  return controller;
}
export async function clearSavedDraft(form) {
  return controllers.get(form)?.clearAfterSubmit()||{cleared:false};
}

export async function savedDraftRequestKey(form,body) {
  return controllers.get(form)?.requestKey(body)||null;
}
