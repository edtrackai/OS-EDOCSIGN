import type { FieldInput, PageInfo } from '../../contract/model.js';
export function sha256(bytes: ArrayBuffer): Promise<string>;
export function fitBox(box: FieldInput, page: PageInfo): FieldInput;
export function point(x: number, y: number, rect: {left: number; top: number; width: number; height: number}, page: PageInfo): {x: number; y: number};
export function percentages(box: Pick<FieldInput, 'x' | 'y' | 'width' | 'height'>, page: PageInfo): {left: number; top: number; width: number; height: number};
export function errorMessage(code: unknown): string;
export function singleAction(): <T>(work: () => Promise<T>) => Promise<T | undefined>;
export function dragBox(box: FieldInput, page: PageInfo, delta: {x: number; y: number}, mode: 'move' | 'resize'): FieldInput;

type BoxType = FieldInput['type'] | 'blank' | 'checkbox' | 'answer';
export function boxLimit(type: BoxType): {width: number; height: number};
export function overlappingBoxes(fields: FieldInput[]): [number, number] | null;

export function freeBox(box: FieldInput, page: PageInfo, fields: FieldInput[], visible: {x:number;y:number;width:number;height:number}): FieldInput|null;

export function verifyFile(bytes:ArrayBuffer,size:number,hash:string):Promise<ArrayBuffer>;
export function sameName(a:string,b:string):boolean;

export function boxMinimum(type: BoxType): {width:number;height:number};

export const drawnSignatureLimits: Readonly<{minStrength:number;minDarkPixels:number;minAreaPt2:number;minSpanPt:number}>;
export function drawingMeetsLimits(image: {data:Uint8ClampedArray;width:number;height:number}):boolean;
