import type { Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { compute } from "./layoutBridge.ts";

export type Attachment = { name: string; path: string };

export function isImageFile(file: Pick<File, "type" | "name">) {
  return file.type.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|heic|avif|tiff?)$/i.test(file.name);
}

// Markdown paragraphs can span several source lines. Match the entire block
// in display order, ignoring code examples and nested image descriptions.
export function imageNodes(doc: Text, tree: Tree, line: number, last: number, count: number) {
  const from = doc.line(line).from, to = doc.line(last).to;
  const nodes: SyntaxNode[] = [];
  tree.iterate({from, to, enter(ref) {
    if (ref.name !== "Image") return;
    if (ref.from >= from && ref.to <= to) nodes.push(ref.node);
    return false;
  }});
  return nodes.length === count ? nodes : undefined;
}

export function imageDestinations(doc: Text, nodes: SyntaxNode[]) {
  return nodes.map(node => {
    const url = node.getChild("URL");
    if (!url || node.getChildren("LinkMark").length !== 4) return null;
    const text = doc.sliceString(url.from, url.to);
    return text.startsWith("<") && text.endsWith(">")
      ? {start: url.from + 1, text: text.slice(1, -1)}
      : {start: url.from, text};
  });
}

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
