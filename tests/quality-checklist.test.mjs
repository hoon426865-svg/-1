import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeTemplate,validateChecklist} from '../public/quality-checklist-domain.js';
import {templateEditor,inspectionChecklist,checklistFromForm} from '../public/quality-checklist.js';

const template=()=>[
  {id:'length',label:'길이',criterion:'승인된 도면의 검사 치수',type:'measurement',unit:'mm',min:9.5,max:10.5},
  {id:'appearance',label:'외관',criterion:'지정된 검사 기준으로 확인',type:'check'}
];
const results=(value=10,result='pass')=>[{id:'length',value},{id:'appearance',result}];

test('검사 양식은 확인한 기준과 안정적인 ID를 정규화하고 입력을 변경하지 않는다',()=>{
  const source=template();source[0].label=' 길이 ';source[0].ignored='discard';
  const normalized=normalizeTemplate(source);
  assert.equal(normalized[0].label,'길이');assert.equal(normalized[0].id,'length');assert.equal(normalized[0].ignored,undefined);
  assert.equal(source[0].label,' 길이 ');assert.deepEqual(normalizeTemplate([]),[]);
});

test('항목 형식·필수 기준·중복 ID·개수·범위 오류를 거부한다',()=>{
  for(const bad of [null,{},Array.from({length:13},(_,i)=>({...template()[0],id:`a${i}`})),[null],[{...template()[0],id:''}],[{...template()[0],id:'<bad>'}],[...template(),template()[0]],[{...template()[0],label:' '}],[{...template()[0],criterion:''}],[{...template()[0],type:'auto'}],[{...template()[0],min:11,max:10}],[{...template()[0],min:'9.5'}],[{...template()[0],max:Infinity}],[{...template()[1],min:0}],[{...template()[1],unit:'mm'}]])assert.throws(()=>normalizeTemplate(bad));
});

test('항목 길이 제한과 실제 숫자 형식을 검증한다',()=>{
  for(const [field,value] of [['id','a'.repeat(65)],['label','a'.repeat(61)],['criterion','a'.repeat(201)],['unit','a'.repeat(13)]])assert.throws(()=>normalizeTemplate([{...template()[0],[field]:value}]));
  for(const value of ['',null,undefined,'10',NaN,Infinity,-Infinity])assert.throws(()=>validateChecklist(template(),[{id:'length',value},{id:'appearance',result:'pass'}],'pass'));
  assert.throws(()=>validateChecklist(template(),results(),'pending'));
  const oversized=Array.from({length:12},(_,i)=>({...template()[0],id:`a${i}`,label:'가'.repeat(60),criterion:'기'.repeat(200)}));
  assert.throws(()=>normalizeTemplate(oversized),/내용이 너무 깁니다/);
});

test('하한·상한 경계는 포함하며 검사 시점 기준과 실제 결과를 복사한다',()=>{
  for(const value of [9.5,10,10.5]){
    const source=template(),checked=validateChecklist(source,results(value),'pass');
    assert.equal(checked.hasFailures,false);assert.equal(checked.validResults[0].value,value);assert.equal(checked.validResults[0].result,'pass');
    assert.match(checked.summary,/길이: .* mm/);assert.match(checked.summary,/외관: 기준 충족/);
    source[0].criterion='변경된 기준';assert.equal(checked.validResults[0].criterion,'승인된 도면의 검사 치수');
  }
});

test('범위 이탈 또는 확인 불합격은 LOT 합격을 막고 불합격 기록은 허용한다',()=>{
  for(const sample of [results(9.4),results(10.6),results(10,'fail')]){
    assert.throws(()=>validateChecklist(template(),sample,'pass'),/합격으로 저장할 수 없습니다/);
    const checked=validateChecklist(template(),sample,'fail');assert.equal(checked.hasFailures,true);assert.match(checked.summary,/불합격/);
  }
  assert.equal(validateChecklist(template(),results(),'fail').hasFailures,false);
});

