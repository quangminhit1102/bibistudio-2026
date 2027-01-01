type Picker = (options: {
  id: string;
  suggestedName: string;
  excludeAcceptAllOption: boolean;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;
export async function saveExcel(
  suggestedName: string,
  build: () => Promise<Blob>,
  signal?: AbortSignal,
) {
  const win = window as Window & { showSaveFilePicker?: Picker };
  if (typeof win.showSaveFilePicker === "function") {
    let handle: FileSystemFileHandle;
    try {
      handle = await win.showSaveFilePicker({
        id: "bibi-excel",
        suggestedName,
        excludeAcceptAllOption: true,
        types: [
          {
            description: "Excel",
            accept: {
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
            },
          },
        ],
      });
    } catch (e) {
      if ((e as Error).name === "AbortError") return false;
      throw e;
    }
    signal?.throwIfAborted();
    const file = await build();
    signal?.throwIfAborted();
    const stream = await handle.createWritable();
    try {
      signal?.throwIfAborted();
      await stream.write(file);
      signal?.throwIfAborted();
      await stream.close();
    } catch (e) {
      await stream.abort().catch(() => {});
      throw e;
    }
  } else {
    const file = await build();
    signal?.throwIfAborted();
    const link = document.createElement("a");
    link.download = suggestedName;
    link.href = URL.createObjectURL(file);
    try {
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    }
  }
  return true;
}
