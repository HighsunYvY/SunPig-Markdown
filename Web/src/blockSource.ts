import { compute } from "./layoutBridge";
import type { Text } from "@codemirror/state";

// The closing delimiter must be within the parser's lookahead window.
export const formulaLimit = 16_384;

// Rendering and editing count both endpoints, including the table separator.
export function oversizedBlock(length: number, lines: number) {
  return length > 65_536 || lines > 251;
}

// The initial quote/list marker is outside the widget. Only continuation
// lines have their prefix removed for display or added back on commit.
export function blockText(source: string, prefix: string) {
  return compute<string>("blockText",{source,prefix});
}

export function adjacentDollarOrDigit(doc: Text, from: number, to: number) {
  return (from > 0 && doc.sliceString(from - 1, from) === "$") || /[\d$]/.test(doc.sliceString(to, to + 1));
}

type Parts = {body:string;code?:{info:string;backticks:boolean};insert?:string};
export function blockParts(source:string,kind:string,prefix:string,
    edit?:{body:string;language?:string;adjacent:boolean;midLine:boolean}) {
  return compute<Parts>("block",{source,kind,prefix,...edit});
}