test('누락·중복·교체·추가된 결과 ID와 미선택 판정을 거부한다',()=>{
  for(const sample of [[],results().slice(0,1),[results()[0],results()[0]],[results()[0],{id:'unknown',result:'pass'}],[...results(),{id:'extra',result:'pass'}],results(10,''),results(10,'recorded')])assert.throws(()=>validateChecklist(template(),sample,'pass'));
  const reversed=validateChecklist(template(),results().reverse(),'pass');assert.equal(reversed.validResults[0].id,'length');
});

test('한쪽 경계와 음수·영·소수값을 허용하고 무경계 실측값은 합격으로 추론하지 않는다',()=>{
  const item={id:'reading',label:'실측값',criterion:'관리자가 확인한 기록 기준',type:'measurement'};
  const checked=validateChecklist([item],[{id:'reading',value:-0.125}],'pass');assert.equal(checked.validResults[0].result,'recorded');
  assert.equal(checked.summary,'실측값: -0.125 · 실측값 기록');
  assert.throws(()=>validateChecklist([{...item,min:0}],[{id:'reading',value:-1}],'pass'));
  assert.throws(()=>validateChecklist([{...item,max:0}],[{id:'reading',value:1}],'pass'));
  assert.equal(validateChecklist([{...item,min:0}],[{id:'reading',value:0}],'pass').hasFailures,false);
});

test('빈 양식은 기존 서술형 검사를 유지하며 요약은 기존 결과 저장 한도 안에 든다',()=>{
  assert.equal(inspectionChecklist([]),'');assert.deepEqual(validateChecklist([],[],'pass'),{validResults:[],summary:'',hasFailures:false});
  const items=Array.from({length:12},(_,i)=>({id:`a${i}`,label:'가'.repeat(60),criterion:'기준',type:'measurement',unit:'단'.repeat(12)}));
  const checked=validateChecklist(items,items.map(item=>({id:item.id,value:Number.MAX_VALUE})),'pass');assert.ok(checked.summary.length<=3000);
});

test('양식·검사 HTML은 사용자 문구를 이스케이프하며 실제 결과는 빈칸에서 시작한다',()=>{
  const items=[{id:'safe-id',label:'<img src=x onerror="bad()">',criterion:'</textarea><script>bad()</script>',type:'measurement',unit:'" bad="x'}];
  for(const html of [templateEditor(items),inspectionChecklist(items)]){
    assert.doesNotMatch(html,/<script>|<img|<\/textarea><script>/);assert.match(html,/&lt;/);assert.match(html,/&quot;/);
  }
  const html=inspectionChecklist(template());assert.doesNotMatch(html,/data-checklist-value[^>]*\bvalue=/);assert.match(html,/<option value="">결과를 선택하세요/);
  assert.match(html,/name="check_value_length"/);assert.match(html,/name="check_result_appearance"/);
  assert.doesNotMatch(html,/data-checklist-value[^>]*\bmin=/);assert.doesNotMatch(html,/data-checklist-value[^>]*\bmax=/);
});

test('오류는 사용자가 고칠 수 있는 안정적인 입력칸 이름을 제공한다',()=>{
  assert.throws(()=>normalizeTemplate([{...template()[0],label:''}]),error=>error.field==='check_label_length');
  assert.throws(()=>normalizeTemplate([{...template()[0],min:11}]),error=>error.field==='check_min_length');
  assert.throws(()=>validateChecklist(template(),[{id:'length',value:null},{id:'appearance',result:'pass'}],'pass'),error=>error.field==='check_value_length');
  assert.throws(()=>validateChecklist(template(),results(10,''),'pass'),error=>error.field==='check_result_appearance');
  assert.throws(()=>validateChecklist(template(),results(11),'pass'),error=>error.field==='decision');
});

test('검사 입력 추출은 빈값을 0으로 바꾸지 않고 실제 결과를 전달한다',()=>{
  const form=value=>({querySelectorAll:()=>[{dataset:{checklistId:'length',checklistType:'measurement'},querySelector:()=>({value})}]});
  for(const value of ['','  ','NaN','Infinity','0x10','1abc'])assert.throws(()=>checklistFromForm(form(value)));
  assert.deepEqual(checklistFromForm(form('0')),[{id:'length',value:0}]);
  assert.deepEqual(checklistFromForm(form('-0.25')),[{id:'length',value:-0.25}]);
});
