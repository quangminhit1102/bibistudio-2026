import {test,expect,vi,afterEach} from "vitest"
import {saveExcel} from "../../src/features/admin/shared/lib/save-excel"
afterEach(()=>vi.unstubAllGlobals())
test("picker opens before workbook generation and uses the selected handle",async()=>{
const write=vi.fn(),close=vi.fn(),picker=vi.fn(async()=>({createWritable:async()=>({write,close})}))
vi.stubGlobal("showSaveFilePicker",picker)
const blob=new Blob(["data"]),build=vi.fn(async()=>blob)
for(const name of ["phieu.xlsx","bao-cao.xlsx"]){
const result=saveExcel(name,build);expect(picker).toHaveBeenLastCalledWith(expect.objectContaining({id:"bibi-excel",suggestedName:name}));await result}
expect(write).toHaveBeenCalledWith(blob);expect(close).toHaveBeenCalledTimes(2)
})
test("cancel skips generation",async()=>{
vi.stubGlobal("showSaveFilePicker",async()=>{throw new DOMException("cancel","AbortError")})
const build=vi.fn();expect(await saveExcel("a.xlsx",build)).toBe(false);expect(build).not.toHaveBeenCalled()
})
test("failed write aborts without committing",async()=>{
const abort=vi.fn(async()=>{}),close=vi.fn()
vi.stubGlobal("showSaveFilePicker",async()=>({createWritable:async()=>({abort,close,write:async()=>{throw Error("disk")}})}))
await expect(saveExcel("a.xlsx",async()=>new Blob())).rejects.toThrow("disk");expect(abort).toHaveBeenCalledOnce();expect(close).not.toHaveBeenCalled()
})
