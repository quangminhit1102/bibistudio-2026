// Derive display codes from public GUIDs only. Internal numeric IDs stay private.
export function businessCode(prefix: "SP" | "KH" | "PMH", id: string) {
  return prefix + "-" + id.slice(0, 8).toUpperCase();
}
