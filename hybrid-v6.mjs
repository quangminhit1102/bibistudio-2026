import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
for(const suite of ['extra','batch','review','more']){
let code=readFileSync('../hybrid-'+suite+'.mjs','utf8')
.replaceAll('5adcaa56','c218b992').replace("resolve('qa')","resolve('qa/"+suite+"')")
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
writeFileSync('run-'+suite+'.mjs',code);
const r=spawnSync(process.execPath,['--test','run-'+suite+'.mjs'],{stdio:'inherit',timeout:410000});
if(r.status!==0)process.exitCode=1;
}
