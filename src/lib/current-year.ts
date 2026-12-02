import { useSyncExternalStore } from "react";

let initialYear: number | undefined;
const subscribe = () => () => {};
const currentYear = () => new Date().getFullYear();
const serverYear = () => initialYear ?? currentYear();

export function setInitialYear(year?: number) {
  if (year !== undefined && !Number.isInteger(year)) throw new Error("Invalid initial year");
  initialYear = year;
}

export function useCurrentYear() {
  return useSyncExternalStore(subscribe, currentYear, serverYear);
}
