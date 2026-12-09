import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
import {fixture} from '../helpers.mjs';
import {createApplication} from '../../lib/application.mjs';
import {createHttpServer} from '../../lib/http.mjs';

// Synthetic records and local authentication only; no live company account.
test('공지 UI: 게시 범위·입력 보존·재시도·버전 충돌·계정 전환·모바일',{timeout:180000},async t=>{
  const f=fixture(),errors=[],screenshots=resolve('private/notices-ui');
  await mkdir(screenshots,{recursive:true});
  f.setTime('2026-12-09T01:00:00Z');
  const server=createHttpServer(createApplication(f.db,f.config,()=>new Date('2026-12-09T01:00:00Z')),'http://127.0.0.1');
  let browser;
  try{
    const client=f.client();await client.login('ADMIN');
    const write=async(body)=>{
      const response=await client.call('/api/operations/notices',{version:0,title:'합성 공지',body:'합성 안내 내용',important:false,status:'published',startsOn:'2026-12-09',endsOn:'',reason:'합성 공지 검증',expectedOwnerId:'admin',requestKey:f.key(),...body});
      assert.equal(response.status,200,JSON.stringify(response.data));return response.data;
    };
    const important=await write({title:'합성 중요 일정 안내',body:'첫째 줄\n<img src=x onerror="window.noticeXss=true">\n셋째 줄',important:true});
    const ordinary=await write({title:'합성 일반 안내'});
    for(let i=1;i<=5;i++)await write({title:'합성 추가 안내 '+i});
    await write({title:'합성 임시 저장 비공개',status:'draft'});
    await write({title:'합성 다음 주 공지 비공개',startsOn:'2026-12-16'});
    await write({title:'합성 기간 종료 비공개',startsOn:'2026-12-01',endsOn:'2026-12-08'});
    await write({title:'합성 게시 중단 비공개',status:'archived'});
    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    f.config.origin=`http://127.0.0.1:${server.address().port}`;
    browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
    const admin=await(await browser.newContext({viewport:{width:1440,height:1000}})).newPage();
    const employee=await(await browser.newContext({viewport:{width:390,height:844}})).newPage();
    const watch=page=>{page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));};
    watch(admin);watch(employee);
    const login=async(page,name)=>{
      await page.goto(f.config.origin);await page.locator('#login-form [name=login]').fill(name);await page.locator('#login-form [name=password]').fill(f.password);await page.locator('#login-form button').click();await page.locator('[data-page="home"]').waitFor({state:'visible'});
    };
    const nav=async(page,name)=>{
      if(await page.locator('#menu-toggle').isVisible())await page.locator('#menu-toggle').click();
      await page.locator(`#app-navigation a[href="#${name}"]`).click();await page.locator(`[data-page="${name}"]`).waitFor({state:'visible'});
    };
    const waitList=async page=>page.waitForFunction(()=>document.querySelector('[data-notice-list-status]')?.textContent.startsWith('전체 '));
    const waitBoard=async page=>page.waitForFunction(()=>document.querySelector('[data-notice-board-status]')?.textContent.startsWith('전체 '));
    const capture=async(page,name)=>{await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:resolve(screenshots,name),fullPage:true});};
    const submit=async(page)=>{
      const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/operations/notices'&&r.request().method()==='POST');
      await page.locator('#notice-form button[type=submit]').click();const result=await response;assert.equal(result.status(),200,await result.text());
      await page.waitForFunction(()=>!document.querySelector('[data-request-slot="notices-admin"] [aria-busy="true"]'));
      await waitList(page);
    };
    const reloadBoard=async page=>{const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/operations/notices'&&r.request().method()==='GET');await page.locator('[data-notice-refresh]').click();assert.equal((await response).status(),200);await waitBoard(page);};
    const fillNew=async(page,title,status='published')=>{
      const editor=page.locator('[data-notice-editor]');if(!await editor.evaluate(node=>node.open))await editor.locator(':scope > summary').click();
      const form=page.locator('#notice-form');await form.locator('[name=title]').fill(title);await form.locator('[name=body]').fill('합성 안내 본문\n둘째 줄');await form.locator('[name=status]').selectOption(status);await form.locator('[name=reason]').fill('합성 화면 저장 확인');return form;
    };
    await login(admin,'ADMIN');await login(employee,'001');

    await t.test('직원 홈의 중요 공지·기간 필터·더 보기·일반 텍스트',async()=>{
      await waitBoard(employee);await waitBoard(admin);const board=employee.locator('[data-notice-board]');
      assert.equal(await board.locator('[data-notice-id]').count(),5);
      assert.equal(await board.locator('[data-notice-id]').first().getAttribute('data-notice-id'),important.id);
      assert.equal(await board.locator('[data-notice-manage]').count(),0);
      assert.ok(!(await employee.locator('#screen').textContent()).includes('비공개'));
      await board.locator(`[data-notice-id="${important.id}"] summary`).click();
      assert.match(await board.locator(`[data-notice-id="${important.id}"] .announcement-body`).textContent(),/<img src=x onerror=/);
      assert.equal(await board.locator('img').count(),0);assert.equal(await employee.evaluate(()=>window.noticeXss),undefined);
      assert.equal(await board.locator('.announcement-body').first().evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
      await capture(employee,'home-employee-mobile.png');assert.equal(await employee.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await board.locator('[data-notice-more]').click();assert.equal(await board.locator('[data-notice-id]').count(),7);
      assert.equal(await board.locator('[data-notice-more]').isVisible(),false);
      assert.equal(await admin.locator('[data-notice-manage]').count(),1);await capture(admin,'home-admin-desktop.png');
    });

    await t.test('관리자 작성·날짜 안내·게시와 임시 저장',async()=>{
      await admin.locator('[data-notice-manage]').click();await admin.locator('[data-page="settings"]').waitFor({state:'visible'});await waitList(admin);
      const manager=admin.locator('.announcement-manager'),form=admin.locator('#notice-form');
      assert.equal(await form.locator('[name=status]').inputValue(),'draft');assert.equal(await manager.locator('[data-notice-id]').count(),11);
      await fillNew(admin,'합성 화면 신규 공지');await form.locator('[name=endsOn]').fill('2026-12-08');
      let posts=0;const count=request=>{if(new URL(request.url()).pathname==='/api/operations/notices'&&request.method()==='POST')posts++;};admin.on('request',count);
      await form.locator('button[type=submit]').click();assert.equal(posts,0);assert.equal(await form.locator('[name=endsOn]').getAttribute('aria-invalid'),'true');
      assert.equal(await form.locator('[name=endsOn]').evaluate(node=>node===document.activeElement),true);
      assert.match(await form.locator('[data-field-error=endsOn]').textContent(),/종료일.*시작일/);
      await form.locator('[name=endsOn]').fill('2026-12-09');await form.locator('[name=important]').check();
      await capture(admin,'notice-editor-desktop.png');await admin.setViewportSize({width:390,height:844});await capture(admin,'notice-editor-mobile.png');
      assert.equal(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await admin.setViewportSize({width:1440,height:1000});
      await submit(admin);assert.equal(posts,1);admin.off('request',count);
      assert.equal(await form.locator('[name=title]').inputValue(),'');assert.equal(await admin.locator('[data-notice-editor]').evaluate(node=>node.open),false);
      await reloadBoard(employee);assert.match(await employee.locator('[data-notice-board-list]').textContent(),/합성 화면 신규 공지/);
      await fillNew(admin,'합성 화면 임시 저장 비공개','draft');await submit(admin);await reloadBoard(employee);
      assert.ok(!(await employee.locator('#screen').textContent()).includes('합성 화면 임시 저장 비공개'));
      assert.equal(f.db.prepare("SELECT status FROM notices WHERE title='합성 화면 임시 저장 비공개'").get().status,'draft');
    });

    await t.test('응답 유실 뒤 입력·앱 새로고침·페이지 이동·동일 요청 재시도',async()=>{
      const form=await fillNew(admin,'합성 응답 유실 공지'),requests=[];let firstStatus;
      await admin.route('**/api/operations/notices',async route=>{
        if(route.request().method()!=='POST')return route.continue();requests.push(route.request().postDataJSON());
        if(requests.length===1){const response=await route.fetch();firstStatus=response.status();return route.abort('failed');}return route.continue();
      });
      await form.locator('button[type=submit]').click();await admin.waitForFunction(()=>/연결|응답/.test(document.querySelector('#notice-form [role=alert]')?.textContent||''));
      assert.equal(firstStatus,200);assert.equal(f.db.prepare("SELECT count(*) n FROM notices WHERE title='합성 응답 유실 공지'").get().n,1);
      assert.equal(await form.locator('[name=title]').inputValue(),'합성 응답 유실 공지');assert.equal(await form.locator('[name=body]').isDisabled(),false);
      const oldHeading=await admin.locator('[data-page=settings] h1').elementHandle();await admin.locator('#refresh').click();await admin.waitForFunction(node=>!node.isConnected,oldHeading);await oldHeading.dispose();await waitList(admin);
      assert.equal(await form.locator('[name=title]').inputValue(),'합성 응답 유실 공지');
      await nav(admin,'home');await nav(admin,'settings');assert.equal(await form.locator('[name=body]').inputValue(),'합성 안내 본문\n둘째 줄');
      await submit(admin);assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1],'불확실한 응답 뒤 같은 내용은 같은 요청 키로 재시도');
      assert.equal(f.db.prepare("SELECT count(*) n FROM notices WHERE title='합성 응답 유실 공지'").get().n,1);await admin.unroute('**/api/operations/notices');
      assert.equal(await admin.evaluate(()=>Object.keys(localStorage).length+Object.keys(sessionStorage).length),0);
    });

    await t.test('충돌한 편집 보존·게시 중단·재게시',async()=>{
      const form=admin.locator('#notice-form'),edit=admin.locator(`[data-notice-edit="${ordinary.id}"]`);await edit.click();
      await form.locator('[name=body]').fill('합성 내 편집 중인 본문');await form.locator('[name=reason]').fill('합성 충돌 확인');
      await write({id:ordinary.id,version:1,title:'합성 다른 관리자 수정',body:'합성 서버의 최신 본문'});
      await admin.locator('[data-notice-list-refresh]').click();await waitList(admin);
      await admin.waitForFunction(()=>document.querySelector('#notice-form [role=alert]')?.textContent.includes('다른 곳에서 변경'));
      assert.equal(await form.getAttribute('data-version'),'1');assert.equal(await form.locator('[name=body]').inputValue(),'합성 내 편집 중인 본문');
      const response=admin.waitForResponse(r=>new URL(r.url()).pathname==='/api/operations/notices'&&r.request().method()==='POST');await form.locator('button[type=submit]').click();assert.equal((await response).status(),409);
      await admin.waitForFunction(()=>!document.querySelector('[data-request-slot="notices-admin"] [aria-busy="true"]'));
      assert.equal(await form.locator('[name=body]').inputValue(),'합성 내 편집 중인 본문');assert.equal(await form.getAttribute('data-version'),'1');
      admin.once('dialog',dialog=>dialog.dismiss());await edit.click();assert.equal(await form.locator('[name=body]').inputValue(),'합성 내 편집 중인 본문');
      admin.once('dialog',dialog=>dialog.accept());await edit.click();assert.equal(await form.getAttribute('data-version'),'2');assert.equal(await form.locator('[name=body]').inputValue(),'합성 서버의 최신 본문');
      await form.locator('[name=status]').selectOption('archived');await form.locator('[name=reason]').fill('합성 게시 중단 확인');await submit(admin);
      await reloadBoard(employee);await employee.locator('[data-notice-more]').click();assert.equal(await employee.locator(`[data-notice-board] [data-notice-id="${ordinary.id}"]`).count(),0);
      assert.equal(f.db.prepare('SELECT status FROM notices WHERE id=?').get(ordinary.id).status,'archived');
      await edit.click();await form.locator('[name=status]').selectOption('published');await form.locator('[name=reason]').fill('합성 재게시 확인');await submit(admin);
      await reloadBoard(employee);await employee.locator('[data-notice-more]').click();assert.equal(await employee.locator(`[data-notice-board] [data-notice-id="${ordinary.id}"]`).count(),1);
      assert.equal(f.db.prepare('SELECT version FROM notices WHERE id=?').get(ordinary.id).version,4);
    });

    await t.test('홈의 50건 이후 공지까지 접근',async()=>{
      // Older synthetic notices exercise the second API page without displacing the important cards.
      const insert=f.db.prepare("INSERT INTO notices(id,title,body,status,starts_on,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,'published','2026-12-01','admin','admin','2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z')");
      for(let i=0;i<45;i++)insert.run('older-notice-'+String(i).padStart(2,'0'),'합성 이전 공지 '+i,'합성 이전 안내');
      await reloadBoard(employee);
      for(let i=0;i<10;i++)await employee.locator('[data-notice-more]').click();
      await employee.waitForFunction(()=>document.querySelectorAll('[data-notice-board] [data-notice-id]').length===54);
      assert.equal(await employee.locator('[data-notice-more]').isVisible(),false);
      assert.equal(await employee.locator('[data-notice-board] [data-notice-id="older-notice-00"]').count(),1);
    });

    await t.test('계정 응답이 다르면 관리자 입력과 응답 내용을 표시하지 않음',async()=>{
      const wrong=await(await browser.newContext({viewport:{width:390,height:844}})).newPage();watch(wrong);await login(wrong,'ADMIN');await nav(wrong,'settings');await waitList(wrong);
      await fillNew(wrong,'합성 이전 계정 입력 비공개','draft');
      const routeMatch=url=>url.pathname==='/api/operations/notices/manage';
      await wrong.route(routeMatch,route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ownerId:'ue2',asOf:'2026-12-09T01:00:00Z',rows:[{id:'foreign',title:'합성 다른 계정 응답 비공개',body:'숨겨야 함'}],total:1,page:0,hasMore:false})}));
      await wrong.locator('[data-notice-list-refresh]').click();await wrong.locator('[data-request-slot="notices-admin"] [role=alert]').filter({hasText:'로그인 계정이 변경'}).waitFor();
      assert.equal(await wrong.locator('#notice-form').count(),0);assert.ok(!(await wrong.locator('#screen').textContent()).includes('합성 다른 계정 응답 비공개'));
      await wrong.close();
    });

    await t.test('공유 쿠키 계정 전환 후 늦은 관리자 응답이 새 화면에 섞이지 않음',async()=>{
      await fillNew(admin,'합성 계정 전환 전 비공개 입력','draft');
      let release,intercepted,completed;
      const gate=new Promise(resolve=>{release=resolve;}),seen=new Promise(resolve=>{intercepted=resolve;}),done=new Promise(resolve=>{completed=resolve;});
      const routeMatch=url=>url.pathname==='/api/operations/notices/manage';
      await admin.route(routeMatch,async route=>{const response=await route.fetch();intercepted();await gate;await route.fulfill({response});completed();});
      await admin.locator('[data-notice-list-refresh]').click();await seen;
      const otherTab=await admin.context().newPage();watch(otherTab);await otherTab.goto(f.config.origin);await otherTab.locator('[data-page="home"]').waitFor({state:'visible'});await otherTab.locator('#logout').click();await otherTab.locator('#login-form').waitFor();await login(otherTab,'002');
      await admin.locator('#refresh').click();await admin.locator('[data-page="home"]').waitFor({state:'visible'});await admin.waitForFunction(()=>!document.querySelector('#notice-form'));
      release();await done;await admin.unroute(routeMatch);await waitBoard(admin);
      assert.equal(await admin.locator('[data-request-slot="notices-admin"]').count(),0);assert.equal(await admin.locator('[data-notice-manage]').count(),0);
      assert.ok(!(await admin.locator('#screen').textContent()).includes('비공개'));assert.equal(await admin.evaluate(()=>Object.keys(localStorage).length+Object.keys(sessionStorage).length),0);
      await otherTab.close();
    });
    assert.deepEqual(errors,[]);
    console.log('Synthetic announcement screenshots: '+screenshots);
  }finally{await browser?.close();await new Promise(ok=>server.close(ok));f.db.close();}
});
