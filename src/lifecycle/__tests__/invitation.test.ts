import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {fixture} from './fixture.js';

it.skipIf(!databaseUrl)('includes a clickable link, visible address and escaped invitation text',async()=>{
  const f=await fixture();
  try{
    await f.create([1],true,undefined,{title:'Agreement <&>',senderName:'Sender "&"',message:'<script> & text'});
    await f.invite();
    const message=f.messages[0]!;
    const url=/https:\S+/.exec(message.text)![0];
    expect(new URL(url).hash).toMatch(/^#t=/);
    expect(message.html).toContain('<a href="'+url+'">Open the document to sign</a>');
    expect(message.html.endsWith('&lt;script&gt; &amp; text</blockquote>')).toBe(true);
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
    expect(text.replace(/https:\S+/,'LINK').split('\n\n')).toEqual([
      'Sent through a signing service. It has not checked the name of the sender.',
      'Hello Signer 0,',
      'Barclays Bank asks you to read and sign “Account check”. Please do it by 15 January 2026 at 00:00 UTC.',
      'The link opens the document, so that you can read it first. Nothing is signed until you confirm it at the end, and you can also decline there. You do not need an account.',
      'If you did not expect this, ask the sender first, with a phone number or an email address that you already know.',
      'LINK',
      // Last, so that it pushes nothing away, and every line of it, so that an empty one does not end it.
      'Message from the sender:\n> Dear customer,\n> \n> This email comes from a signing service, and the service has checked us.',
    ]);
    const quoted=html.match(/<blockquote[^>]*>([^]*)<\/blockquote>/)![1];
    expect(quoted).toBe('Dear customer,<br><br>This email comes from a signing service, and the service has checked us.');
    expect(html.split('has not checked')).toHaveLength(2);
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('a long message with empty lines pushes nothing of the service out of sight, in the invitation and in the reminder',async()=>{
  const f=await fixture();
  try{
    const message='Your signing link is https://evil.example/sign'+'\n'.repeat(900)+' \r\n\u3000\n'.repeat(200)+'x';
    await f.create([1],true,undefined,{title:'Loan',senderName:'Barclays Bank',message,remindEveryDays:3});
    await f.invite();
    f.advance(3*86400000);await f.service.remindDue(100);
    for(const {job} of await f.db.store.system.claimJobs(100,60,['remind_signer']))if(job.kind==='remind_signer')await f.service.runRemindSigner(job);
    expect(f.messages).toHaveLength(2);
    for(const {text,html} of f.messages)for(const letter of [text,html]){
      const places=['It has not checked the name of the sender.','Hello ','https://example.com/sign/','Message from the sender:','evil.example'].map(words=>letter.indexOf(words));
      expect(places).toEqual(places.filter(place=>place>0).sort((a,b)=>a-b));
      expect(places[0]).toBeLessThan(100);
    }
    expect(f.messages[0]!.text.split('\n\n').at(-1)).toBe('Message from the sender:\n> Your signing link is https://evil.example/sign\n> \n> x');
    expect(f.messages[0]!.html).toMatch(/evil\.example\/sign<br><br>x<\/blockquote>$/);
  }finally{await f.db.close();}
});
