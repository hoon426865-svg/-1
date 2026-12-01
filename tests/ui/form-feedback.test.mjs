import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fixture} from '../helpers.mjs';
import {createApplication} from '../../lib/application.mjs';
import {createHttpServer} from '../../lib/http.mjs';

test('입력 오류의 위치 안내·필드 수정·신청 시간 검증·실패 후 초안 유지',{timeout:120000},async()=>{
  const f=fixture(),server=createHttpServer(createApplication(f.db,f.config),'http://127.0.0.1'),errors=[];
  let browser;
  try{
    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    f.config.origin=`http://127.0.0.1:${server.address().port}`;
    browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
    await page.goto(f.config.origin);await page.locator('#login-form [name=login]').fill('001');await page.locator('#login-form [name=password]').fill(f.password);await page.locator('#login-form button').click();await page.locator('[data-page="home"]').waitFor({state:'visible'});
    await page.locator('#menu-toggle').click();await page.locator('#app-navigation a[href="#requests"]').click();
    const form=page.locator('#work-form');await form.waitFor();
    await form.locator('[name=type]').selectOption('annual');
    await form.locator('[name=startDate]').fill('2026-12-10');await form.locator('[name=endDate]').fill('2026-12-09');
    await form.locator('[name=reason]').fill('입력 오류 확인용 합성 신청');
    let posts=0;
    page.on('request',request=>{if(new URL(request.url()).pathname==='/api/work-requests'&&request.method()==='POST')posts++;});
    await form.locator('button.primary').click();
    assert.equal(posts,0);
    assert.equal(await form.locator('[name=endDate]').getAttribute('aria-invalid'),'true');
    assert.equal(await form.locator('[name=endDate]').evaluate(node=>node===document.activeElement),true);
    assert.match(await form.locator('[data-field-error=endDate]').textContent(),/종료일.*시작일/);
    const errorId=await form.locator('[data-field-error=endDate]').getAttribute('id');
    assert.ok((await form.locator('[name=endDate]').getAttribute('aria-describedby')).split(' ').includes(errorId));
    assert.equal(await form.locator('[name=reason]').inputValue(),'입력 오류 확인용 합성 신청');
    await form.locator('[name=startDate]').fill('2026-12-08');
    assert.equal(await form.locator('[name=endDate]').inputValue(),'2026-12-09');
    assert.equal(await form.locator('[name=endDate]').getAttribute('aria-invalid'),null,'관련 시작일을 고쳐 해결한 종료일 오류는 즉시 해제');
    assert.equal(await form.locator('[name=startDate]').evaluate(node=>node===document.activeElement),true,'관련 오류 해제는 입력 중인 칸의 포커스를 옮기지 않음');
    await form.locator('[name=endDate]').fill('2026-12-10');
    assert.equal(await form.locator('[name=endDate]').getAttribute('aria-invalid'),null);
    assert.equal(await form.locator('[data-field-error=endDate]').count(),0);

    await form.locator('[name=startTime]').fill('18:00');await form.locator('[name=endTime]').fill('17:00');
    await form.locator('button.primary').click();assert.equal(posts,0);
    assert.equal(await form.locator('[name=endTime]').evaluate(node=>node===document.activeElement),true);
    assert.match(await form.locator('[data-field-error=endTime]').textContent(),/종료 시각은 시작 이후/);
    await form.locator('[name=allDay]').selectOption('true');
    assert.equal(await form.locator('[data-field-error=endTime]').count(),0);
    assert.equal(await form.locator('[name=endTime]').isVisible(),false);
    assert.equal(await form.locator('[name=endTime]').isDisabled(),true);
    await form.locator('[name=type]').selectOption('early');await form.locator('button.primary').click();assert.equal(posts,0);
    assert.equal(await form.locator('[name=allDay]').evaluate(node=>node===document.activeElement),true);
    await form.locator('[name=type]').focus();await form.locator('[name=type]').selectOption('annual');
    assert.equal(await form.locator('[name=allDay]').getAttribute('aria-invalid'),null,'신청 유형 변경으로 해결된 종일 오류 해제');
    assert.equal(await form.locator('[name=type]').evaluate(node=>node===document.activeElement),true);

    await page.route('**/api/work-requests',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'합성 서버 일시 오류'})});
    });
    await form.locator('button.primary').click();
    await page.waitForFunction(()=>document.querySelector('#work-form [role=alert]')?.textContent==='합성 서버 일시 오류');
    assert.equal(await form.locator('[role=alert]').evaluate(node=>node===document.activeElement),true);
    assert.equal(await form.locator('[name=reason]').inputValue(),'입력 오류 확인용 합성 신청');
    assert.equal(await form.locator('[name=reason]').isDisabled(),false);
    assert.equal(f.db.prepare('SELECT count(*) n FROM work_requests').get().n,0);
    await page.unroute('**/api/work-requests');
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/work-requests'&&r.request().method()==='POST');
    await form.locator('button.primary').click();assert.equal((await response).status(),200);
    await page.waitForFunction(()=>document.querySelector('#work-form [name=reason]')?.value==='');
    assert.equal(f.db.prepare('SELECT count(*) n FROM work_requests').get().n,1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

    // A small real-browser harness checks the shared helper's native constraints,
    // closed optional sections and preservation of an existing help description.
    await page.evaluate(async()=>{
      const {bindFormFeedback,showFormFailure}=await import('/form-feedback.js');
      const host=document.createElement('section');host.id='feedback-fixture';
      host.innerHTML='<form id="feedback-form"><p id="qty-help">합성 수량 안내</p><label>수량<input name="quantity" type="number" min="1" max="5" step="1" aria-describedby="qty-help" required></label><details><summary>추가 확인</summary><label>확인 내용<textarea name="note" required></textarea></label></details><label hidden>숨김<input name="hiddenValue" required></label><label>비활성<input name="disabledValue" disabled required></label><p role="alert"></p><button>검증</button></form>';
      document.body.append(host);window.fixtureSubmits=0;
      const f=host.querySelector('form');bindFormFeedback(f);f.onsubmit=event=>{event.preventDefault();window.fixtureSubmits++;};
      window.fixtureFailure=()=>showFormFailure(f,Error('합성 재고보다 많은 수량입니다.'),'quantity');
      host.insertAdjacentHTML('beforeend','<form id="cross-feedback-form"><label>검사 수량<input name="sample" type="number" min="1" value="2" required></label><label>불합격 수량<input name="failed" type="number" min="0" value="3" required></label><label>추가 입력<input name="other" value="기본값" required></label><p role="alert"></p><button>검증</button></form>');
      const cross=host.querySelector('#cross-feedback-form');
      bindFormFeedback(cross,{validate:form=>Number(form.elements.failed.value)>Number(form.elements.sample.value)?{failed:'불합격 수량은 검사 수량 이하여야 합니다.'}:{}});
      cross.onsubmit=event=>event.preventDefault();
    });
    const shared=page.locator('#feedback-form');
    await shared.locator('[name=quantity]').fill('3.5');await shared.locator('button').click();
    assert.equal(await page.evaluate(()=>window.fixtureSubmits),0);
    assert.match(await shared.locator('[data-field-error=quantity]').textContent(),/정수/);
    assert.equal(await shared.locator('[name=quantity]').inputValue(),'3.5');
    await shared.locator('[name=quantity]').fill('6');await shared.locator('button').click();
    assert.match(await shared.locator('[data-field-error=quantity]').textContent(),/5 이하/);
    await shared.locator('[name=quantity]').fill('3');
    assert.equal(await shared.locator('[name=quantity]').getAttribute('aria-describedby'),'qty-help');
    await shared.locator('button').click();
    assert.equal(await shared.locator('details').evaluate(node=>node.open),true);
    assert.equal(await shared.locator('[name=note]').evaluate(node=>node===document.activeElement),true);
    assert.equal(await shared.locator('[data-field-error=hiddenValue],[data-field-error=disabledValue]').count(),0);
    await shared.locator('[name=note]').fill('확인');await shared.locator('button').click();
    assert.equal(await page.evaluate(()=>window.fixtureSubmits),1);
    await page.evaluate(()=>window.fixtureFailure());
    assert.equal(await shared.locator('[name=quantity]').evaluate(node=>node===document.activeElement),true);
    assert.match(await shared.locator('[data-field-error=quantity]').textContent(),/합성 재고/);
    assert.equal(await shared.locator('[name=note]').inputValue(),'확인');
    await shared.locator('[name=note]').fill('다른 칸 수정');
    assert.equal(await shared.locator('[name=quantity]').getAttribute('aria-invalid'),'true','서버 오류는 관련 없는 칸을 고쳐도 유지');
    await shared.locator('[name=quantity]').fill('2');
    assert.equal(await shared.locator('[name=quantity]').getAttribute('aria-invalid'),null,'서버에서 거절한 칸을 수정하면 표시 해제');
    assert.equal(await shared.locator('[name=quantity]').getAttribute('aria-describedby'),'qty-help');

    const cross=page.locator('#cross-feedback-form');await cross.locator('button').click();
    assert.equal(await cross.locator('[name=failed]').getAttribute('aria-invalid'),'true');
    await cross.locator('[name=other]').evaluate(node=>node.value='');
    await cross.locator('[name=sample]').fill('5');
    assert.equal(await cross.locator('[name=failed]').inputValue(),'3');
    assert.equal(await cross.locator('[name=failed]').getAttribute('aria-invalid'),null,'검사 수량 증가로 해결된 불합격 수량 오류는 해제');
    assert.equal(await cross.locator('[name=sample]').evaluate(node=>node===document.activeElement),true);
    assert.equal(await cross.locator('[name=other]').getAttribute('aria-invalid'),null,'편집 중에는 아직 표시하지 않은 오류를 새로 만들지 않음');
    assert.equal(await cross.locator('[data-field-error]').count(),0);
    assert.deepEqual(errors,[]);
  }finally{
    await browser?.close();await new Promise(ok=>server.close(ok));f.db.close();
  }
});
