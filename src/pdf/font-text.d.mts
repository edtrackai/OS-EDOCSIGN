export function fontCharacters(): number[];
export function printable(text: string, supported: ReadonlySet<number>, name?: boolean): string;
export function typedSignatureSupported(name: string, supported: ReadonlySet<number>): boolean;
export function formatDate(instant: string): string;
export const minimumTextSize: 6;
export const signaturePageNameBox: {width:number;height:number};
export const signaturePageMarkBox: {width:number;height:number};
export function textWidth(text:string,size:number):number;
export function layoutText(text:string,box:{width:number;height:number},measure?:(text:string,size:number)=>number):{size:number;lines:string[]}|undefined;
