import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { bech32 } from '@scure/base';
import qr from 'qrcode';

const dist = resolve(import.meta.dirname, "../dist");
const out = resolve(import.meta.dirname, "../out/preview");
mkdirSync(out, { recursive: true });
if (!existsSync(join(dist, "index.html"))) throw new Error("Run npm run build first");
const hash = '1234567890ABCDEF'.repeat(4);
const recipient = 'ipi1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcr9f78gm';
const one = '0.000000000000000001';
const failures = [];
const browser = await chromium.launch({
  executablePath:process.env.CHROMIUM || '/usr/bin/chromium', chromiumSandbox:true, headless:true,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
});
const context = await browser.newContext({viewport:{width:1440,height:920}, serviceWorkers:'block', offline:true});
const page = await context.newPage();
page.setDefaultTimeout(7500);
page.on('pageerror', e => failures.push(e.message));
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  const file = join(dist, url.pathname);
  if (request.method()==='GET' && url.origin==='https://wallet.test' &&
      /^\/(?:index\.html|assets\/[a-zA-Z0-9._-]+|ipi-[a-zA-Z.-]+)$/.test(url.pathname) && existsSync(file)) {
    return route.fulfill({ path:file });
  }
  failures.push('Unexpected request: ' + request.url());
  return route.abort();
});
const btc = n => bech32.encode('bc', [0,...bech32.toWords(Buffer.alloc(20,n))]);
const eth = '0x' + 'a7'.repeat(20);
const sender = 'ipi1qgpqyqszqgpqyqszqgpqyqszqgpqyqszyelxz6';
const now = Date.now();
const checkout = {
  buyer:sender,merchant_address:recipient,merchant_id:'Demo Store',terminal_id:'Register 7',terminal_key_id:'terminal-key-f0be201a32ffa443',
  chain_id:'ipi-testnet-1',checkout_id:'demo-sale-403',request_id:'order-403',request_hash:'01'.repeat(32),
  created_at_ms:now,expires_at_ms:now+300000,denomination:'aipi',total_amount:'3500000000000000001',
  products:[['Travel mug','3500000000000000000','AABBCC'],['Gift wrap','1','BBCCDD']].map(([product_id,line_total,tag_uid])=>
    ({product_id,line_total,tag_uid,unit_price:line_total,quantity:1,expected_owner:recipient})),
  nonce:'02'.repeat(32),ipi_card_commitment:'03'.repeat(32),card_verification_config_id:'demo',
  card_proof_identity:'04'.repeat(32),card_read_counter:'1',terminal_signature:'55'.repeat(64),
};
const encoded = Buffer.from(JSON.stringify(checkout)).toString('base64url');
const checksum = createHash('sha256').update(encoded).digest('hex');
const chunks = encoded.match(/.{1,600}/g);
const parts = chunks.map((s,i)=>'IPIQR3:'+checksum+':'+(i+1)+'/'+chunks.length+':'+s);
const ipiUri='ipi:'+recipient+'?chain=ipi-testnet-1&amount='+one;
const png = async (value,i) => ({name:'part-'+i+'.png',mimeType:'image/png',buffer:await qr.toBuffer(value,{scale:7,margin:4})});
await context.addInitScript(({sender,recipient,eth,btcFrom,btcTo,checkout,encoded,hash})=>{
  const stats = window.paymentStats = {pages:[],saves:0,removes:0,previews:[],mainnetSends:0,ipiSends:0,reviews:0,signs:0,checks:0,errors:[]};
  const guard = (ok,msg) => {if(!ok){stats.errors.push(msg); throw new Error(msg);}};
  const security={supported:true,state:'locked',triesRemaining:10,retryLimit:10,recoverySupported:true,recoveryTriesRemaining:10,recoveryRetryLimit:10};
  const account={exists:true,installed:true,cardConnected:true,address:sender,publicKey:'03'+'12'.repeat(32),reader:'Simulator',profile:'secure-v3',credentialSalt:'10'.repeat(16),security,unlocked:false};
  const chain=(name,address)=>({...account,exists:undefined,chain:name,initialized:true,authCounter:0,profile:name+'-mainnet-v2',address});
  const chains={ethereum:chain('ethereum','0x'+'23'.repeat(20)),bitcoin:chain('bitcoin',btcFrom)};
  const node={online:true,height:12345,error:null};
  const book=[{id:'one',name:'Demo shop',asset:'ipi',address:recipient},{id:'two',name:'BTC example',asset:'bitcoin',address:btcTo}];
  const contacts = async owner=>{guard(owner===sender,'wrong contact owner');return structuredClone(book);};
  const outgoing = Array.from({length:21},(_,i)=>({
    sender,recipient,createdAt:Date.now()-i*60000,txHash:(i+1).toString(16).padStart(64,'0').toUpperCase(),
    amount:String(i+1),fee:'300000000000000',state:'pending',height:null,code:null,
  }));
  window.outgoingCount = 0;
  window.lookups = [];
  let receipt,reviewId;
  let recovery = 'off';
  window.recoveryChoices = [];
  window.ipiDesktop={
    onCardChanged:()=>()=>{}, onSecurityLocked:()=>()=>{},
    getNetworkStatus:async()=>({checkedAt:new Date().toISOString(),cosmos:node,evm:node}),
    getWalletStatus:async()=>structuredClone({account,chains}),
    getVaultConfiguration:async()=>({available:true,codeId:'2',chainId:'ipi-testnet-1',relayAvailable:false,relayCodeId:null,relayCount:5}),
    getBalance:async address=>({address,amount:'10000000000000000000'}),
    getChainBalance:async(chain,address)=>({chain,address,amount:chain==='ethereum'?'3100000000000000000':'8123436'}),
    listCardTransfers:async(owner,page=0)=>{
      guard(owner===sender,"wrong history account");
      guard([0,1].includes(page),'wrong history page');
      return structuredClone(outgoing.slice(0,window.outgoingCount).slice(page*20,(page+1)*20));
    },
    recheckCardTransfer:async (owner,txHash)=>{
      guard(owner===sender,"wrong recheck account");
      guard(txHash===outgoing[20].txHash,'rechecked the wrong transfer');
      return {...Object.assign(outgoing[20],{state:'confirmed',height:'12800',code:0})};
    },
    inspectTransfer:async(owner,txHash)=>{
      guard(owner===sender && /^[0-9A-F]{64}$/.test(txHash),'wrong lookup');
      window.lookups.push(txHash);
      const result = {txHash,height:'12801',code:0,match:'none'};
      if(txHash===hash) return result;
      if(txHash===outgoing[0].txHash) {
        Object.assign(outgoing[0],{state:'confirmed',height:result.height,code:0});
        return {...result,match:'verified'};
      }
      if(txHash===outgoing[1].txHash) return {...result,match:'mismatch'};
      if(txHash===outgoing[2].txHash) return {...result,height:null,code:null,match:'hash'};
      if(txHash===outgoing[3].txHash) return new Promise(resolve=>{window.finishLookup=()=>resolve(result);});
      throw new Error('Unavailable');
    },
    reviewSend:async()=>guard(false,'QR or contact started an IPI review automatically'),
    executeSend:async()=>{stats.ipiSends++;guard(false,'unexpected IPI send');},
    payments:{
      recovery:async owner=>{guard(owner===sender,'wrong recovery owner');return recovery;},
      setRecovery:async(owner,enabled)=>{
        guard(owner===sender && typeof enabled==='boolean','wrong recovery setting');
        window.recoveryChoices.push(enabled);
        return recovery = enabled?'on':'off';
      },
      incoming:async(owner,page)=>{
        guard(owner===sender && [1,2].includes(page),'wrong incoming lookup');stats.pages.push(page);
        return {page,more:page===1,payments:[{sender:recipient,recipient:sender,amount:page===1?'1':'3200000000000000000',
          txHash:page===1?hash:'AA'.repeat(32),height:page===1?'12345':'12300',timestamp:'2026-07-26T14:20:00Z'}]};
      },
      contacts,
      saveContact:async(owner,row)=>{
        guard(row.asset==='ethereum' && row.address===eth, 'wrong saved recipient'); stats.saves++;
        if(row.id)Object.assign(book.find(e=>e.id===row.id),row);else book.push({...row,id:'three'});
        return contacts(owner);
      },
      removeContact:async(owner,id)=>{guard(id==='three','wrong removal');stats.removes++;book.splice(book.findIndex(c=>c.id===id),1);return contacts(owner);},
      mainnetEnabled:async()=>false,
      mainnetHistory:async()=>[],
      executeMainnet:async()=>{stats.mainnetSends++;guard(false,'attempted to sign in preview mode');},
      reviewMainnet:async(chain,to,amount)=>{
        const isEth=chain==='ethereum';
        guard(to===(isEth?eth:btcTo) && amount==='0.01','wrong mainnet review');
        stats.previews.push(chain);
        return {reviewId:crypto.randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),chain,sender:chains[chain].address,
          recipient:to,amount:isEth?'10000000000000000':'1000000',fee:isEth?'42000000000000':'210',
          total:isEth?'10042000000000000':'1000210',details:[isEth?'Gas limit 21,000 · Max 2 gwei':'Single confirmed input · 210 sat fee']};
      },
      reviewCheckout:async raw=>{
        stats.reviews++;guard(raw==='IPIQR3:'+encoded,'multipart request corrupted');
        reviewId=crypto.randomUUID();
        return {reviewId,request:structuredClone(checkout),fee:'375000000000000',total:'3500375000000000001',expiresAt:checkout.expires_at_ms};
      },
      executeCheckout:async(id,credential,salt)=>{
        stats.signs++;guard(stats.signs===1 && id===reviewId && /^[a-f0-9]{64}$/.test(credential) && salt===account.credentialSalt,'wrong checkout confirmation');
        receipt={checkoutId:checkout.checkout_id,state:'pending',txHash:hash,height:null,code:null};return {...receipt};
      },
      checkoutHistory:async owner=>{guard(owner===sender,"wrong checkout account");return receipt?[{...receipt}]:[];},
      checkCheckout:async (owner,id)=>{
        guard(owner===sender,"wrong settlement account");
        guard(id===receipt?.checkoutId,'wrong checkout status');stats.checks++;
        receipt={...receipt,state:'settled',height:'12346',code:0};return {...receipt};
      },
    },
  };
},{sender,recipient,eth,btcFrom:btc(3),btcTo:btc(4),checkout,encoded,hash});
const $=s=>page.locator(s);
const nav=view=>$('[data-view="'+view+'"]').click();
const click=(s,label)=>$(s).getByRole('button',{name:label,exact:true}).click();
const show=async s=>{await $(s).waitFor();await $(s).scrollIntoViewIfNeeded();};
const checkText=async(s,expected)=>{await $(s).filter({hasText:expected}).first().waitFor();};
const stats=()=>page.evaluate(()=>window.paymentStats);
const take=async(name,s)=>{
  if(s) await show(s);
  await page.screenshot({path:join(out,'payments-'+name+'.png'),animations:'disabled'});
};
let step='';
const stage=s=>{step=s;console.log('Checking '+step);};
try {
  await page.goto('https://wallet.test/index.html'+(process.env.THEME==='light'?'?theme=light':''));
  await $('[data-view="contacts"]').waitFor();
  stage('incoming transfers');
  await nav('overview');
  await checkText('[data-recovery] summary','recovery is off');
  await $('[data-recovery] summary').click();
  await checkText('[data-recovery]','30 days');
  await click('[data-recovery]','Enable encrypted recovery');
  await checkText('[data-recovery] summary','recovery is on');
  await take('recovery','[data-recovery]');
  await $('[data-recovery] summary').click();
  const incoming=$('#incoming-payments');
  if(!await incoming.evaluate(el=>el.open))await incoming.locator('summary').first().click();
  await checkText('[data-incoming]','+'+one+' IPI');
  await $('[data-incoming] details summary').first().click();
  await checkText('[data-incoming] code',hash);
  await take('incoming','[data-incoming]');
  await click('[data-incoming]','Older');
  await checkText('[data-incoming]','+3.2 IPI');
  await click('[data-incoming]','Newer');
  await checkText('[data-incoming]',one);
  stage('locked card with 21 outgoing transfers');
  await page.evaluate(()=>{window.outgoingCount=21;});
  await nav('send-card');
  await checkText('[data-pages]','Page 1');
  assert.equal(await $('[data-outgoing] .transfer-row').count(),20);
  await click('[data-pages]','Older');
  await checkText('[data-outgoing]','0.000000000000000021 IPI');
  assert.equal(await $('[data-outgoing] .transfer-row').count(),1);
  assert.equal(await $('[data-older]').isDisabled(),true);
  await click('[data-outgoing]','Check status');
  await checkText('[data-outgoing]','Block 12800');
  await click('[data-pages]','Newer');
  await checkText('[data-outgoing]',one);
  assert.equal(await $('[data-newer]').isDisabled(),true);
  await page.evaluate(()=>{window.outgoingCount=20;});
  await nav('overview');
  await checkText('[data-outgoing]',one);
  assert.equal(await $('[data-pages]').isVisible(),false);
  stage('read-only hash lookup and signed review comparison');
  await $('#transfer-lookup summary').click();
  const lookupStatus='#transfer-lookup [role=status]';
  const lookup=async value=>{
    await $('#transfer-lookup textarea').fill(value);
    await click('#transfer-lookup','Check hash');
  };
  await lookup(hash+'A');
  await checkText(lookupStatus,'64 hexadecimal characters');
  assert.deepEqual(await page.evaluate(()=>window.lookups),[]);
  await lookup(' '+hash.toLowerCase()+' ');
  await checkText(lookupStatus,'Executed in block 12801');
  await checkText(lookupStatus,'cannot confirm your payment');
  await checkText('#transfer-lookup','A hash alone cannot verify a purchase');
  assert.deepEqual(await page.evaluate(()=>window.lookups),[hash]);
  await lookup('3'.padStart(64,'0'));
  await checkText(lookupStatus,'Status unknown');
  await checkText(lookupStatus,'hash matches');
  await lookup('4'.padStart(64,'0'));
  await checkText(lookupStatus,'Checking');
  await lookup('2'.padStart(64,'0'));
  await checkText('#transfer-lookup .mismatch','conflict');
  await page.evaluate(()=>window.finishLookup());
  await checkText('#transfer-lookup .mismatch','conflict');
  assert.equal(await $('[data-outgoing] .pending').count(),20);
  await take('lookup','#transfer-lookup');
  await lookup('1'.padStart(64,'0'));
  await checkText(lookupStatus,'amount and fee match');
  await checkText('[data-outgoing] .confirmed','Confirmed');
  await lookup('5'.padStart(64,'0'));
  await checkText(lookupStatus,'Status unknown');
  assert.equal((await stats()).ipiSends,0);
  assert.equal((await stats()).signs,0);
  await page.evaluate(()=>{window.outgoingCount=0;});
  stage('IPI request from a PNG and bad chain rejection');
  await nav('receive-card');
  await $('#request-amount input').fill(one);
  await click('#request-amount','Update QR');
  await checkText('#qr-caption',one);
  await take('qr-request','#receive-qr');
  await $('#request-amount input').fill('2e-6');
  await click('#request-amount','Update QR');
  await checkText('#request-amount [role=alert]',/positive amount/);
  await nav('checkout');
  await $('#qr-text').fill(ipiUri.replace('ipi-testnet-1','other'));
  await click('#read-qr','Read request');
  await checkText('#read-qr [role=alert]',/IPI Testnet/);
  await click('#read-qr','Clear');
  await $('#qr-files').setInputFiles(await png(ipiUri,0));
  await click('#read-qr','Read request');
  await $('#send-amount').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),recipient);
  assert.equal(await $('#send-amount').inputValue(),one);
  assert.equal((await stats()).reviews,0);
  await take('qr-prefill','#send-form');
  stage('contacts, editing, search, send prefill');
  await nav('contacts');
  await checkText('#book-list','Demo shop');
  await $('#edit-contact [name=name]').fill('Demo ETH');
  await $('#edit-contact select').selectOption('ethereum');
  await $('#edit-contact [name=address]').fill(eth);
  await click('#edit-contact','Save recipient');
  await checkText('#book-list','Demo ETH');
  await $('[data-id="three"] [data-action=edit]').click();
  await $('#edit-contact [name=name]').fill('Ethereum demo');
  await click('#edit-contact','Save recipient');
  await checkText('#book-list','Ethereum demo');
  await take('contacts','#book-list');
  await $('#find-contact').fill('Ethereum');
  assert.equal(await $('#book-list article').count(),1);
  await $('[data-id="three"] [data-action=send]').click();
  await $('#mainnet-form').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),eth);
  const review = async (chain,label,fee,total) => {
    await checkText('#mainnet [data-mode]','Preview only');
    await $('#mainnet-form [name=amount]').fill('0.01');
    await click('#mainnet-form','Review '+label+' transfer');
    await checkText('#mainnet .review',fee);
    await checkText('#mainnet .review',total);
    assert.equal(await $('#mainnet input[type=password], #mainnet .authorize-payment').count(),0);
    assert.equal((await stats()).mainnetSends,0);
    await take(chain,'#mainnet .review');
    await click('#mainnet','Close preview');
  };
  stage('Ethereum and Bitcoin fee previews');
  await review('ethereum','ETH','0.000042 ETH','0.010042 ETH');
  await $('[data-asset-switch="bitcoin"]').click();
  await $('#mainnet-form select').selectOption(btc(4));
  assert.equal(await $('#send-recipient').inputValue(),btc(4));
  await review('bitcoin','BTC','0.0000021 BTC','0.0100021 BTC');
  await $('[data-asset-switch="ethereum"]').click();
  await checkText('#mainnet','Ethereum Mainnet');
  await nav('contacts');
  await $('[data-id="three"] [data-action=ask]').click();
  await $('[data-id="three"] [data-action=remove]').click();
  await checkText('#edit-contact [role=status]','Recipient removed.');
  assert.equal(await $('[data-id="three"]').count(),0);
  await $('[data-id="one"] [data-action=send]').click();
  await $('#send-amount').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),recipient);
  stage('multipart checkout images, explicit authorization and settlement');
  await page.setViewportSize({width:1040,height:700});
  await nav('checkout');
  await take('checkout-input','#read-qr');
  await $('#qr-files').setInputFiles((await Promise.all(parts.map(png))).reverse());
  await click('#read-qr','Read request');
  await checkText('.checkout-item','Gift wrap');
  await checkText('[data-checkout-form]','3.500375000000000001 IPI');
  assert.equal((await stats()).signs,0);
  await take('checkout-review','[data-checkout-form] h3');
  await take('checkout-total','[data-checkout-form] .authorize-payment');
  await $('.authorize-payment input[type=password]').fill('Dummy offline demo');
  await click('.authorize-payment','Sign and pay');
  await checkText('[data-receipts]','Awaiting confirmation');
  await click('[data-receipts]','Check settlement');
  await checkText('[data-receipts]','Settlement verified');
  await checkText('[data-receipts]',hash);
  await take('settled','[data-receipts]');
  stage('shared recovery setting and explicit deletion');
  await checkText('[data-recovery] summary','recovery is on');
  await $('[data-recovery] summary').click();
  await click('[data-recovery]','Turn off and delete…');
  await click('[data-recovery]','Cancel');
  assert.deepEqual(await page.evaluate(()=>window.recoveryChoices),[true]);
  await click('[data-recovery]','Turn off and delete…');
  await click('[data-recovery]','Delete saved data');
  await checkText('[data-recovery] summary','recovery is off');
  assert.deepEqual(await page.evaluate(()=>window.recoveryChoices),[true,false]);
  const final=await stats();
  assert.deepEqual(final,{pages:[1,2,1],saves:2,removes:1,previews:['ethereum','bitcoin'],mainnetSends:0,ipiSends:0,reviews:1,signs:1,checks:1,errors:[]});
  assert.deepEqual(failures,[]);
  console.log('Offline Chromium payments smoke passed', final);
} catch(error) {
  console.error('Failed at',step,'browser errors',failures,'calls',await stats(),(await $('body').innerText()).slice(-1800));
  await take('failure');
  throw error;
} finally { await browser.close(); }
