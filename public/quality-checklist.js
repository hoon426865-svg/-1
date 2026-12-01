import {MAX_CHECKLIST_ITEMS,normalizeTemplate} from './quality-checklist-domain.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const boundEditors=new WeakSet();
const newId=()=>`qc-${crypto.randomUUID()}`;
const numeric=(value,label,optional=false,field='checklist')=>{
  const raw=String(value??'').trim();
  if(optional&&!raw)return undefined;
  if(!raw||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(raw)||!Number.isFinite(Number(raw)))throw Object.assign(Error(`${label}: 숫자를 입력하세요.`),{field});
  return Number(raw);
};
const templateRow=item=>`<fieldset class="entry-group wide" data-template-row data-template-id="${esc(item.id)}"><legend>검사 항목</legend><div class="entry-fields">
  <label>항목명<input name="check_label_${esc(item.id)}" data-template-field="label" value="${esc(item.label)}" maxlength="60" placeholder="확인할 항목명" required></label>
  <label>입력 종류<select name="check_type_${esc(item.id)}" data-template-field="type" required><option value="measurement" ${item.type==='measurement'?'selected':''}>실측값 입력</option><option value="check" ${item.type==='check'?'selected':''}>합격·불합격 확인</option></select></label>
  <label class="wide">확인한 검사 기준<textarea name="check_criterion_${esc(item.id)}" data-template-field="criterion" maxlength="200" placeholder="도면·승인 문서에서 확인한 기준을 입력하세요" required>${esc(item.criterion)}</textarea></label>
  <div class="entry-fields wide" data-measurement-fields ${item.type==='check'?'hidden':''}>
    <label>단위 <span class="field-optional">선택</span><input name="check_unit_${esc(item.id)}" data-template-field="unit" value="${esc(item.unit)}" maxlength="12" placeholder="예: mm" ${item.type==='check'?'disabled':''}></label>
    <label>하한 <span class="field-optional">선택</span><input name="check_min_${esc(item.id)}" data-template-field="min" type="number" step="any" value="${esc(item.min)}" placeholder="기준에 있을 때만 입력" ${item.type==='check'?'disabled':''}></label>
    <label>상한 <span class="field-optional">선택</span><input name="check_max_${esc(item.id)}" data-template-field="max" type="number" step="any" value="${esc(item.max)}" placeholder="기준에 있을 때만 입력" ${item.type==='check'?'disabled':''}></label>
  </div><div class="wide"><button type="button" class="secondary" data-template-remove>항목 삭제</button></div>
</div></fieldset>`;

export function templateEditor(items=[]){
  const template=normalizeTemplate(items);
  // Match rawTemplate's order and string values exactly, so binding an untouched
  // editor does not accidentally mark the surrounding form as a dirty draft.
  const state=template.map(item=>({id:item.id,label:item.label,type:item.type,criterion:item.criterion,unit:item.unit??'',min:String(item.min??''),max:String(item.max??'')}));
  return `<section class="entry-group wide" data-template-editor aria-label="품목별 검사 항목 설정"><h4>품목별 검사 항목</h4><p class="small">관리자가 확인한 기준만 직접 등록하세요. 항목을 설정하면 품질 검사에서 같은 순서로 실제 결과를 입력합니다. 최대 ${MAX_CHECKLIST_ITEMS}개입니다.</p>
    <input type="hidden" name="checklistTemplateState" data-template-state value="${esc(JSON.stringify(state))}">
    <div data-template-rows>${template.map(templateRow).join('')}</div><p class="small" data-template-empty ${template.length?'hidden':''}>설정된 항목이 없습니다. 현재의 기준·결과 서술 입력을 사용합니다.</p>
    <button type="button" class="secondary" data-template-add ${template.length>=MAX_CHECKLIST_ITEMS?'disabled':''}>검사 항목 추가</button><p class="task-error" data-template-error role="alert"></p></section>`;
}

const rawTemplate=editor=>[...editor.querySelectorAll('[data-template-row]')].map(row=>{
  const item={id:row.dataset.templateId};
  for(const field of row.querySelectorAll('[data-template-field]'))item[field.dataset.templateField]=field.value;
  return item;
});

