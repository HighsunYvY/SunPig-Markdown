import type { Text } from "@codemirror/state";
import { compute } from "./layoutBridge";

export type Attachment = { name: string; path: string };

export function readDataURL(blob: Blob, failure?: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () =>
      reject(failure ? Error(failure) : reader.error ?? new DOMException("文件读取已取消。", "AbortError"));
    reader.readAsDataURL(blob);
  });
}

export async function readBase64(file: File, failure: string) {
  return (await readDataURL(file, failure)).split(",", 2)[1];
}

// Take both line boundaries from the same document snapshot. Callers own
// selection tracking while the native formatter prepares the Markdown.
export function fileInsertion(doc: Text, {from, to}: {from: number; to: number},
                              entries: Attachment[], kind: "image" | "link") {
  return compute<string>("files", {
    entries, images: kind === "image", leading: from === doc.lineAt(from).from,
    trailing: to === doc.lineAt(to).to, atEnd: to === doc.length
  });
}
