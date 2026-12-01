import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {fixture} from '../helpers.mjs';
import {createApplication} from '../../lib/application.mjs';
import {createHttpServer} from '../../lib/http.mjs';

// These fixtures are synthetic. This suite never connects to a live account.
test('현장 업무 개선: 전체 검색·검사 체크표·개인 초안·담당 업무',{timeout:180000},async t=>{
  const f=fixture(),errors=[],screenshots=resolve('private/improvements-ui');
  await mkdir(screenshots,{recursive:true});
  // The fixture API client and HTTP app share sessions and therefore a clock.
  f.setTime('2026-12-01T01:00:00Z');
  const server=createHttpServer(createApplication(f.db,f.config,()=>new Date('2026-12-01T01:00:00Z')),'http://127.0.0.1');
  let browser;
  try{
    const admin=f.client(),other=f.client();await admin.login('ADMIN');await other.login('002');
    const post=async(path,body)=>{
      const response=await admin.call('/api/operations/'+path,{requestKey:f.key(),...body});
      assert.equal(response.status,200,JSON.stringify(response.data));return response.data;
    };
    await post('access',{userId:'ue1',materials:true,quality:true,production_review:false,version:0,reason:'합성 현장 권한'});
    await post('access',{userId:'ue2',materials:true,quality:false,production_review:false,version:0,reason:'합성 별도 담당자'});
    const itemBody=(drawing,extra={})=>({drawing,name:'합성 업무 '+drawing,model:'TEST',kind:drawing.includes('-AS-')?'assembly':'part',unit:'EA',supplier:'합성 공급자',criteria:'검증된 합성 검사 기준',active:true,version:0,reason:'합성 개선 검증 품목',...extra});
    const ordinary=await post('items',itemBody('GC9-PR-9200'));
    const historic=await post('items',itemBody('GC9-PR-9201'));
    const lot=f.db.prepare('INSERT INTO ops_lots(id,item_id,code,supplier,origin,received,balance,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
    for(let i=0;i<55;i++)lot.run('recent-'+i,ordinary.id,'RECENT-'+String(i).padStart(3,'0'),'합성 공급자','receipt',10,10,'pending','admin','2026-12-01T00:00:00.000Z');
    lot.run('old-global',historic.id,'OLD-GLOBAL','오래된 합성 공급자','receipt',10,10,'held','admin','2025-01-01T00:00:00.000Z');
    assert.equal((await other.call('/api/work-requests',{type:'annual',startDate:'2026-12-20',endDate:'2026-12-20',allDay:true,reason:'합성 검토 대기'})).status,200);

    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    f.config.origin=`http://127.0.0.1:${server.address().port}`;
    browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
    const worker=await(await browser.newContext({viewport:{width:1440,height:1000}})).newPage();
    const supervisor=await(await browser.newContext({viewport:{width:1440,height:1000}})).newPage();
    const second=await(await browser.newContext({viewport:{width:390,height:844}})).newPage();
    for(const page of [worker,supervisor,second]){page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));}
    const login=async(page,name)=>{
      await page.goto(f.config.origin);await page.locator('#login-form [name=login]').fill(name);await page.locator('#login-form [name=password]').fill(f.password);await page.locator('#login-form button').click();await page.locator('[data-page="home"]').waitFor({state:'visible'});
    };
    const nav=async(page,name)=>{
      if(await page.locator('#menu-toggle').isVisible())await page.locator('#menu-toggle').click();
      await page.locator(`#app-navigation a[href="#${name}"]`).click();await page.locator(`[data-page="${name}"]`).waitFor({state:'visible'});
    };
    const capture=async(page,name)=>{await page.screenshot({path:resolve(screenshots,name),fullPage:true});};
    const submit=async(page,form,path)=>{
      const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/operations/'+path&&r.request().method()==='POST');
      await form.locator('button[type=submit]').click();const result=await response;assert.equal(result.status(),200,await result.text());
      await page.waitForFunction(()=>!document.querySelector('[data-request-slot] [aria-busy="true"]'));
    };
    await login(worker,'001');await login(supervisor,'ADMIN');await login(second,'002');

    await t.test('현재 페이지 밖의 LOT 검색과 상태·기간 조건',async()=>{
      await nav(worker,'materials');const root=worker.locator('[data-page="materials"]');
      await root.locator('#ops-list-filter').waitFor();
      await worker.waitForFunction(()=>document.querySelector('[data-page="materials"] [data-list-summary]')?.textContent.includes('56'));
      assert.ok(!(await root.locator('[data-ops-list]').textContent()).includes('OLD-GLOBAL'));
      const filter=root.locator('#ops-list-filter');
      const search=async()=>{
        const previous=await filter.elementHandle();
        const response=worker.waitForResponse(r=>new URL(r.url()).pathname==='/api/operations/materials'&&r.request().method()==='GET');
        await filter.locator('button[type=submit]').click();assert.equal((await response).status(),200);
        await worker.waitForFunction(node=>!node.isConnected,previous);await previous.dispose();
      };
      await filter.locator('[data-list-search]').fill('OLD-GLOBAL');await search();
      await root.locator('[data-lot="old-global"]').waitFor();
      assert.equal(await root.locator('[data-ops-list] .ops-row').count(),1);
      await filter.locator('[data-list-search]').fill('');await filter.locator('[data-list-status]').selectOption('held');
      await filter.locator('[name=from]').fill('2025-01-01');await filter.locator('[name=to]').fill('2025-01-01');await search();
      await root.locator('[data-lot="old-global"]').waitFor();
      assert.equal(await root.locator('[data-ops-list] .ops-row').count(),1);
      await filter.locator('[data-list-status]').selectOption('pending');await search();
      await worker.waitForFunction(()=>document.querySelectorAll('[data-page="materials"] [data-ops-list] .ops-row').length===0);
      await capture(worker,'global-search-desktop.png');
      await filter.locator('[data-clear-filters]').click();
      await worker.waitForFunction(()=>document.querySelectorAll('[data-page="materials"] [data-ops-list] .ops-row').length===50);
    });

    await t.test('검사 수량 오류를 해당 칸에서 수정하고 불합격 저장',async()=>{
      await nav(worker,'quality');const quality=worker.locator('[data-page="quality"]');
      await quality.locator('[data-quality-mode="lots"]').click();
      const filter=quality.locator('#ops-list-filter');await filter.locator('[data-list-search]').fill('OLD-GLOBAL');
      await filter.locator('button[type=submit]').click();await quality.locator('[data-lot="old-global"]').click();
      const form=quality.locator('#ops-inspect');await form.locator('[name=sample]').fill('2');await form.locator('[name=failed]').fill('3');
      await form.locator('[name=decision]').selectOption('fail');await form.locator('[name=measurements]').fill('합성 검사 결과');await form.locator('[name=reason]').fill('합성 수량 확인');await form.locator('[name=criteriaConfirmed]').check();
      let posts=0;const count=request=>{if(new URL(request.url()).pathname==='/api/operations/quality/inspect'&&request.method()==='POST')posts++;};worker.on('request',count);
      await form.locator('button[type=submit]').click();assert.equal(posts,0);
      assert.equal(await form.locator('[name=failed]').getAttribute('aria-invalid'),'true');
      assert.equal(await form.locator('[name=failed]').evaluate(node=>node===document.activeElement),true);
      assert.equal(await form.locator('[name=sample]').inputValue(),'2');
      await capture(worker,'inspection-field-error-desktop.png');
      await form.locator('[name=failed]').fill('1');await submit(worker,form,'quality/inspect');
      assert.equal(posts,1);worker.off('request',count);
      assert.equal(f.db.prepare("SELECT failed FROM ops_inspections WHERE lot_id='old-global'").get().failed,1);
      assert.equal(f.db.prepare("SELECT status FROM ops_lots WHERE id='old-global'").get().status,'held');
    });

    await t.test('관리자 검사표 설정·필수 결과·범위 밖 합격 차단·검사 당시 기준 보존',async()=>{
      await nav(supervisor,'settings');let editor=supervisor.locator('#ops-item');await editor.waitFor();
      await editor.locator('[name=drawing]').fill('GC9-AS-9200');await editor.locator('[name=name]').fill('합성 검사표 조립품');
      await editor.locator('[name=model]').fill('TEST');await editor.locator('[name=kind]').selectOption('assembly');
      const reference=editor.locator('details[data-entry-detail="item-reference"]');
      if(await reference.count()&&!await reference.evaluate(node=>node.open))await reference.locator(':scope > summary').click();
      await editor.locator('[name=criteria]').fill('합성 길이 및 외관 승인 기준');await editor.locator('[name=source]').fill('SYNTHETIC-CRITERIA-01');
      await editor.locator('[data-template-add]').click();let row=editor.locator('[data-template-row]').nth(0);
      await row.locator('[data-template-field=label]').fill('합성 길이');await row.locator('[data-template-field=criterion]').fill('합성 기준 9~11 mm');
      await row.locator('[data-template-field=unit]').fill('mm');await row.locator('[data-template-field=min]').fill('9');await row.locator('[data-template-field=max]').fill('11');
      await editor.locator('[data-template-add]').click();row=editor.locator('[data-template-row]').nth(1);
      await row.locator('[data-template-field=label]').fill('합성 외관');await row.locator('[data-template-field=type]').selectOption('check');
      await row.locator('[data-template-field=criterion]').fill('합성 손상 없음');
      assert.equal(await row.locator('[data-template-field=min]').isDisabled(),true);
      await editor.locator('[name=reason]').fill('합성 확인 기준의 검사표 등록');await submit(supervisor,editor,'items');
      const product=f.db.prepare("SELECT * FROM ops_items WHERE drawing='GC9-AS-9200'").get(),template=JSON.parse(product.checklist);
      assert.equal(template.length,2);assert.deepEqual([template[0].min,template[0].max],[9,11]);assert.equal(template[1].type,'check');
      const delivery=await post('quality/deliveries',{itemId:product.id,drawing:product.drawing,lotCode:'CHECKLIST-AS',customer:'합성 납품처',quantity:10,dueDate:'2026-12-02',reason:'합성 검사표 작업'});
      const previousHeading=await worker.locator('[data-page="quality"] h1').elementHandle();await worker.locator('#refresh').click();await worker.waitForFunction(node=>!node.isConnected,previousHeading);await previousHeading.dispose();
      await nav(worker,'quality');const quality=worker.locator('[data-page="quality"]');
      await quality.locator('[data-quality-mode="deliveries"]').click();
      await quality.locator(`[data-delivery="${delivery.id}"][data-action="inspect"]`).click();const form=quality.locator('#ops-inspect');
      await form.locator('[name=sample]').fill('2');await form.locator('[name=failed]').fill('0');await form.locator('[name=decision]').selectOption('pass');
      await form.locator('[name=reason]').fill('합성 체크표 확인');await form.locator('[name=criteriaConfirmed]').check();
      let posts=0;const count=request=>{if(new URL(request.url()).pathname==='/api/operations/quality/deliveries/inspect'&&request.method()==='POST')posts++;};worker.on('request',count);
      await form.locator('button[type=submit]').click();assert.equal(posts,0,'항목별 실제 결과를 빠짐없이 입력해야 함');
      assert.equal(await form.locator('[data-checklist-value]').getAttribute('aria-invalid'),'true');
      await form.locator('[data-checklist-value]').fill('12');await form.locator('[data-checklist-result]').selectOption('pass');
      assert.equal(await form.locator('[data-checklist-value]').evaluate(node=>node.validity.valid),true,'범위 밖 실제 측정값도 불합격 기록으로 보관할 수 있음');
      await form.locator('button[type=submit]').click();assert.equal(posts,0,'범위 밖 측정값에 대한 최종 합격은 차단');
      assert.match(await form.locator('[data-field-error=decision]').textContent(),/범위.*합격/);
      assert.equal(await form.locator('[data-checklist-value]').inputValue(),'12');
      await form.locator('[name=decision]').selectOption('fail');await form.locator('[name=failed]').fill('1');
      await capture(worker,'checklist-inspection-desktop.png');await worker.setViewportSize({width:390,height:844});
      await capture(worker,'checklist-inspection-mobile.png');assert.equal(await worker.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await worker.setViewportSize({width:1440,height:1000});
      await submit(worker,form,'quality/deliveries/inspect');assert.equal(posts,1);worker.off('request',count);
      const inspection=f.db.prepare('SELECT * FROM ops_delivery_inspections WHERE delivery_id=?').get(delivery.id),snapshot=JSON.parse(inspection.item_snapshot);
      assert.equal(f.db.prepare('SELECT status FROM ops_deliveries WHERE id=?').get(delivery.id).status,'held');
      assert.equal(inspection.decision,'fail');assert.equal(snapshot.checklistResults.length,2);
      assert.deepEqual([snapshot.checklistResults[0].value,snapshot.checklistResults[0].min,snapshot.checklistResults[0].max,snapshot.checklistResults[0].result],[12,9,11,'fail']);
      assert.equal(snapshot.checklistResults[1].result,'pass');assert.match(inspection.measurements,/합성 길이: 12 mm/);
      await post('items',itemBody(product.drawing,{name:product.name,criteria:product.criteria,source:product.source,version:product.version,checklist:template.map((item,index)=>index?item:{...item,max:13})}));
      const preserved=JSON.parse(f.db.prepare('SELECT item_snapshot FROM ops_delivery_inspections WHERE id=?').get(inspection.id).item_snapshot);
      assert.equal(preserved.checklistResults[0].max,11,'품목 기준을 바꿔도 과거 검사 당시 기준은 유지');
    });

    await t.test('임시 저장은 본인만 복구하며 등록 성공 후 삭제',async()=>{
      await nav(worker,'materials');let form=worker.locator('#ops-receive');await form.waitFor();
      await form.locator('[name=drawing]').fill('gc9pr9200');await form.locator('[name=supplier]').fill('본인 임시 공급자');
      await form.locator('[name=lotCode]').fill('DRAFT-RCV');await form.locator('[name=quantity]').fill('6');await form.locator('[name=reason]').fill('본인 초안 검증');
      await form.locator('[data-draft-save]').click();
      await worker.waitForFunction(()=>document.querySelector('#ops-receive [data-saved-draft-message]')?.textContent.startsWith('임시 저장했습니다.'));
      assert.equal(f.db.prepare("SELECT count(*) n FROM ops_lots WHERE code='DRAFT-RCV'").get().n,0,'임시 저장은 입고를 생성하지 않음');
      assert.equal(JSON.parse(f.db.prepare("SELECT fields_json FROM form_drafts WHERE user_id='ue1' AND kind='material-receipt'").get().fields_json).supplier,'본인 임시 공급자');
      worker.once('dialog',dialog=>dialog.accept());await worker.reload();await form.waitFor();
      await worker.waitForFunction(()=>document.querySelector('#ops-receive [data-saved-draft-message]')?.textContent.startsWith('임시 저장한 내용이 있습니다.'));
      assert.equal(await form.locator('[name=lotCode]').inputValue(),'','재접속 때 자동 등록 또는 입력 덮어쓰기를 하지 않음');
      await form.locator('[data-draft-load]').click();
      await worker.waitForFunction(()=>document.querySelector('#ops-receive [name=lotCode]')?.value==='DRAFT-RCV');
      assert.equal(await form.locator('[name=supplier]').inputValue(),'본인 임시 공급자');assert.equal(await form.locator('[name=itemId]').inputValue(),ordinary.id);
      await nav(second,'materials');const otherForm=second.locator('#ops-receive');
      await second.waitForFunction(()=>document.querySelector('#ops-receive [data-saved-draft-message]')?.textContent==='임시 저장한 내용이 없습니다.');
      await otherForm.locator('[data-draft-load]').click();
      await second.waitForFunction(()=>document.querySelector('#ops-receive [data-saved-draft-message]')?.textContent==='불러올 임시 저장이 없습니다.');
      assert.equal(await otherForm.locator('[name=lotCode]').inputValue(),'');assert.equal(await otherForm.locator('[name=supplier]').inputValue(),'');
      assert.ok(!(await second.locator('#screen').textContent()).includes('본인 임시 공급자'));
      const draftRoute=url=>url.pathname==='/api/operations/drafts'&&url.searchParams.get('kind')==='material-receipt';
      await second.route(draftRoute,route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({kind:'material-receipt',ownerId:'ue1',version:1,draft:{fields:{drawing:'gc9pr9200',supplier:'다른 계정 비공개 초안',lotCode:'PRIVATE'},updatedAt:'2026-12-01T01:00:00Z',expiresAt:Date.parse('2026-12-08T01:00:00Z')}})}));
      await otherForm.locator('[data-draft-load]').click();
      await second.waitForFunction(()=>document.querySelector('#ops-receive [data-saved-draft-message]')?.textContent.includes('로그인 계정이 변경'));
      assert.equal(await otherForm.locator('[name=supplier]').inputValue(),'');assert.equal(await otherForm.locator('[name=lotCode]').inputValue(),'');
      assert.equal(await otherForm.locator('[data-draft-save]').isDisabled(),true);assert.equal(await otherForm.locator('[data-draft-load]').isDisabled(),true);
      await second.unroute(draftRoute);
      worker.once('dialog',dialog=>dialog.accept());await worker.locator('#logout').click();await worker.locator('#login-form').waitFor();
      await login(worker,'001');await nav(worker,'materials');form=worker.locator('#ops-receive');
      await form.locator('[data-draft-load]').click();await worker.waitForFunction(()=>document.querySelector('#ops-receive [name=lotCode]')?.value==='DRAFT-RCV');
      await worker.setViewportSize({width:390,height:844});await capture(worker,'saved-draft-mobile.png');
      assert.equal(await worker.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await worker.setViewportSize({width:1440,height:1000});
      await submit(worker,form,'materials/receive');
      await worker.waitForFunction(()=>document.querySelector('#ops-receive [name=lotCode]')?.value==='');
      assert.equal(f.db.prepare("SELECT count(*) n FROM ops_lots WHERE code='DRAFT-RCV'").get().n,1);
      assert.equal(f.db.prepare("SELECT fields_json FROM form_drafts WHERE user_id='ue1' AND kind='material-receipt'").get().fields_json,null,'성공한 등록과 연결된 임시 저장은 삭제');
      assert.equal(await worker.evaluate(()=>Object.keys(localStorage).length+Object.keys(sessionStorage).length),0,'공용 PC의 브라우저 저장소에 업무 초안을 남기지 않음');
    });

    await t.test('서버 저장 후 응답 유실·새로고침·초안 재제출도 생산 기록은 한 건',async()=>{
      await nav(worker,'production');const form=worker.locator('#ops-production');await form.waitFor();
      await form.locator('[name=drawing]').fill('gc9pr9200');
      await worker.waitForFunction(id=>document.querySelector('#ops-production [name=itemId]')?.value===id,ordinary.id);
      await form.locator('[name=lotCode]').fill('RESPONSE-LOSS');await form.locator('[name=good]').fill('5');await form.locator('[name=bad]').fill('0');
      await form.locator('[data-draft-save]').click();
      await worker.waitForFunction(()=>document.querySelector('#ops-production [data-saved-draft-message]')?.textContent.startsWith('임시 저장했습니다.'));
      const requests=[];let firstStatus;
      await worker.route('**/api/operations/production',async route=>{
        if(route.request().method()!=='POST')return route.continue();
        requests.push(route.request().postDataJSON());
        if(requests.length===1){
          // Commit the real request, then lose only its response on the way back.
          const response=await route.fetch();firstStatus=response.status();return route.abort('failed');
        }
        return route.continue();
      });
      await form.locator('button[type=submit]').click();
      await worker.waitForFunction(()=>/연결|응답/.test(document.querySelector('#ops-production [role=alert]')?.textContent||''));
      assert.equal(firstStatus,200);assert.equal(requests.length,1);
      assert.equal(f.db.prepare("SELECT count(*) n FROM ops_runs WHERE lot_code='RESPONSE-LOSS'").get().n,1,'첫 요청은 서버에서 실제 반영됨');
      assert.equal(await form.locator('[name=lotCode]').inputValue(),'RESPONSE-LOSS');assert.equal(await form.locator('[name=good]').inputValue(),'5');
      assert.equal(await form.locator('[name=good]').isDisabled(),false,'응답 유실 후에도 수정할 수 있는 초안을 유지');
      assert.notEqual(f.db.prepare("SELECT fields_json FROM form_drafts WHERE user_id='ue1' AND kind='new-production'").get().fields_json,null);
      worker.once('dialog',dialog=>dialog.accept());await worker.reload();await form.waitFor();
      await worker.waitForFunction(()=>document.querySelector('#ops-production [data-saved-draft-message]')?.textContent.startsWith('임시 저장한 내용이 있습니다.'));
      await form.locator('[data-draft-load]').click();
      await worker.waitForFunction(()=>document.querySelector('#ops-production [name=lotCode]')?.value==='RESPONSE-LOSS');
      await submit(worker,form,'production');
      await worker.waitForFunction(()=>document.querySelector('#ops-production [name=lotCode]')?.value==='');
      assert.equal(requests.length,2);assert.equal(requests[0].requestKey,requests[1].requestKey,'초안 복원 후 동일 내용은 동일 요청 식별자로 재시도');
      assert.deepEqual(requests[0],requests[1]);
      assert.equal(f.db.prepare("SELECT count(*) n FROM ops_runs WHERE lot_code='RESPONSE-LOSS'").get().n,1);
      assert.equal(f.db.prepare("SELECT sum(p.good) good FROM production p JOIN ops_runs r ON r.production_id=p.id WHERE r.lot_code='RESPONSE-LOSS'").get().good,5);
      assert.equal(f.db.prepare("SELECT fields_json FROM form_drafts WHERE user_id='ue1' AND kind='new-production'").get().fields_json,null);
      await worker.unroute('**/api/operations/production');
    });

    await t.test('담당자별 전체 대기 건수와 클릭한 업무의 상태 필터',async()=>{
      await nav(worker,'home');await worker.waitForFunction(()=>document.querySelector('[data-workqueue] [data-queue-key="asHeld"] strong')?.textContent==='1건');
      const ownQueue=worker.locator('[data-workqueue]');
      assert.equal(await ownQueue.locator('[data-queue-key=qualityLotsPending] strong').textContent(),'56건');
      assert.equal(await ownQueue.locator('[data-queue-key=qualityLotsHeld] strong').textContent(),'1건');
      assert.equal(await ownQueue.locator('[data-queue-key=asPending] strong').textContent(),'0건');
      assert.equal(await ownQueue.locator('[data-queue-key=materialsAvailableLots] strong').textContent(),'0건');
      assert.equal(await ownQueue.locator('[data-queue-key=workRequestsPending],[data-queue-key=productionReviewPending]').count(),0);
      await ownQueue.locator('[data-queue-key=qualityLotsHeld]').click();
      const quality=worker.locator('[data-page="quality"]');await quality.waitFor({state:'visible'});
      await quality.locator('[data-lot="old-global"]').waitFor();
      assert.equal(await quality.locator('[data-quality-mode=lots]').getAttribute('aria-pressed'),'true');
      assert.equal(await quality.locator('#ops-list-filter [data-list-status]').inputValue(),'held');
      assert.equal(await quality.locator('[data-ops-list] .ops-row').count(),1);

      await nav(second,'home');await second.waitForFunction(()=>document.querySelector('[data-workqueue] [data-queue-key="materialsAvailableLots"]'));
      assert.equal(await second.locator('[data-workqueue] [data-queue-key]').count(),1,'자재 전담 계정은 품질·관리자 업무 건수에 접근하지 않음');
      assert.equal(await second.locator('[data-workqueue] [data-queue-key=qualityLotsPending],[data-workqueue] [data-queue-key=workRequestsPending]').count(),0);
      await nav(supervisor,'home');await supervisor.waitForFunction(()=>document.querySelector('[data-workqueue] [data-queue-key="workRequestsPending"] strong')?.textContent==='1건');
      assert.equal(await supervisor.locator('[data-workqueue] [data-queue-key]').count(),8);
      await capture(supervisor,'workqueue-desktop.png');await supervisor.setViewportSize({width:390,height:844});await capture(supervisor,'workqueue-mobile.png');
      assert.equal(await supervisor.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await supervisor.setViewportSize({width:1440,height:1000});
      await supervisor.locator('[data-workqueue] [data-queue-key=workRequestsPending]').click();
      await supervisor.locator('[data-page="requests"]').waitFor({state:'visible'});
      await supervisor.waitForFunction(()=>document.querySelector('#work-filter [name=status]')?.value==='pending');
      assert.equal(await supervisor.locator('[data-page="requests"] .request-list .request-item').count(),1);
    });
    assert.deepEqual(errors,[]);
    console.log('Synthetic browser screenshots: '+screenshots);
  }finally{
    await browser?.close();await new Promise(ok=>server.close(ok));f.db.close();
  }
});