export function bindTemplateEditor(form){
  const editor=form.querySelector('[data-template-editor]');if(!editor||boundEditors.has(editor))return;
  boundEditors.add(editor);
  const state=editor.querySelector('[data-template-state]'),rows=editor.querySelector('[data-template-rows]'),error=editor.querySelector('[data-template-error]');
  // The named hidden control participates in the existing in-memory form draft
  // capture. Rebuild added/deleted rows after restoreDrafts, without browser storage.
  try{
    const saved=JSON.parse(state.value);
    if(!Array.isArray(saved)||saved.length>MAX_CHECKLIST_ITEMS)throw Error();
    const ids=new Set();
    for(const item of saved){
      if(!item||typeof item!=='object'||!/^[-_A-Za-z0-9]{1,64}$/.test(item.id)||ids.has(item.id)||!['measurement','check'].includes(item.type))throw Error();
      ids.add(item.id);
      for(const key of ['label','criterion','unit','min','max'])if(item[key]!==undefined&&!['string','number'].includes(typeof item[key]))throw Error();
    }
    rows.innerHTML=saved.map(templateRow).join('');
  }catch{error.textContent='작성 중인 검사 항목을 복원하지 못했습니다. 항목을 확인한 뒤 저장하세요.';}
  const sync=()=>{
    const items=rawTemplate(editor);state.value=JSON.stringify(items);
    editor.querySelector('[data-template-add]').disabled=items.length>=MAX_CHECKLIST_ITEMS;
    editor.querySelector('[data-template-empty]').hidden=items.length>0;
  };
  const updateType=row=>{
    const check=row.querySelector('[data-template-field="type"]').value==='check';
    row.querySelector('[data-measurement-fields]').hidden=check;
    for(const field of row.querySelectorAll('[data-measurement-fields] input'))field.disabled=check;
  };
  editor.addEventListener('input',()=>{error.textContent='';sync();});
  editor.addEventListener('change',event=>{if(event.target.matches('[data-template-field="type"]'))updateType(event.target.closest('[data-template-row]'));error.textContent='';sync();});
  editor.addEventListener('click',event=>{
    if(event.target.closest('[data-template-add]')){
      if(rows.querySelectorAll('[data-template-row]').length>=MAX_CHECKLIST_ITEMS)return;
      rows.insertAdjacentHTML('beforeend',templateRow({id:newId(),label:'',criterion:'',type:'measurement'}));
      rows.lastElementChild.querySelector('[data-template-field="label"]').focus();
    }else if(event.target.closest('[data-template-remove]')){
      const row=event.target.closest('[data-template-row]');row?.remove();editor.querySelector('[data-template-add]').focus();
    }else return;
    error.textContent='';sync();
  });
  sync();
}

export function templateFromForm(form){
  const editor=form.querySelector('[data-template-editor]');if(!editor)return [];
  const items=rawTemplate(editor).map(item=>{
    const result={id:item.id,label:item.label,criterion:item.criterion,type:item.type};
    if(item.type==='measurement'){
      result.unit=item.unit;
      for(const key of ['min','max']){
        const value=numeric(item[key],`${item.label||'검사 항목'} ${key==='min'?'하한':'상한'}`,true,`check_${key}_${item.id}`);
        if(value!==undefined)result[key]=value;
      }
    }
    return result;
  });
  return normalizeTemplate(items);
}

const bounds=item=>item.min!==undefined&&item.max!==undefined?`${item.min} ~ ${item.max}`:item.min!==undefined?`${item.min} 이상`:item.max!==undefined?`${item.max} 이하`:'수치 범위 미설정';
export function inspectionChecklist(items=[]){
  return normalizeTemplate(items).map(item=>`<fieldset class="entry-group wide" data-inspection-item data-checklist-id="${esc(item.id)}" data-checklist-type="${esc(item.type)}"><legend>${esc(item.label)}</legend><p class="request-text small">기준: ${esc(item.criterion)}</p>${item.type==='measurement'?`<p class="small">${esc(bounds(item))}${item.unit?' · '+esc(item.unit):''}</p><label>실측값${item.unit?' ('+esc(item.unit)+')':''}<input name="check_value_${esc(item.id)}" data-checklist-value type="number" step="any" inputmode="decimal" placeholder="실제 측정값" required></label>`:`<label>확인 결과<select name="check_result_${esc(item.id)}" data-checklist-result required><option value="">결과를 선택하세요</option><option value="pass">합격</option><option value="fail">불합격</option></select></label>`}</fieldset>`).join('');
}

export function checklistFromForm(form){
  return [...form.querySelectorAll('[data-inspection-item]')].map(row=>row.dataset.checklistType==='measurement'?{id:row.dataset.checklistId,value:numeric(row.querySelector('[data-checklist-value]').value,'실측값',false,`check_value_${row.dataset.checklistId}`)}:{id:row.dataset.checklistId,result:row.querySelector('[data-checklist-result]').value});
}
