import { Badge } from "../../shared/ui/primitives";
import { state, type Order } from "./model";

export function SaleBadge({ status, visible }: Pick<Order, "status" | "visible">) {
  const tone =
    status === "void" ? "error" : status === "draft" ? "warning" : visible ? "success" : "neutral";
  return <Badge tone={tone}>{state({ status, visible })}</Badge>;
}
