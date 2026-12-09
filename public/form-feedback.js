// Field feedback does not change values, custom validity, drafts or submit data.
const bindings = new WeakMap();
const feedback = new WeakMap();
let sequence = 0;
const controls = form => [...form.querySelectorAll('input,select,textarea')];
const eligible = field => field.willValidate && !field.disabled && field.type !== 'hidden' && !field.closest('[hidden]');
const summary = form => form.querySelector('[role="alert"]');

function openAndFocus(node) {
  for (let parent=node.parentElement;parent;parent=parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  if (!node.matches('input,select,textarea,button,a[href]')) node.tabIndex = -1;
  node.focus({preventScroll:true});
  node.scrollIntoView({block:'center',behavior:'instant'});
}
function clearField(field) {
  const prior = feedback.get(field);
  if (!prior) return;
  prior.node.remove();
  const descriptions=(field.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id && id!==prior.node.id);
  if (descriptions.length) field.setAttribute('aria-describedby',descriptions.join(' '));
  else field.removeAttribute('aria-describedby');
  if (prior.invalid === null) field.removeAttribute('aria-invalid');
  else field.setAttribute('aria-invalid',prior.invalid);
  feedback.delete(field);
}
function markField(field,message,source='server') {
  clearField(field);
  const node=document.createElement('span');
  node.id='field-feedback-'+(++sequence);node.className='field-error';node.dataset.fieldError=field.name||'';
  node.textContent=message;
  const invalid=field.getAttribute('aria-invalid');
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-describedby',[(field.getAttribute('aria-describedby')||''),node.id].filter(Boolean).join(' '));
  // Keep checkbox wording together and place the explanation below its label.
  const label=field.closest('label');
  if (label) label.append(node); else field.insertAdjacentElement('afterend',node);
  feedback.set(field,{node,invalid,source});
}
function nativeMessage(field) {
  const v=field.validity;
  if (v.customError) return field.validationMessage;
  if (v.valueMissing || field.required && !['checkbox','radio'].includes(field.type) && !field.value.trim()) {
    return ['checkbox','radio'].includes(field.type)?'확인란을 선택하세요.':field.tagName==='SELECT'?'항목을 선택하세요.':'필수 입력입니다. 내용을 입력하세요.';
  }
  if (v.badInput) return field.type==='number'?'숫자로 입력하세요.':'입력 형식을 확인하세요.';
  if (v.rangeUnderflow) return `${field.min} 이상으로 입력하세요.`;
  if (v.rangeOverflow) return `${field.max} 이하로 입력하세요.`;
  if (v.stepMismatch) return field.step==='1'?'소수점 없이 정수로 입력하세요.':`입력 간격(${field.step})을 확인하세요.`;
  if (v.patternMismatch) return field.name==='endTime'?'시각은 HH:MM 형식으로 입력하세요. 자정은 24:00입니다.':'안내된 형식에 맞게 입력하세요.';
  if (v.typeMismatch) return field.type==='email'?'이메일 주소 형식을 확인하세요.':'입력 형식을 확인하세요.';
  if (v.tooShort) return `${field.minLength}자 이상 입력하세요.`;
  if (v.tooLong || field.maxLength>=0 && field.value.length>field.maxLength) return `${field.maxLength}자 이내로 입력하세요.`;
  return v.valid?'':field.validationMessage||'입력값을 확인하세요.';
}

export function clearFormFeedback(form) {
  for (const field of controls(form)) clearField(field);
  const alert=summary(form);if(alert)alert.textContent='';
}

/** Bind once; callers may update the cross-field validator after a render. */
export function bindFormFeedback(form,{validate}={}) {
  const existing=bindings.get(form);
  if (existing) {if(validate)existing.validate=validate;return;}
  const state={validate:validate||(()=>({}))};bindings.set(form,state);
  // Native constraints remain authoritative, but their feedback is rendered next
  // to every invalid field instead of the browser's transient first-error popup.
  form.noValidate=true;
  const clearEdited=event=>{
    if (!event.target.matches('input,select,textarea')) return;
    clearField(event.target);
    const fields=controls(form);
    // A related value can resolve an already-visible client error (for example,
    // changing the start date fixes the end date). Do not mark untouched fields
    // or dismiss a server rejection because an unrelated value was edited.
    const related=fields.some(field=>eligible(field)&&feedback.get(field)?.source==='client')?state.validate(form)||{}:{};
    for (const field of fields) {
      const prior=feedback.get(field);if(!prior)continue;
      if (!eligible(field)) {clearField(field);continue;}
      if (prior.source!=='client') continue;
      const message=related[field.name]||nativeMessage(field);
      if (message) prior.node.textContent=String(message);else clearField(field);
    }
    const alert=summary(form);if(alert)alert.textContent='';
  };
  form.addEventListener('input',clearEdited);form.addEventListener('change',clearEdited);
  form.addEventListener('reset',()=>clearFormFeedback(form));
  form.addEventListener('submit',event=>{
    if (form.closest('[aria-busy="true"]')) return;
    clearFormFeedback(form);
    const fields=controls(form).filter(eligible),errors=new Map();
    for (const field of fields) {const message=nativeMessage(field);if(message)errors.set(field,message);}
    const related=state.validate(form)||{};
    for (const [name,message] of Object.entries(related)) {
      const field=fields.find(field=>field.name===name);
      if (field && message) errors.set(field,String(message));
    }
    if (!errors.size) return;
    event.preventDefault();event.stopImmediatePropagation();
    for (const [field,message] of errors) markField(field,message,'client');
    const alert=summary(form);if(alert)alert.textContent=`입력 내용을 확인하세요. 수정할 항목이 ${errors.size}개 있습니다.`;
    openAndFocus(errors.keys().next().value);
  },true);
}

/** Call after re-enabling controls so focus can reach the rejected input. */
export function showFormFailure(form,error,fieldName) {
  if (!form?.isConnected) return;
  const message=typeof error==='string'?error:error?.message||'요청을 처리하지 못했습니다. 다시 확인하세요.';
  const name=fieldName||error?.field;
  const field=name?controls(form).find(field=>field.name===name && eligible(field)):null;
  const alert=summary(form);if(alert)alert.textContent=message;
  if (field) {markField(field,message);openAndFocus(field);}
  else if (alert) openAndFocus(alert);
}
