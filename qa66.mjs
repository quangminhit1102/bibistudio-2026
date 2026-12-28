import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile,mkdir} from 'node:fs/promises';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const out=resolve('qa/more');await mkdir(out,{recursive:true});
const source='backend/test/helpers/erp.mjs';
const fixture=(await readFile(source,'utf8')).replace('      anonymous,','      url, anonymous,').replace('    const { createApp }',`    if (!JSON.parse(await (await import("node:fs/promises")).readFile(join(dir,"content-capability.json"),"utf8")).erpWrites) throw Error("writer missing");
    const { createApp }`);
assert.ok(fixture.includes('url, anonymous,') && fixture.includes('writer missing'));
await writeFile('backend/test/helpers/qa-fixture.mjs',fixture);
const {createErpFixture}=await import('./backend/test/helpers/qa-fixture.mjs');
test('BiBi desktop ERP9', {timeout:360000},async t=>{
 const f=await createErpFixture(t);await f.seed('masters');f.clock.set(new Date());
 assert.match(f.dbConfig.database,/^bibi_test_[a-f0-9]+$/);
 const {admin,url}=await f.http({siteDir:'site'});
 process.env.BACKEND_PORT=new URL(url).port;
 const fe=await createServer({configFile:resolve('vite.local.config.ts'),server:{host:'127.0.0.1',port:0},logLevel:'error'});
 await fe.listen();t.after(()=>fe.close());
 const base='http://127.0.0.1:'+fe.httpServer.address().port;f.config.allowedOrigins.push(base);
 const api='/api/erp/sales-orders',customerId=f.ids.customer;
 const [{id:itemId}]=(await admin(api+'/items')).rows;
 const [quote]=(await admin(api+'/quotes',{body:{customerId,itemIds:[itemId]}})).rows;
 const write=body=>admin(api,{body:{key:randomUUID(),reason:'Fixture',...body}});
 const form={customerId,customerRevision:1,day:'2026-12-20',address:'Hà Nội',notes:'Demo',vat:true,lines:[{itemId,qty:'1',quote:quote.token}]};
 const {id,revision}=await write({action:'create',form});await write({action:'confirm',id,revision});
 const browser=await chromium.launch();t.after(()=>browser.close());
 const rows=[];let p;
 const open=async()=>{p=await browser.newPage({viewport:{width:1440,height:900},locale:'vi-VN',reducedMotion:'reduce'});p.setDefaultTimeout(8500);await p.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort())};
 const shot=async(name,status='Review')=>{
 await p.waitForTimeout(650);
 const file=String(rows.length+1).padStart(2,'0')+'-'+name+'.png';
 await p.screenshot({path:out+'/'+file,timeout:10000,animations:'disabled'});
 rows.push([file,status]);await writeFile(out+'/index.html','<!doctype html><meta charset=utf-8><h1>BiBi Studio · 7848227b · ERP9 · 1440×900</h1><p>Review = cần kiểm tra hình ảnh. Blocked = chưa mở được bước.</p>'+rows.map(([s,v])=>'<h2>'+s+' · '+v+'</h2><img width="100%" src="'+s+'">').join(''));
 await writeFile(out+'/report.csv','PNG,Result\n'+rows.map(r=>r.join(',')).join('\n'));
 };
 const go=async path=>{await p.goto(base+path,{waitUntil:'domcontentloaded'});await p.waitForTimeout(1800)};
 const btn=name=>p.getByRole('button',{name}).first();
 const login=async(user,pass)=>{await go('/admin');await p.getByLabel('Tên tài khoản',{exact:true}).fill(user);await p.getByLabel('Mật khẩu',{exact:true}).fill(pass);await btn(/^Đăng nhập$/).click();await p.getByLabel('Mật khẩu',{exact:true}).waitFor({state:'hidden',timeout:20000})};
 await open();await go('/');await shot('trang-chu');await login('admin',f.secrets.masterPassword);await shot('admin');
 const action=async(name,fn)=>{try{await fn();await shot(name)}catch(e){console.log(name,e.message.slice(0,150));await shot(name,'Blocked')}};
 const nav=r=>go('/admin/erp/'+r);
 const menu=async(r,label)=>{await nav(r);await btn(/^Thao tác /).click();await p.getByRole('menuitem',{name:label,exact:true}).first().click()};
 for(const route of ['customers','items','prices','sales-orders','stock','receipts','reports']){
 await action(route,async()=>{await nav(route);await p.locator('main').first().waitFor()})}
 await action('lap-phieu',async()=>{await nav('sales-orders');await btn('Lập phiếu').click()})
 for(const tab of ['Khách hàng','Sản phẩm'])await action(tab==='Khách hàng'?'report-kh':'report-sp',async()=>{await nav('reports');await btn(new RegExp('^'+tab+'$')).click()})
 await action('them-khach',async()=>{await nav('customers');await p.getByRole('link',{name:'Thêm khách hàng'}).click()});
 for(const [r,v,n] of [['customers','Sửa','sua-khach'],['customers','Xóa','xac-nhan-xoa'],['items','Sửa','sua-hang'],['stock','Điều chỉnh','dieu-chinh']]) await action(n,()=>menu(r,v));
 const code=(await admin(api+'/'+id)).code;
 const detail=async()=>{await nav('sales-orders');await btn(code).click()};
 await action('chi-tiet',detail);
 await action('sua-phieu',async()=>{await detail();await btn('Chỉnh sửa').click()});
 await action('huy-phieu',async()=>{await detail();await btn('Hủy phiếu').click()});
 await action('in-a4',async()=>{await detail();await btn('In A4').click()});
 await action('ton-thieu',async()=>{await nav('sales-orders');await btn('Lập phiếu').click();
 await p.getByLabel('Tìm khách hàng',{exact:true}).click();await btn(/ERP customer/).click();
 await p.getByLabel('Tìm sản phẩm',{exact:true}).click();await btn(/Sổ tay/).click();
 const qty=p.getByLabel('Số lượng',{exact:true});await qty.fill('12');await qty.press('Enter');await shot('vat-thieu-hang');await btn('Xem lại phiếu').click()});
 await action('excel-gia',async()=>{await nav('prices');await p.locator('input[type=file][accept=".xlsx"]').first().setInputFiles({name:'loi.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('invalid')});await p.getByRole('alert').first().waitFor()});
 for(const [value,label] of [['-2','loi'],['x','khong-ban'],['0','khong'],['','trong']])await action('gia-'+label,async()=>{await nav('prices');await p.locator('.erp-scroll tbody button').last().click();const field=p.getByRole('textbox',{name:/Sửa/});await field.fill(value);await field.press('Enter')});
 await open();await login('user01',f.secrets.userPassword);await go('/admin/erp/customers');await shot('phan-quyen');
 assert.equal(rows.filter(r=>r[1]==='Blocked').length,0);
 console.log('results',JSON.stringify(rows));
});