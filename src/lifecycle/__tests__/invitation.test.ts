import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('includes a clickable link, visible address and escaped invitation text',async()=>{
  const f=await fixture();
  try{
    await f.create([1],true,undefined,{title:'Agreement <&>',senderName:'Sender "&"',message:'<script> & text'});
    await f.invite();
    const message=f.messages[0]!;
    const url=message.text.split('\n').at(-1)!;
    expect(new URL(url).hash).toMatch(/^#t=/);
    expect(message.html).toContain('<a href="'+url+'">Open the document to sign</a>');
    expect(message.html).toMatch(/<p style="[^"]*break-all[^"]*">https:[^<]+<\/p>$/);
    expect(message.html.endsWith('>'+url+'</p>')).toBe(true);
    expect(message.html).toContain('Agreement &lt;&amp;&gt;');
    expect(message.html).toContain('Sender &quot;&amp;&quot;');
    expect(message.html).toContain('&lt;script&gt; &amp; text');
    expect(message.subject).toContain('Agreement <&>');
    expect(message.subject).toContain('Sender "&"');
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('shortens long titles and sender names in the subject',async()=>{
  const f=await fixture();
  try{
    const title='Agreement '+ 'x'.repeat(180);
    const senderName='Sender '+ 'y'.repeat(180);
    await f.create([1],true,undefined,{title,senderName});
    await f.invite();
    const message=f.messages[0]!;
    expect(message.subject).toContain('Agreement ');
    expect(message.subject).toContain('Sender ');
    expect(Array.from(message.subject).length).toBeLessThanOrEqual(110);
    expect(message.subject).toContain('…');
    expect(message.text).toContain(title);
    expect(message.text).toContain(senderName);
  }finally{await f.db.close();}
});
