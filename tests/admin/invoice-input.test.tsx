import {useState} from "react";
import {render,screen,fireEvent} from "@testing-library/react";
import {expect,test,vi} from "vitest";
import {EmailTags,validEmails} from "../../src/features/admin/erp/Invoice";
test("mixed paste, deduplication, one message and Enter without submitting",()=>{
 const submit=vi.fn()
 function Harness(){const [value,set]=useState("");return <form onSubmit={submit}><EmailTags value={value} change={set}/><output>{value}</output></form>}
 const view=render(<Harness/>)
 const input=screen.getByRole("textbox")
 fireEvent.change(input,{target:{value:"invoice@example.com; invalid-address, accounts@example.com"}})
 expect(view.container.querySelectorAll("button.bad")).toHaveLength(1)
 expect(screen.getAllByRole("alert")).toHaveLength(1)
 fireEvent.click(screen.getByRole("button",{name:"Xóa invalid-address"}))
 expect(screen.queryByRole("alert")).toBeNull()
 for(const key of ["Enter",",",";"]){
 fireEvent.change(input,{target:{value:"invoice@example.com"}})
 expect(fireEvent.keyDown(input,{key})).toBe(false)}
 expect(screen.getAllByRole("button")).toHaveLength(2)
 expect(screen.getByRole("status")).toHaveTextContent("invoice@example.com, accounts@example.com")
 expect(submit).not.toHaveBeenCalled()
 expect(validEmails("bad")).toBe(false)
})
