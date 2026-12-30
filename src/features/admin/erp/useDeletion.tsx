import { createContext, useContext } from "react";
import { Trash2 } from "lucide-react";
export type Kind = "customers" | "items" | "orders" | "receipts" | "adjustments";
export type Target = { kind: Kind; id: string; revision: number; deletedOnly?: true };
export const deletionContext = createContext<null | ((rows: Target[]) => void)>(null);

export function useDeletion(row: Target) {
  const start = useContext(deletionContext);
  return start
    ? [{ label: "Xóa", danger: true, icon: <Trash2 size={16} />, onSelect: () => start([row]) }]
    : [];
}
