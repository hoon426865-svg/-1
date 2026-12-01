const definitions=[
  ['productionReviewPending','생산 검토 대기','production',{status:'pending'}],
  ['qualityLotsPending','부품 검사 대기','quality',{qualityMode:'lots',status:'pending'}],
  ['qualityLotsHeld','부품 부적합 보류','quality',{qualityMode:'lots',status:'held'}],
  ['asPending','AS 출하검사 대기','quality',{qualityMode:'deliveries',status:'pending'}],
  ['asHeld','AS 부적합 보류','quality',{qualityMode:'deliveries',status:'held'}],
  ['asReady','AS 납품 대기','quality',{qualityMode:'deliveries',status:'released'}],
  ['workRequestsPending','근무 신청 승인 대기','requests',{status:'pending'}],
  ['materialsAvailableLots','출고 가능한 LOT','materials',{status:'released'}],
];
export function mountWorkqueue({root,api,me,onOpen}){
  let serial=0;
  root.innerHTML='<div class="section-heading"><h2>처리할 일과 재고 현황</h2><button type="button" class="secondary" data-queue-refresh>현황 갱신</button></div><p class="small">담당 권한에 맞는 전체 미처리 건수입니다. 오늘 이전에 등록된 대기 건도 포함합니다.</p><div class="workqueue-grid" data-queue-list></div><p role="status" class="small" data-queue-status></p>';
  const list=root.querySelector('[data-queue-list]'),status=root.querySelector('[data-queue-status]');
  async function refresh(){
    const current=++serial;status.textContent='현황을 불러오는 중입니다.';
    try{
      const result=await api('/api/operations/workqueue');
      if(current!==serial||!root.isConnected)return;
      if(result.ownerId!==me.id)throw Error('로그인 계정이 변경되었습니다. 상단 새로고침으로 계정을 확인하세요.');
      list.replaceChildren();
      for(const [key,label,page,filter] of definitions){
        const count=result.counts[key];if(!Number.isSafeInteger(count)||count<0)continue;
        const button=document.createElement('button');button.type='button';button.className='workqueue-item';button.dataset.queueKey=key;
        const title=document.createElement('span');title.textContent=label;
        const value=document.createElement('strong');value.textContent=count.toLocaleString('ko-KR')+'건';button.append(title,value);
        button.addEventListener('click',()=>onOpen(page,filter));list.append(button);
      }
      status.textContent=list.children.length?'조회 시각 '+new Date(result.asOf).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}):'지정된 검토·자재·품질 업무가 없습니다. 자주 쓰는 기능에서 내 업무를 시작하세요.';
    }catch(error){if(current===serial&&root.isConnected){list.replaceChildren();status.textContent=error.message;}}
  }
  root.querySelector('[data-queue-refresh]').onclick=refresh;refresh();return {refresh};
}
