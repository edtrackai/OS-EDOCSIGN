import type { Field, FieldInput, PageInfo, ErrorIssue } from '../contract/index.js';
export function boxFits(page: PageInfo | undefined, box: Field | FieldInput): boolean;
export function boxIssue(box: Field | FieldInput, index: number, signer: string): ErrorIssue;
