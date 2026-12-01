// Shared by the browser and server. Criteria are entered and confirmed by an
// administrator; no production criteria or inspection results are inferred.
export const MAX_CHECKLIST_ITEMS=12;
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const fail=(message,field='checklist')=>{throw Object.assign(Error(message),{field});};
const text=(value,label,max,optional=false,field='checklist')=>{
  if(optional&&value===undefined)return '';
  if(typeof value!=='string'||value.trim().length>max||(!optional&&!value.trim()))fail(`${label}: ${optional?'':'필수, '}최대 ${max}자로 입력하세요.`,field);
  return value.trim();
};
const number=(value,label,field='checklist')=>{
  if(typeof value!=='number'||!Number.isFinite(value))fail(`${label}: 숫자를 입력하세요.`,field);
  return Object.is(value,-0)?0:value;
};

export function normalizeTemplate(items){
  if(!Array.isArray(items)||items.length>MAX_CHECKLIST_ITEMS)fail(`검사 항목은 최대 ${MAX_CHECKLIST_ITEMS}개까지 설정할 수 있습니다.`);
  const seen=new Set();
  const normalized=items.map((source,index)=>{
    const prefix=`검사 항목 ${index+1}`;
    if(!isObject(source))fail(`${prefix}의 형식이 올바르지 않습니다.`);
    const id=text(source.id,`${prefix} 식별자`,64);
    if(!/^[A-Za-z0-9_-]+$/.test(id)||seen.has(id))fail('검사 항목 식별자는 서로 달라야 하며 영문·숫자·하이픈·밑줄만 사용할 수 있습니다.');
    seen.add(id);
    const item={id,label:text(source.label,`${prefix} 이름`,60,false,`check_label_${id}`),criterion:text(source.criterion,`${prefix} 기준`,200,false,`check_criterion_${id}`),type:source.type};
    if(!['measurement','check'].includes(item.type))fail(`${prefix} 종류를 선택하세요.`,`check_type_${id}`);
    const unit=text(source.unit,`${prefix} 단위`,12,true,`check_unit_${id}`);
    if(item.type==='check'){
      if(unit||source.min!==undefined||source.max!==undefined)fail(`${prefix}: 확인 항목에는 단위·하한·상한을 설정할 수 없습니다.`,`check_type_${id}`);
    }else{
      if(unit)item.unit=unit;
      for(const key of ['min','max'])if(source[key]!==undefined)item[key]=number(source[key],`${prefix} ${key==='min'?'하한':'상한'}`,`check_${key}_${id}`);
      if(item.min!==undefined&&item.max!==undefined&&item.min>item.max)fail(`${prefix}: 하한은 상한보다 클 수 없습니다.`,`check_min_${id}`);
    }
    return item;
  });
  if(new TextEncoder().encode(JSON.stringify(normalized)).length>6000)fail('검사 기준 내용이 너무 깁니다. 항목 설명을 줄여주세요.');
  return normalized;
}

export function validateChecklist(template,results,finalDecision){
  const items=normalizeTemplate(template);
  if(!['pass','fail'].includes(finalDecision))fail('최종 LOT 판정을 직접 선택하세요.','decision');
  if(!Array.isArray(results)||results.length!==items.length)fail('모든 검사 항목의 실제 결과를 입력하세요.');
  const byId=new Map();
  for(const result of results){
    if(!isObject(result)||typeof result.id!=='string'||byId.has(result.id))fail('검사 결과의 항목 식별자가 올바르지 않습니다.');
    byId.set(result.id,result);
  }
  const validResults=items.map(item=>{
    const recorded=byId.get(item.id);
    if(!recorded)fail('검사 항목이 변경되었거나 결과가 누락되었습니다. 최신 기준을 확인하세요.');
    const snapshot={...item};
    if(item.type==='measurement'){
      snapshot.value=number(recorded.value,`${item.label} 실측값`,`check_value_${item.id}`);
      const hasBounds=item.min!==undefined||item.max!==undefined;
      const failed=(item.min!==undefined&&snapshot.value<item.min)||(item.max!==undefined&&snapshot.value>item.max);
      snapshot.result=failed?'fail':hasBounds?'pass':'recorded';
    }else{
      if(!['pass','fail'].includes(recorded.result))fail(`${item.label}: 실제 확인 결과를 선택하세요.`,`check_result_${item.id}`);
      snapshot.result=recorded.result;
    }
    return snapshot;
  });
  const hasFailures=validResults.some(item=>item.result==='fail');
  if(hasFailures&&finalDecision==='pass')fail('불합격 또는 기준 범위를 벗어난 검사 항목이 있습니다. LOT를 합격으로 저장할 수 없습니다.','decision');
  const summary=validResults.map(item=>`${item.label}: ${item.type==='measurement'?`${item.value}${item.unit?' '+item.unit:''} · `:''}${item.result==='fail'?'불합격':item.result==='pass'?'기준 충족':'실측값 기록'}`).join('\n');
  return {validResults,summary,hasFailures};
}
