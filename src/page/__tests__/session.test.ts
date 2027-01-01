import { afterEach, expect, it, vi } from 'vitest';
import { captureLink,readTab,writeTab } from '../client/session.js';

afterEach(()=>vi.unstubAllGlobals());
it('removes a fresh fragment, restores the token on reload and replaces it for a new link',()=>{
  const values=new Map<string,string>();
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
  const replaceState=vi.fn();vi.stubGlobal('history',{replaceState});
  const location={pathname:'/place/example',search:'',hash:'#t=first'};
  expect(captureLink(location)).toBe('first');
  expect(replaceState).toHaveBeenCalledWith(null,'','/place/example');
  expect(captureLink({...location,hash:''})).toBe('first');
  expect(captureLink({...location,hash:'#t=second'})).toBe('second');
  expect(captureLink({...location,hash:''})).toBe('second');
  expect(captureLink({...location,pathname:'/sign/example',hash:''})).toBeNull();
});
it('handles disabled storage without crashing',()=>{
  vi.stubGlobal('sessionStorage',{getItem(){throw Error('disabled');},setItem(){throw Error('disabled');}});
  expect(readTab('draft',[])).toEqual([]);
  expect(()=>writeTab('draft',[])).not.toThrow();
});

it('discards the signing draft when the same request gets a replacement link',()=>{
  const values=new Map<string,string>();
  vi.stubGlobal('sessionStorage',{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
  vi.stubGlobal('history',{replaceState:vi.fn()});
  const location={pathname:'/sign/draft-scope',search:'',hash:'#t=original'};
  captureLink(location);
  const key='signature-draft:'+location.pathname+':'+readTab('scope:'+location.pathname,'');
  writeTab(key,{typedName:'Signer'});
  captureLink({...location,hash:'#t=replacement'});
  expect(readTab(key,null)).toBeNull();
});
