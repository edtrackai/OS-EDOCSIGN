export function readTab<T>(key:string,fallback:T):T;
export function writeTab(key:string,value:unknown):void;
export function captureLink(location:Pick<Location,'hash'|'pathname'|'search'>):string|null;
export function readingKey(hash:string):string;
export function scopedKey(kind:string):string;
