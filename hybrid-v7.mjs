import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
for(const suite of ['extra','batch','review','more']){
let code=readFileSync('../hybrid-'+suite+'.mjs','utf8')
.replaceAll('5adcaa56','48b486e0').replace("resolve('qa')","resolve('qa/"+suite+"')")
.replaceAll("await nav('customers');await btn('Thùng rác').click();","await nav('trash');")
.replaceAll("await nav('customers');await btn('Xóa hàng loạt')","await nav('trash');await btn('Xóa hàng loạt')")
.replaceAll("dialog.getByRole('checkbox',{name:/ERP customer/","p.getByRole('checkbox',{name:/ERP customer/")
.replaceAll("dialog.getByRole('checkbox',{name:new RegExp","p.getByRole('checkbox',{name:new RegExp")
.replaceAll("dialog.locator('summary')","p.locator('summary').first()")
.replaceAll("const click=async name=>dialog.getByRole","const click=async name=>p.getByRole")
.replace("['khoa',/Thao tác/,/Xóa vĩnh viễn/],","").replace(",['trash',/Thùng rác/]","")
.replace("for(const control of controls)await btn(control).click()","for(const [idx,control] of controls.entries())await (idx?p.getByRole('menuitem',{name:control}).first():btn(control)).click()");
if(suite==='batch')code=code.replace("await shot('phan-quyen');","await shot('phan-quyen');assert.equal(await p.getByRole('link',{name:'Thùng rác'}).count(),0);await nav('trash');await shot('restricted-trash');assert.equal(await p.getByRole('button',{name:'Xóa hàng loạt'}).count(),0);");
code=code.replace("['customers','Xóa vĩnh viễn','khoa-xoa-cung'],","")
.replace("await btn('Thùng rác').click();await btn('Chọn trang này').click();","await nav('trash');await p.getByRole('checkbox',{name:/ERP customer/}).check();")
.replace("await (idx?p.getByRole","await (label==='them'&&route==='customers'?p.getByRole('link',{name:control}):label==='chi-tiet'?btn((await admin(api+'/'+id)).code):idx?p.getByRole")
.replace("const posted=await admin(api+'/'+id);","const posted=await admin(api+'/'+id);const verifyPosted=async()=>{const current=await admin(api+'/'+id);assert.equal(current.customerVat,null);assert.deepEqual({...current,customerVat:posted.customerVat,customerVatRate:posted.customerVatRate},posted);};")
.replaceAll("assert.deepEqual(await admin(api+'/'+id),posted)","await verifyPosted()")
.replace("await shot('chon-mot');","await shot('chon-mot');await click('Xóa vĩnh viễn');await dialog.getByRole('button',{name:'Quay lại'}).waitFor();await shot('khoa-xoa-cung');assert.equal(await dialog.locator('button:enabled').filter({hasText:'Xóa vĩnh viễn'}).count(),0);await click('Quay lại');await nav('trash');await p.getByRole('checkbox',{name:/ERP customer/}).check();");
if(suite==='extra'){
const start=code.indexOf(" const xlsx="),end=code.indexOf(" await nav('reports');",start);
const part=code.slice(start,end).replace("await p.getByText(/Kiểm tra 1 dòng/).first().waitFor()});",`await p.getByText(/Kiểm tra 1 dòng/).first().waitFor();
const balance=async()=>Number(await f.scalar("SELECT b.on_hand FROM erp_stock_balances b JOIN sales_items s ON s.id=b.sales_item_id WHERE s.code='001234' AND generation_id=1"));
const amount=async()=>Number(await f.scalar("SELECT default_price FROM sales_items WHERE code='001234'"));
assert.equal(await balance(),10);assert.equal(await amount(),price?19:12000);
await shot(price?'gia-xem-truoc':'kho-xem-truoc');
if(price){await btn('Áp dụng giá').click();await p.getByText(/Đã lưu 1 thay đổi giá/).waitFor();await p.reload();assert.equal(await amount(),12000)}
else{
await btn('Thêm vào phiếu nhập').click();await btn(/^Xem lại$/).click();await btn('Lưu nháp').click();
await btn(/^Xác nhận nhập$/).waitFor();assert.equal(await balance(),10);await shot('kho-luu-nhap');
await nav('trash');await btn(/^Nhập kho$/).click();await p.locator('main.erp-trash tbody a').first().click();
await btn(/^Xác nhận nhập$/).click();await btn(/^Xem lại$/).click();await shot('kho-xac-nhan');await btn(/^Xác nhận nhập$/).click();
for(let i=0;i<30&&await balance()!==25;i++)await p.waitForTimeout(150);assert.equal(await balance(),25);await p.reload();assert.equal(await balance(),25)}
});`);
code=code.slice(0,start)+code.slice(end);
code=code.replace(" await open();await login('user01'",part+" await open();await login('user01'");
}
if(suite==='batch')code=code.replace("await shot('chon-mot');",`await shot('chon-mot');await btn(/^Phiếu bán$/).click();await p.locator('main.erp-trash tbody a').first().waitFor();await shot('phieu-da-huy');await p.locator('main.erp-trash tbody a').first().click();await btn(/Tạo nháp mới/).waitFor();await shot('mo-phieu-da-huy');await nav('trash');await p.getByRole('checkbox',{name:/ERP customer/}).check();`);
writeFileSync('run-'+suite+'.mjs',code);
const r=spawnSync(process.execPath,['--test','run-'+suite+'.mjs'],{stdio:'inherit',timeout:410000});
if(r.status!==0)process.exitCode=1;
}
