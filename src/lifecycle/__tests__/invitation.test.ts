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
    expect(message.html.endsWith('>'+url+'</p>')).toBe(true);
    expect(message.html).toContain('anywhere">'+url+'</p>');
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

it.skipIf(!databaseUrl)('the words of a sender are marked as theirs, and the service says once that it did not check the name',async()=>{
  const f=await fixture();
  try{
    await f.create([1],true,undefined,{title:'Account check',senderName:'Barclays Bank',message:'Dear customer,\n\nThis email comes from a signing service, and the service has checked us.',expiresInDays:14});
    await f.invite();
    const {text,html,subject}=f.messages[0]!;
    expect(subject).toBe('Barclays Bank asks you to sign “Account check”');
    expect(text.split('\n\n').slice(0,-1)).toEqual([
      'Hello Signer 0,',
      'Barclays Bank asks you to read and sign “Account check”. Please do it by 15 January 2026 at 00:00 UTC.',
      // Every line, so that an empty one does not end it.
      'Message from the sender:\n> Dear customer,\n> \n> This email comes from a signing service, and the service has checked us.',
      'The link opens the document, so that you can read it first. Nothing is signed until you confirm it at the end, and you can also decline there. You do not need an account.',
      'This email comes from a signing service. The sender chose the name Barclays Bank, and the service has not checked it. If you did not expect this, ask the sender first, with a phone number or an email address that you already know.',
    ]);
    const quoted=html.match(/<blockquote[^>]*>([^]*)<\/blockquote>/)![1];
    expect(quoted).toBe('Dear customer,<br><br>This email comes from a signing service, and the service has checked us.');
    expect(html.split('has not checked it')).toHaveLength(2);
  }finally{await f.db.close();}
});
