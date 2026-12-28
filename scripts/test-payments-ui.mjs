import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { base58, bech32 } from '@scure/base';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import qr from 'qrcode';
import jsQR from 'jsqr';

const dist = resolve(import.meta.dirname, "../dist");
const out = resolve(import.meta.dirname, "../out/preview");
mkdirSync(out, { recursive: true });
if (!existsSync(join(dist, "index.html")) || !existsSync(resolve(dist, "../dist-electron/evm-networks.js"))) {
  throw new Error("Run npm run build first");
}
const { portfolio, assetCatalog } = await import('../dist-electron/portfolio.js');
const { EVM_NETWORKS } = await import('../dist-electron/evm-networks.js');
const { supportsTransfers } = await import('../dist-electron/evm-fees.js');
const { TOKEN_PRESETS } = await import('../dist-electron/erc20.js');
const { WATCH_NETWORKS } = await import('../dist-electron/watch-networks.js');
const { NATIVE_COINS } = await import('../dist-electron/native-coins.js');
const catalog = {
  evm:EVM_NETWORKS.map(({name,chainId,symbol})=>({name,chainId,symbol,transfers:supportsTransfers(chainId)})),
  tokens:TOKEN_PRESETS,watch:WATCH_NETWORKS,
};
const usdc = catalog.tokens.find(row=>row.chainId===137 && row.symbol==='USDC');
assert.ok(usdc);
const customContract = '0x'+'34'.repeat(20);
const solanaAddress = base58.encode(Buffer.alloc(32,7));
const splTokens = [
  {mint:base58.encode(Buffer.alloc(32,8)),program:'SPL',decimals:6,balance:'1000001'},
  {mint:base58.encode(Buffer.alloc(32,9)),program:'Token-2022',decimals:9,balance:'9007199254740993'},
];
const { nativeAddress } = await import('../dist-electron/native-assets.js');
const native = {
  xrp:{profile:'ethereum',symbol:'XRP',fee:'12',cost:'0.000012',total:'1.000012'},
  tron:{profile:'ethereum',symbol:'TRX',fee:'267000',cost:'0.267',total:'1.267'},
  litecoin:{profile:'ethereum',symbol:'LTC',fee:'1410',cost:'0.0000141',total:'1.0000141'},
  dogecoin:{profile:'bitcoin',symbol:'DOGE',fee:'226000',cost:'0.00226',total:'1.00226'},
  dash:{profile:'ethereum',symbol:'DASH',fee:'2260',cost:'0.0000226',total:'1.0000226'},
  cosmos:{profile:'ethereum',symbol:'ATOM',fee:'5000',cost:'0.005',total:'1.005',memo:'Order  42 <public>'},
  osmosis:{profile:'ethereum',symbol:'OSMO',fee:'20000',cost:'0.02',total:'1.02'},
};
const addresses={};
for (const {id,profile,decimals,cosmosChain} of NATIVE_COINS) {
  const account = factor => nativeAddress(id,profile,secp256k1.Point.BASE.multiply(factor).toBytes(true));
  addresses[id] = account(profile==='ethereum'?31n:32n);
  const coin=native[id];
  if(!coin) continue;
  assert.equal(coin.profile,profile);
  coin.address = addresses[id];
  coin.cosmosChain = cosmosChain;
  coin.recipient = account(45n);
  coin.unit = String(10n**BigInt(decimals));
}
const hash = '1234567890ABCDEF'.repeat(4);
const recipient = 'ipi1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcr9f78gm';
const one = '0.000000000000000001';
const failures = [];
const browser = await chromium.launch({
  executablePath:process.env.CHROMIUM || '/usr/bin/chromium', chromiumSandbox:true, headless:true,
  ignoreDefaultArgs:['--hide-scrollbars'],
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
const chainId='ipi-r1-finance-37905100-1';
const ipiUri='ipi:'+recipient+'?chain='+chainId+'&amount='+one;
const png = async (value,i) => ({name:'part-'+i+'.png',mimeType:'image/png',buffer:await qr.toBuffer(value,{scale:7,margin:4})});
await context.exposeFunction("reviewCatalog", (reader,chains) => assetCatalog(catalog,reader,chains.ethereum,chains.bitcoin));
await context.exposeFunction("reviewPortfolio", (owner,raw,request,checked) => portfolio(owner,raw,request,catalog,checked));
await context.addInitScript(({sender,recipient,eth,btcFrom,btcTo,chainId,hash,catalog,usdc,customContract,solanaAddress,splTokens,native,addresses})=>{
  const stats = window.paymentStats = {pages:[],saves:0,removes:0,previews:[],assetReads:[],nativeReads:[],mainnetSends:0,ipiSends:0,reviews:0,signs:0,checks:0,errors:[]};
  const guard = (ok,msg) => {if(!ok){stats.errors.push(msg); throw new Error(msg);}};
  const security={supported:true,state:'locked',triesRemaining:10,retryLimit:10,recoverySupported:true,recoveryTriesRemaining:10,recoveryRetryLimit:10};
  const account={exists:true,installed:true,cardConnected:true,address:sender,publicKey:'03'+'12'.repeat(32),reader:'Simulator',profile:'secure-v3',credentialSalt:'10'.repeat(16),security,unlocked:false};
  const chain=(name,address)=>({...account,exists:undefined,chain:name,initialized:true,authCounter:0,profile:name+'-mainnet-v2',address});
  const chains={ethereum:chain('ethereum','0x'+'23'.repeat(20)),bitcoin:chain('bitcoin',btcFrom)};
  const polygon=catalog.evm.find(row=>row.chainId===137);
  const currency={chainId:137,name:polygon.name,nativeSymbol:polygon.symbol};
  const isUsdc=target=>target?.chainId===137 && target.contract===usdc.contract;
  const node={online:true,height:12345,error:null};
  const book=[{id:'one',name:'Demo shop',asset:'ipi',address:recipient},{id:'two',name:'BTC example',asset:'bitcoin',address:btcTo}];
  const bookMock=window.bookMock={
    state:'missing',contactless:false,tries:10,rows:[],localReads:0,initializations:0,unlocks:0,
    locks:0,writes:0,removals:0,session:null,sequence:0,delay:false,
  };
  const contactSalt='3a'.repeat(16);
  let contactCredential;
  const snapshot=()=>{
    bookMock.session='mock-session-'+(++bookMock.sequence);
    return {session:bookMock.session,rows:structuredClone(bookMock.rows)};
  };
  const checkSession=(owner,session)=>{
    guard(owner===sender && session && session===bookMock.session,'stale contacts session');
  };
  const checkCredential=(owner,salt,credential)=>{
    guard(owner===sender && salt===contactSalt && /^[0-9a-f]{64}$/.test(credential),'wrong contacts credential format or scope');
  };
  const cardContacts={
    info:async owner=>{
      guard(owner===sender,'wrong card contacts owner');
      if(bookMock.waitForInfo) await new Promise(resolve=>{window.finishBookInfo=resolve;});
      if(bookMock.state==='error') throw new Error('Offline reader');
      const {state,contactless,tries}=bookMock;
      if(contactless) return {state:'contactless',contactless:true};
      return state==='missing'?{state}:{state,salt:contactSalt,contactless,tries,revision:0};
    },
    initialize:async(owner,salt,credential,ipi,ipiSalt)=>{
      checkCredential(owner,salt,credential);
      guard(ipiSalt===account.credentialSalt && /^[0-9a-f]{64}$/.test(ipi) && ipi!==credential,'missing separate card verification');
      guard(bookMock.state==='factory' && !bookMock.contactless,'wrong activation state');
      bookMock.initializations++;
      bookMock.state='active';
      contactCredential=credential;
      return snapshot();
    },
    unlock:async(owner,salt,credential)=>{
      checkCredential(owner,salt,credential);
      guard(bookMock.state==='active' && !bookMock.contactless,'wrong unlock state');
      bookMock.unlocks++;
      if(credential!==contactCredential){
        bookMock.tries--;
        throw new Error('Incorrect Contacts Password');
      }
      const result=snapshot();
      if(bookMock.delay) await new Promise(resolve=>{window.finishBookUnlock=resolve;});
      return result;
    },
    save:async(owner,session,item)=>{
      checkSession(owner,session);
      if(bookMock.interruptWrite) {
        window.expireBook();
        throw new Error('Simulated interrupted write');
      }
      bookMock.writes++;
      if(item.id) Object.assign(bookMock.rows.find(row=>row.id===item.id),item);
      else {
        guard(bookMock.rows.length<200,'contacts capacity exceeded');
        bookMock.rows.push({...item,id:'card-'+bookMock.writes});
      }
      return snapshot();
    },
    remove:async(owner,session,id)=>{
      checkSession(owner,session);
      bookMock.removals++;
      guard(bookMock.rows.some(row=>row.id===id),'wrong on-card removal');
      bookMock.rows=bookMock.rows.filter(row=>row.id!==id);
      return snapshot();
    },
    lock:async()=>{
      if(bookMock.failLock) throw new Error('Reader unavailable');
      bookMock.locks++;
      bookMock.session=null;
    },
    onLocked:callback=>{window.expireBook=()=>{bookMock.session=null;callback();};return ()=>{};},
  };
  const contacts = async owner=>{guard(owner===sender,'wrong contact owner');bookMock.localReads++;return structuredClone(book);};
  const outgoing = Array.from({length:21},(_,i)=>({
    sender,recipient,createdAt:Date.now()-i*60000,txHash:(i+1).toString(16).padStart(64,'0').toUpperCase(),
    amount:String(i+1),fee:'300000000000000',state:'pending',height:null,code:null,
  }));
  window.outgoingCount = 0;
  window.lookups = [];
  let recovery = 'off';
  window.recoveryChoices = [];
  let checkedToken;
  window.ipiDesktop={
    portfolio:(owner,raw,request)=>window.reviewPortfolio(owner,raw,request,checkedToken),
    cardContacts,
    onCardChanged:callback=>{window.changeCard=callback;return ()=>{};},
    onSecurityLocked:callback=>{window.lockSession=callback;return ()=>{};},
    getNetworkStatus:async()=>({checkedAt:new Date().toISOString(),cosmos:node}),
    getWalletStatus:async()=>structuredClone({account,chains}),
    getVaultConfiguration:async()=>({available:false,codeId:null,chainId,relayAvailable:false,relayCodeId:null,relayCount:5}),
    getBalance:async address=>({address,amount:'10000000000000000000'}),
    getChainBalance:async(chain,address)=>({chain,address,amount:chain==='ethereum'?'3100000000000000000':'8123436'}),
    copyAddress:async address=>{
      guard(address===sender || address===chains.ethereum.address || address===chains.bitcoin.address,'wrong profile copied');
      window.copiedAccount=address;
    },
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
    reviewSend:async(address,amount)=>{
      guard(window.allowIpiReview && address===recipient && amount==='0.000000000000000001','unexpected IPI review');
      return {reviewId:crypto.randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),
        sender,recipient:address,amount:'1',fee:'300000000000000',balance:'10000000000000000000',
        chainId:window.reviewChain??chainId,hasPendingMatch:false};
    },
    executeSend:async()=>{stats.ipiSends++;guard(false,'unexpected IPI send');},
    assets:{
      catalog:async()=>window.reviewCatalog(account.reader,chains),
      copyNative:async(owner,id,address)=>{
        guard(owner===sender && addresses[id]===address,'wrong card address copied');
      },
      nativeAddresses:async (owner,ids)=>{
        guard(owner===sender,'wrong native address owner');
        if(window.addressFailure) throw new Error('Simulated address failure');
        if(ids){
          guard(ids.every(id=>Object.hasOwn(addresses,id)),'unknown card account');
          window.derivedIds=ids;
          return Object.fromEntries(ids.map(id=>[id,addresses[id]]));
        }
        return structuredClone(addresses);
      },
      solanaTokens:async(owner,address)=>{
        guard(owner===sender && address===solanaAddress,'wrong Solana token owner');
        stats.assetReads.push('SPL');
        if(!window.finishTokens) return new Promise(resolve=>{window.finishTokens=()=>resolve(structuredClone(splTokens));});
        return structuredClone(splTokens);
      },
      evmBalance:async(owner,address,target)=>{
        guard(owner===sender && address===chains.ethereum.address && target.chainId===137,'wrong EVM account');
        const base={...currency,address,contract:target.contract};
        if(target.contract===null){
          stats.assetReads.push('POL');
          return new Promise(resolve=>{window.finishAsset=()=>resolve({...base,known:true,symbol:'POL',decimals:18,balance:'9000000000000000000'});});
        }
        if(target.contract===customContract){
          stats.assetReads.push('custom');
          checkedToken='evm-'+target.chainId+':'+target.contract;
          return {...base,known:false,symbol:'DEMO',decimals:8,balance:'300000001'};
        }
        guard(isUsdc(target),'wrong EVM token');
        stats.assetReads.push('USDC');
        return {...base,...usdc,known:true,balance:'12500001'};
      },
      watchBalance:async(owner,id,address)=>{
        if(Object.hasOwn(native,id)){
          guard(owner===sender && address===native[id].address,'wrong card-derived address');
          stats.nativeReads.push(id);
          return {id,address,balance:String(BigInt(native[id].unit)*3n+1n)};
        }
        guard(owner===sender && id==='solana' && address===solanaAddress,'wrong watch address or network');
        stats.assetReads.push(id);
        return {id,address,balance:'2000000001'};
      },
    },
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
      mainnetEnabled:async target=>{
        window.previewTarget=target;
        if(window.delayAccess){
          window.delayAccess=false;
          return new Promise(resolve=>{window.finishAccess=()=>resolve(true);});
        }
        return false;
      },
      mainnetHistory:async(chain,target)=>{window.historyTarget={chain,target};return [];},
      executeMainnet:async()=>{stats.mainnetSends++;guard(false,'attempted to sign in preview mode');},
      reviewMainnet:async(chain,to,amount,target)=>{
        const isEth=chain==='ethereum';
        if(target?.native){
          const id=target.native, coin=native[id];
          guard(coin && coin.profile===chain && to===coin.recipient && amount==='1','wrong native preview');
          guard(id==='xrp'?target.tag===0:!Object.hasOwn(target,'tag'),'wrong destination tag');
          guard(coin.memo?target.memo===coin.memo:!Object.hasOwn(target,'memo'),'wrong public memo');
          stats.previews.push(id);
          return {reviewId:crypto.randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),
            chain,coin:structuredClone(target),sender:coin.address,recipient:to,amount:coin.unit,fee:coin.fee,
            total:String(BigInt(coin.unit)+BigInt(coin.fee)),details:[]};
        }
        if(target){
          guard(isEth && isUsdc(target) && to===eth && amount==='1.000001','wrong token preview');
          stats.previews.push('polygon-usdc');
          return {reviewId:crypto.randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),chain,sender:chains.ethereum.address,
            asset:{...currency,...usdc},recipient:to,amount:'1000001',fee:'1875000000000000',total:'1875000000000000',
            details:['EIP-1559 · Chain ID 137 · Nonce 7 · Gas limit 62500','Max fee 30000000000 wei/gas · Priority fee 25000000000 wei/gas']};
        }
        guard(to===(isEth?eth:btcTo) && amount==='0.01','wrong mainnet review');
        stats.previews.push(chain);
        return {reviewId:crypto.randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),chain,sender:chains[chain].address,
          recipient:to,amount:isEth?'10000000000000000':'1000000',fee:isEth?'42000000000000':'210',
          total:isEth?'10042000000000000':'1000210',details:[isEth?'Gas limit 21,000 · Max 2 gwei':'Single confirmed input · 210 sat fee']};
      },
      reviewCheckout:async()=>{stats.reviews++;guard(false,'unexpected terminal review');},
      executeCheckout:async()=>{stats.signs++;guard(false,'unexpected terminal signature');},
      checkCheckout:async()=>{stats.checks++;guard(false,'unexpected terminal settlement');},
    },
  };
  if(new URLSearchParams(location.search).has('disconnected')){
    const empty={installed:false,address:null,publicKey:null,reader:'',profile:'none',credentialSalt:null,unlocked:false,
      security:{supported:false,state:'disconnected',recoverySupported:false}};
    const unavailable=chain=>({...empty,chain,initialized:false,authCounter:null});
    window.ipiDesktop.getWalletStatus=async()=>({
      account:{...empty,exists:false,cardConnected:false},
      chains:{ethereum:unavailable('ethereum'),bitcoin:unavailable('bitcoin')},
    });
    window.ipiDesktop.getBalance=window.ipiDesktop.getChainBalance=async()=>guard(false,'balance without a wallet');
  }
},{sender,recipient,eth,btcFrom:btc(3),btcTo:btc(4),chainId,hash,catalog,usdc,customContract,solanaAddress,splTokens,native,addresses});
const $=s=>page.locator(s);
const choiceText=async selector=>(await $(selector).innerText()).trim();
const tokenLabel=token=>token.symbol+' · '+token.contract.slice(0,8)+'…'+token.contract.slice(-6);
const choose=async(selector,label)=>{
  await $(selector).click();
  await page.getByRole('option',{name:label,exact:true}).click();
  await page.getByRole('listbox').waitFor({state:'hidden'});
};
const nav=view=>$('[data-view="'+view+'"]').click();
const click=(s,label)=>$(s).getByRole('button',{name:label,exact:true}).click();
const show=async s=>{await $(s).waitFor();await $(s).scrollIntoViewIfNeeded();};
const checkText=async(s,expected)=>{await $(s).filter({hasText:expected}).first().waitFor();};
const stats=()=>page.evaluate(()=>window.paymentStats);
const assertQr=async(selector,expected)=>{
  await $(selector).waitFor();
  const matrix = await $(selector).evaluate(canvas=>({
    pixels:[...canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data],
    width:canvas.width, height:canvas.height,
  }));
  assert.equal(jsQR(new Uint8ClampedArray(matrix.pixels),matrix.width,matrix.height)?.data,expected);
};
const assertAddressQr=async expected=>{
  await $('#native-show').click();
  await assertQr('.native-qr canvas',expected);
};
const take=async(name,s)=>{
  if(s) await show(s);
  const suffix=process.env.THEME==='light'?'-light':'';
  await page.screenshot({path:join(out,'payments-'+name+suffix+'.png'),animations:'disabled'});
};
let step='';
const stage=s=>{step=s;console.log('Checking '+step);};
const openAssetPicker=async()=>{
  if(await $('[aria-current=page]').getAttribute('data-view')!=='overview') await nav('overview');
  await $('#open-assets').click();
  await show('#network-search');
  assert.equal(await $('[aria-current=page]').getAttribute('data-view'),'overview');
};
const portfolioRow=key=>$('[data-portfolio-key="'+key+'"]');
const openAccount=async key=>{
  await portfolioRow(key).click();
  await $('#portfolio-remove').waitFor();
  assert.equal(await $('[aria-current=page]').getAttribute('data-view'),'overview');
  assert.equal(await $('#network-search').count(),0);
};
const addAccount=async key=>{
  await $('#portfolio-add').click();
  await portfolioRow(key).waitFor();
  assert.equal(await portfolioRow(key).count(),1);
  assert.equal(await $('#assets').count(),0);
};
const removeAccount=async key=>{
  await $('#portfolio-remove').click();
  await portfolioRow(key).waitFor({state:'detached'});
  assert.equal(await portfolioRow(key).count(),0);
};
const checkAssetReads=async (expected=[])=>{
  const {assetReads,nativeReads,errors}=await stats();
  assert.deepEqual({assetReads,nativeReads,errors},{assetReads:expected,nativeReads:[],errors:[]});
};
const testAccountTransfer=async ethUsdc=>{
  stage('download, preview and confirm a local account list');
  const other=await context.newPage();
  other.setDefaultTimeout(7500);
  other.on('pageerror',e=>failures.push(e.message));
  try{
    await other.goto(page.url());
    const panel=other.locator('.portfolio-transfer');
    const xrp=other.locator('[data-portfolio-key="xrp"]');
    await xrp.waitFor();
    assert.ok(await panel.locator('#portfolio-export').isHidden());
    await panel.locator('summary').click();
    const downloading=other.waitForEvent('download');
    await panel.locator('#portfolio-export').click();
    const download=await downloading;
    const buffer=readFileSync(await download.path());
    assert.equal(JSON.parse(buffer).entries.length,3);
    assert.ok(!buffer.includes(sender) && !buffer.includes('DEMO'));
    await xrp.click();
    await other.locator('#portfolio-remove').click();
    await xrp.waitFor({state:'detached'});
    await panel.locator('summary').click();
    const file={name:download.suggestedFilename(),mimeType:'application/json',buffer};
    await panel.locator('#portfolio-file').evaluate((input,text)=>{
      const file=new File([text],'slow.json',{type:'application/json'});
      file.text=()=>new Promise(resolve=>{window.finishPreview=()=>resolve(text);});
      const transfer=new DataTransfer();
      transfer.items.add(file);
      input.files=transfer.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    },buffer.toString());
    await panel.locator('#portfolio-file').setInputFiles({...file,buffer:Buffer.alloc(256*1024+1)});
    await other.evaluate(()=>window.finishPreview());
    await panel.getByRole('status').filter({hasText:'256 KiB'}).waitFor();
    assert.ok(await panel.locator('#portfolio-merge').isHidden());
    const choosing=other.waitForEvent('filechooser');
    await panel.locator('#portfolio-import').click();
    await (await choosing).setFiles(file);
    await panel.locator('#portfolio-merge').waitFor();
    const text=await panel.locator('ul').innerText();
    for(const label of ['XRP Ledger',ethUsdc.contract,customContract,'Unverified token']) assert.ok(text.includes(label));
    assert.equal(await xrp.count(),0);
    await panel.locator('#portfolio-merge').evaluate(button=>{
      document.querySelector('[data-view="hardware"]').click();
      button.click();
    });
    await other.locator('[data-view="overview"]').click();
    await panel.locator('summary').click();
    assert.equal(await xrp.count(),0);
    await panel.locator('#portfolio-file').setInputFiles(file);
    await panel.locator('#portfolio-merge').click();
    await xrp.waitFor();
    assert.equal(await other.locator('[data-portfolio-key]').count(),3);
    const {assetReads,nativeReads,errors}=await other.evaluate(()=>window.paymentStats);
    assert.deepEqual({assetReads,nativeReads,errors},{assetReads:[],nativeReads:[],errors:[]});
  }finally{await other.close();}
};
const testPortfolio=async()=>{
  const ethUsdc=catalog.tokens.find(t=>t.chainId===1 && t.symbol==='USDC');
  const usdcKey='evm-1:'+ethUsdc.contract.toLowerCase();
  const customKey='evm-137:'+customContract;
  assert.equal(await $('[data-portfolio-key]').count(),0);
  await openAssetPicker();
  await $('[data-network="xrp"]').click();
  await checkText('#native-address',native.xrp.address);
  await take('overview-add-xrp','#portfolio-add');
  await addAccount('xrp');
  await openAccount('xrp');
  assert.deepEqual(await page.evaluate(()=>window.derivedIds),['xrp']);
  await checkText('#native-address',native.xrp.address);
  await removeAccount('xrp');
  await openAssetPicker();
  await $('[data-network="xrp"]').click();
  await checkText('#native-address',native.xrp.address);
  await addAccount('xrp');
  await openAssetPicker();
  await $('#network-search').fill('USDC');
  await $('[data-network="evm-1"]').click();
  assert.equal(await choiceText('#asset-currency'),tokenLabel(ethUsdc));
  await addAccount(usdcKey);
  await $('#filter-accounts').fill(ethUsdc.contract);
  assert.equal(await $('.asset-row:visible').count(),1);
  assert.ok(await portfolioRow(usdcKey).isVisible());
  await $('#filter-accounts').fill('');
  assert.equal(await portfolioRow(usdcKey).evaluate(row=>row.previousElementSibling?.dataset.asset),'ethereum');
  await page.mouse.move(0,0);
  await take('overview-portfolio','[data-portfolio-key="xrp"]');
  await choose('#asset-select','XRP Ledger · XRP');
  await checkText('#native-address',native.xrp.address);
  await take('overview-xrp-details');
  await $('#close-assets').click();
  await openAccount(usdcKey);
  await checkText('[data-network-details]',ethUsdc.contract);
  await $('#close-assets').click();
  await checkAssetReads();

  stage('custom ERC-20 is checked before adding and remains view-only');
  await openAssetPicker();
  await $('#network-search').fill(customContract);
  assert.equal(await $('#asset-check,#portfolio-add,#asset-transfer').count(),0);
  await $('[data-network="evm-137"]').click();
  assert.equal(await choiceText('#asset-currency'),'Other ERC-20 contract…');
  assert.equal(await $('#asset-contract').inputValue(),customContract);
  assert.equal(await $('#portfolio-add:enabled').count(),0);
  await $('#asset-check').click();
  await checkText('#asset-balance','3.00000001 DEMO');
  await $('#asset-contract').fill('0x'+'56'.repeat(20));
  assert.equal(await $('#portfolio-add:enabled').count(),0);
  await $('#asset-contract').fill(customContract);
  await $('#asset-check').click();
  await checkText('#asset-balance','3.00000001 DEMO');
  await addAccount(customKey);
  await checkText('[data-portfolio-key="'+customKey+'"]','3.00000001 DEMO');
  await checkAssetReads(['custom','custom']);

  stage('restoring accounts by card on reload and card swap');
  await page.reload();
  const assertRestored=async()=>{
    for(const key of ['xrp',usdcKey,customKey]) await portfolioRow(key).waitFor();
    assert.equal(await $('[data-portfolio-key]').count(),3);
  };
  await assertRestored();
  assert.ok((await portfolioRow(customKey).innerText()).includes('Unverified'));
  assert.ok(!(await portfolioRow(customKey).innerText()).includes('3.00000001'));
  await openAssetPicker();
  await $('[data-network="xrp"]').click();
  await checkText('[data-membership]','Already in Card accounts');
  assert.equal(await $('#portfolio-add').count(),0);
  await $('#close-assets').click();
  await openAccount(customKey);
  assert.equal(await $('#asset-contract').inputValue(),customContract);
  assert.equal(await $('#asset-contract').isEditable(),false);
  assert.equal(await $('#asset-transfer').count(),0);
  await $('#close-assets').click();
  await $('[data-asset="ethereum"]').click();
  await page.evaluate(({recipient,eth})=>{
    const api=window.ipiDesktop;
    const read=api.getWalletStatus;
    window.switchPortfolioCard=second=>{
      api.getWalletStatus=second?async()=>{
        const wallet=await read();
        wallet.account.address=recipient;
        wallet.chains.ethereum.address=eth;
        return wallet;
      }:read;
      window.changeCard();
    };
    window.switchPortfolioCard(true);
  },{recipient,eth});
  await checkText('#wallet-address',eth);
  assert.equal(await $('[data-portfolio-key]').count(),0);
  await page.evaluate(()=>window.switchPortfolioCard(false));
  await assertRestored();
  await testAccountTransfer(ethUsdc);
  await openAccount('xrp');
  await checkText('#native-address',native.xrp.address);
  await removeAccount('xrp');
  for(const key of [usdcKey,customKey]){
    await openAccount(key);
    await removeAccount(key);
  }
  await checkAssetReads();
  await page.reload();
  await checkText('#wallet-balance','10 IPI');
  assert.equal(await $('[data-portfolio-key]').count(),0);
};
try {
  const theme=process.env.THEME==='light'?'light':'dark';
  const url='https://wallet.test/index.html?theme='+theme;
  stage('overview account picker without a wallet session');
  await page.goto(url+'&disconnected');
  await checkText('#card-status','No card connected');
  await take('overview-disconnected');
  await page.setViewportSize({width:1040,height:700});
  assert.equal(await $('[data-view="assets"], [data-explore]').count(),0);
  await openAssetPicker();
  await $('[data-network="xrp"]').click();
  assert.equal(await $('#portfolio-add:enabled').count(),0);
  assert.equal(await $('#asset-check').isDisabled(),true);
  await $('#close-assets').click();
  await checkAssetReads();
  await page.setViewportSize({width:1440,height:920});
  await page.goto(url);
  await $('[data-view="contacts"]').waitFor();
  stage('adding, opening and removing accounts directly in Overview');
  await testPortfolio();
  stage('desktop theme, account shortcuts and scrollbars');
  await checkText('#wallet-balance','10 IPI');
  await page.mouse.move(0,0);
  const thumb=()=>$('.content').evaluate(el=>getComputedStyle(el,'::-webkit-scrollbar-thumb').backgroundColor);
  const initialThumb=await thumb();
  assert.notEqual(initialThumb,'rgba(0, 0, 0, 0)');
  assert.equal(await page.getByRole('heading',{level:1,name:'Your wallet'}).count(),1);
  const checkEmblem=async asset=>{
    const emblem=$('.personal .card-emblem');
    assert.ok(await emblem.isVisible());
    assert.equal(await emblem.innerHTML(),await $('.asset-row[data-asset="'+asset+'"] .asset-icon').innerHTML());
  };
  await checkEmblem('ipi');
  await take('overview');
  assert.equal(await $('.topbar img').count(),1);
  assert.equal(await $('.brand img').getAttribute('src'),'./ipi-wallet.png');
  assert.equal(await $('.brand button, .top-actions img').count(),0);
  await $('#theme-toggle').click();
  assert.notEqual(await $('html').getAttribute('data-theme'),theme);
  assert.notEqual(await thumb(),initialThumb);
  await $('#theme-toggle').click();
  assert.equal(await page.evaluate(()=>localStorage.getItem('ipi-wallet-theme')),theme);
  await $('#copy-wallet').click();
  await checkText('#copy-wallet','Copied');
  assert.equal(await page.evaluate(()=>window.copiedAccount),sender);
  await page.setViewportSize({width:1040,height:700});
  await $('[data-asset="bitcoin"]').press('Enter');
  await checkText('#wallet-address',btc(3));
  assert.equal(await choiceText('#asset-select'),'BTC · Mainnet');
  await checkEmblem('bitcoin');
  await choose('#asset-select','ETH · Mainnet');
  await checkEmblem('ethereum');
  await nav('hardware');
  assert.ok(await $('.physical-card .ipi-mark').isVisible());
  await nav('overview');
  await checkEmblem('ethereum');
  await choose('#asset-select','IPI R1 Finance');
  await checkEmblem('ipi');
  assert.equal(await $('[data-asset="ipi"]').getAttribute('aria-pressed'),'true');
  await $('#open-assets').click();
  await checkText('.network-heading','MAINNET');
  await page.mouse.move(0,0);
  assert.equal(await $('.network-list').evaluate(el=>el.scrollHeight>el.clientHeight &&
    getComputedStyle(el,'::-webkit-scrollbar-thumb').backgroundColor),initialThumb);
  const picker=$('#asset-currency');
  assert.equal(await picker.getAttribute('role'),'combobox');
  const nativeLabel=await choiceText('#asset-currency');
  await picker.press('Enter');
  await page.getByRole('listbox').waitFor();
  assert.equal(await picker.getAttribute('aria-expanded'),'true');
  await take('asset-picker');
  await page.keyboard.press('Escape');
  await page.getByRole('listbox').waitFor({state:'hidden'});
  assert.equal(await choiceText('#asset-currency'),nativeLabel);
  await picker.press('Enter');
  const second=await page.getByRole('option').nth(1).innerText();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('listbox').waitFor({state:'hidden'});
  assert.equal(await choiceText('#asset-currency'),second.trim());
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'asset-currency');
  await nav('hardware');
  await take('hardware');
  await nav('overview');
  assert.equal(await $('[aria-current=page]').getAttribute('data-view'),'overview');
  assert.ok(await $('.content').evaluate(el=>el.scrollTop===0 && el.scrollWidth===el.clientWidth));
  await page.setViewportSize({width:1440,height:920});
  stage('R1 Finance network identity and personal account actions');
  await checkText('#network-label','Network operational');
  await checkText('.network-summary','IPI R1 Finance');
  await checkText('.network-summary',chainId);
  assert.equal(await $('[data-view=vault], [data-view=cards], [data-view=send-vault], [data-view=receive-vault], [data-external]').count(),0);
  assert.doesNotMatch(await page.innerText('body'),/testnet|42424|checkout|\$2\.00|EVM head/i);
  await nav('settings');
  await checkText('.settings',chainId);
  assert.doesNotMatch(await page.innerText('body'),/testnet|42424/i);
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
  const request='ipi:'+sender+'?chain='+chainId;
  await assertQr('#receive-qr',request);
  await $('#request-amount input').fill(one);
  await click('#request-amount','Update QR');
  await checkText('#qr-caption',one);
  await assertQr('#receive-qr',request+'&amount='+one);
  await take('qr-request','#receive-qr');
  await $('#request-amount input').fill('2e-6');
  await click('#request-amount','Update QR');
  await checkText('#request-amount [role=alert]',/positive amount/);
  await assertQr('#receive-qr',request);
  await nav('checkout');
  for(const raw of [ipiUri.replace(chainId,'ipi-testnet-1'),recipient]){
    await $('#qr-text').fill(raw);
    await click('#read-qr','Read request');
    await checkText('#read-qr [role=alert]',/IPI R1 Finance/);
    await click('#read-qr','Clear');
  }
  const paymentImage=await png(ipiUri,0);
  await $('#qr-files').setInputFiles(paymentImage);
  await $('#qr-text').fill(ipiUri);
  await click('#read-qr','Read request');
  await checkText('#read-qr [role=alert]','Choose one QR image');
  await click('#read-qr','Clear');
  assert.equal(await $('#qr-files').evaluate(input=>input.files.length),0);
  assert.equal(await $('#qr-text').inputValue(),'');
  await $('#qr-files').setInputFiles(paymentImage);
  await click('#read-qr','Read request');
  await $('#send-amount').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),recipient);
  assert.equal(await $('#send-amount').inputValue(),one);
  assert.equal((await stats()).reviews,0);
  await checkText('#send-review',chainId);
  await take('qr-prefill','#send-form');
  await page.evaluate(()=>{window.allowIpiReview=true;window.reviewChain='ipi-testnet-1';});
  await $('#send-submit').click();
  await checkText('#send-error','IPI R1 Finance');
  await page.evaluate(()=>{window.reviewChain=null;});
  await $('#send-submit').click();
  await checkText('#send-review','Total debit');
  await checkText('#send-review',chainId);
  assert.equal((await stats()).ipiSends,0);
  await page.evaluate(()=>{window.allowIpiReview=false;});
  stage('card contacts availability, setup and password isolation');
  const storage=tab=>$('#book-'+tab).click();
  const configureBook=async(state,contactless=false)=>{
    await page.evaluate(({state,contactless})=>{Object.assign(window.bookMock,{state,contactless});},{state,contactless});
    await nav('contacts');
  };
  const localStart=await page.evaluate(()=>window.bookMock.localReads);
  for(const [state,contactless,label] of [
    ['missing',false,'Contacts applet unavailable'],['error',false,'Card contacts unavailable'],
    ['active',true,'Insert your card'],['blocked',false,'Contacts blocked'],
  ]){
    await configureBook(state,contactless);
    await checkText('#contacts-panel',label);
    assert.equal(await $('#book-card').getAttribute('aria-selected'),'true');
    assert.equal(await $('#book-list,#card-contact-auth,#edit-contact').count(),0);
  }
  await configureBook('factory');
  await checkText('#contacts-panel','No password recovery');
  await checkText('#contacts-panel','trusted contact reader');
  await take('card-contacts-setup','#card-contact-auth');
  const contactPassword='Offline demo address book';
  const setupBook=async(verify,repeat=contactPassword)=>{
    await $('#book-verify').fill(verify);
    await $('#book-password').fill(contactPassword);
    await $('#book-repeat').fill(repeat);
    await click('#card-contact-auth','Set up contacts');
  };
  await setupBook('Dummy offline demo','Different offline demo');
  await checkText('#card-contact-auth [role=alert]','do not match');
  await setupBook(contactPassword);
  await checkText('#card-contact-auth [role=alert]','different');
  assert.equal(await page.evaluate(()=>window.bookMock.initializations),0);
  assert.deepEqual(await $('#card-contact-auth input').evaluateAll(nodes=>nodes.map(el=>el.value)),['','','']);
  await setupBook('Dummy offline demo');
  await checkText('#book-count','0 / 200');
  assert.equal(await page.evaluate(()=>window.bookMock.initializations),1);
  assert.equal(await $('#contacts-panel input[type=password]').count(),0);
  stage('encrypted recipients, search, editing and removal');
  const saveCardRecipient=async(name,address)=>{
    await $('#edit-contact [name=name]').fill(name);
    await $('#edit-contact [name=address]').fill(address);
    await click('#edit-contact','Save recipient');
    await checkText('#book-list',name);
  };
  await saveCardRecipient('On-card <shop>',recipient);
  await checkText('#book-count','1 / 200');
  assert.equal(await $('#book-list shop').count(),0);
  await $('[data-id="card-1"] [data-action=edit]').click();
  await saveCardRecipient('Hardware shop',recipient);
  await saveCardRecipient('Demo colleague',sender);
  await $('#find-contact').fill('Hardware');
  assert.equal(await $('#book-list article').count(),1);
  await $('#find-contact').clear();
  await $('[data-id="card-3"] [data-action=ask]').click();
  await $('[data-id="card-3"] [data-action=keep]').click();
  assert.equal(await page.evaluate(()=>window.bookMock.removals),0);
  await $('[data-id="card-3"] [data-action=ask]').click();
  await $('[data-id="card-3"] [data-action=remove]').click();
  await checkText('#book-count','1 / 200');
  await take('card-contacts','#book-list');
  assert.equal(await page.evaluate(()=>window.bookMock.localReads),localStart);
  assert.equal((await stats()).saves,0);
  assert.equal((await stats()).removes,0);
  await $('#book-lock').click();
  const unlockBook=async(value=contactPassword)=>{
    await $('#book-password').fill(value);
    await click('#card-contact-auth','Unlock contacts');
  };
  await $('#card-contact-auth').waitFor();
  assert.equal(await $('#card-contact-auth input[type=password]').count(),1);
  assert.equal(await $('#book-list').count(),0);
  assert.equal(await page.evaluate(()=>window.bookMock.session),null);
  await unlockBook('Wrong dummy password');
  await checkText('#card-contact-auth [role=alert]','Incorrect Contacts Password');
  await checkText('#card-contact-auth','9 attempts remaining');
  await unlockBook();
  await checkText('#book-list','Hardware shop');
  await $('[data-id="card-1"] [data-action=send]').click();
  await $('#send-recipient').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),recipient);
  assert.equal(await page.evaluate(()=>window.bookMock.session),null);
  await $('#saved-recipient').click();
  await page.getByRole('option',{name:'Demo shop · '+recipient.slice(-8),exact:true}).waitFor();
  assert.equal(await page.getByRole('option',{name:/Hardware shop/}).count(),0);
  await page.keyboard.press('Escape');
  stage('card contact capacity, auto-lock and stale replies');
  await page.evaluate(()=>{
    const mock=window.bookMock;
    for(let i=1;i<200;i++) mock.rows.push({name:'Other '+i,id:'filler-'+i,address:'0x'+String(i).padStart(40,'a'),asset:'ethereum'});
  });
  await nav('contacts');
  await unlockBook();
  await checkText('#book-count','200 / 200');
  assert.equal(await $('#edit-contact button.primary').isDisabled(),true);
  await $('[data-id="card-1"] [data-action=edit]').click();
  assert.equal(await $('#edit-contact button.primary').isEnabled(),true);
  await page.evaluate(()=>{window.bookMock.interruptWrite=true;});
  await $('#edit-contact button.primary').click();
  await $('#book-password').waitFor();
  await checkText('#contacts-view > [role=alert]','check the card before trying again');
  assert.equal(await $('#book-list,#edit-contact').count(),0);
  const previousUnlocks=await page.evaluate(()=>{
    const form=document.querySelector('#card-contact-auth');
    form.querySelector('#book-password').value='Offline demo address book';
    form.requestSubmit();
    window.expireBook();
    return window.bookMock.unlocks;
  });
  await $('#book-password').waitFor();
  assert.equal(await $('#book-password').inputValue(),'');
  await page.evaluate(()=>{window.bookMock.delay=true;});
  await unlockBook();
  await page.waitForFunction(()=>window.finishBookUnlock);
  assert.equal(await page.evaluate(()=>window.bookMock.unlocks),previousUnlocks+1);
  await storage('local');
  await checkText('#book-list','Demo shop');
  await page.evaluate(()=>window.finishBookUnlock());
  assert.equal(await page.evaluate(()=>window.bookMock.session),null);
  assert.equal(await $('#book-list').filter({hasText:'Hardware shop'}).count(),0);
  assert.equal(await $('#book-local').getAttribute('aria-selected'),'true');
  await checkText('#contacts-panel','saved unencrypted');
  assert.equal(await page.evaluate(()=>Object.values(localStorage).some(text=>text.includes('Hardware shop'))),false);
  stage('legacy desktop bridge with local contacts only');
  await page.evaluate(()=>{
    window.savedBookBridge=window.ipiDesktop.cardContacts;
    delete window.ipiDesktop.cardContacts;
  });
  await nav('contacts');
  await checkText('#book-list','Demo shop');
  assert.equal(await $('#book-card').isVisible(),false);
  assert.equal(await $('#book-local').getAttribute('aria-selected'),'true');
  await page.evaluate(()=>{window.ipiDesktop.cardContacts=window.savedBookBridge;});
  stage('local contacts, editing, search, send prefill');
  await checkText('#book-list','Demo shop');
  await $('#edit-contact [name=name]').fill('Demo ETH');
  await choose('#contact-asset','Ethereum Mainnet');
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
  await $('#send-recipient').evaluate(input=>{input.readOnly=true;});
  await choose('#mainnet-form #saved-recipient','BTC example · '+btc(4).slice(-8));
  assert.equal(await $('#send-recipient').inputValue(),'');
  await $('#send-recipient').evaluate(input=>{input.readOnly=false;});
  await choose('#mainnet-form #saved-recipient','BTC example · '+btc(4).slice(-8));
  assert.equal(await choiceText('#mainnet-form #saved-recipient'),'Choose a saved recipient');
  assert.equal(await $('#send-recipient').inputValue(),btc(4));
  await review('bitcoin','BTC','0.0000021 BTC','0.0100021 BTC');
  await $('[data-asset-switch="ethereum"]').click();
  await checkText('#mainnet','Ethereum Mainnet');
  await nav('contacts');
  await storage('local');
  await $('[data-id="three"] [data-action=ask]').click();
  await $('[data-id="three"] [data-action=remove]').click();
  await checkText('#edit-contact [role=status]','Recipient removed.');
  assert.equal(await $('[data-id="three"]').count(),0);
  await $('[data-id="one"] [data-action=send]').click();
  await $('#send-amount').waitFor();
  assert.equal(await $('#send-recipient').inputValue(),recipient);
  stage('keyboard navigation, cancellation, blur and card reader failures');
  await nav('contacts');
  await $('#book-card').press('ArrowRight');
  await checkText('#contacts-panel','saved unencrypted');
  await $('[data-id="two"] [data-action=edit]').click();
  await $('#edit-contact [type=reset]').click();
  assert.equal(await $('#edit-contact [name=name]').inputValue(),'');
  assert.equal(await choiceText('#contact-asset'),'IPI R1 Finance');
  assert.equal(await $('#edit-contact [name=address]').inputValue(),'');
  await $('#book-local').press('Home');
  await $('#book-password').fill(contactPassword);
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  assert.equal(await $('#book-password').inputValue(),'');
  await page.evaluate(()=>{window.bookMock.failLock=true;});
  await storage('local');
  await checkText('#contacts-panel','Lock could not be confirmed');
  assert.equal(await $('#book-list,#edit-contact').count(),0);
  await page.evaluate(()=>{Object.assign(window.bookMock,{failLock:false,waitForInfo:true});});
  await storage('card');
  await page.waitForFunction(()=>window.finishBookInfo);
  await storage('local');
  await checkText('#contacts-panel','saved unencrypted');
  await page.evaluate(()=>{window.bookMock.waitForInfo=false;window.finishBookInfo();});
  await checkText('#book-list','Demo shop');
  assert.equal(await $('#card-contact-auth').count(),0);
  stage('asset catalogue, custom token and delayed Polygon balance');
  await openAssetPicker();
  assert.equal(await $('#assets [data-network]').count(),catalog.evm.length+catalog.watch.length+1);
  const cards=catalog.evm.filter(n=>n.transfers).length+NATIVE_COINS.length+1;
  const modes=await $('#assets [data-network]').evaluateAll(buttons=>buttons.map(b=>b.dataset.mode));
  assert.deepEqual(modes.slice(0,cards),Array(cards).fill('card'));
  assert.ok(modes.includes('balance') && modes.includes('watch'));
  await take('assets','#network-search');
  stage('dedicated card addresses, local QR and Bitcoin balance');
  for(const [key,address] of [['evm-1','0x'+'23'.repeat(20)],['bitcoin',btc(3)]]) {
    await $('[data-network="'+key+'"]').click();
    assert.equal(await $('.native-qr').isVisible(),false);
    await checkText('#native-address',address);
    await $('#native-copy').click();
    await checkText('#native-copy','Address copied');
    assert.equal(await page.evaluate(()=>window.copiedAccount),address);
    await assertAddressQr(address);
  }
  await $('#native-show').click();
  await $('#asset-check').click();
  await checkText('#asset-balance','0.08123436 BTC');
  await $('#asset-transfer').click();
  await checkText('#mainnet','Bitcoin Mainnet');
  await checkText('#mainnet [data-mode]','Preview only');
  assert.equal(await page.evaluate(()=>window.previewTarget),undefined);
  assert.equal(await page.evaluate(()=>window.historyTarget.chain),'bitcoin');
  await $('#send-recipient').fill(btc(4));
  await review('assets-bitcoin','BTC','0.0000021 BTC','0.0100021 BTC');
  await checkText('#native-address',btc(3));
  await click('[data-snapshots]','Clear all');
  stage('asset filters and delayed Polygon balance');
  await $('#assets [data-filter=watch]').click();
  assert.equal(await $('#assets [data-network]').count(),catalog.watch.length);
  await $('[data-network=xrp]').click();
  assert.equal(await choiceText('#native-mode'),'Watch an external address');
  assert.equal(await $('#portfolio-add:enabled').count(),0);
  await $('#assets [data-filter=preview]').click();
  assert.equal(await $('#assets [data-network]').count(),cards);
  assert.equal(await $('[data-network=solana]').count(),0);
  const derived={};
  for(const id of Object.keys(addresses)){
    await $('[data-network="'+id+'"]').evaluate(button=>button.click());
    derived[id]=await $('#native-address').textContent();
  }
  assert.deepEqual(derived,addresses);
  await $('#network-search').fill('cosmoshub-4');
  await checkText('#native-address',native.cosmos.address);
  await $('#network-search').fill('');
  await page.evaluate(()=>{window.delayAccess=true;});
  await $('[data-network=xrp]').click();
  assert.equal(await $('#asset-transfer').isDisabled(),true);
  assert.equal(await choiceText('#native-mode'),'My card · XRP');
  await $('[data-network=bitcoin]').click();
  await page.evaluate(()=>window.finishAccess());
  await checkText('#native-address',btc(3));
  await checkText('#asset-transfer','Preview transfer');
  await $('#assets [data-filter=evm]').click();
  assert.equal(await $('#assets [data-network]').count(),catalog.evm.length);
  const permissions=await page.evaluate(()=>[...document.querySelectorAll('[data-network]')].map(button=>{
    button.click();
    return [button.dataset.network,button.dataset.mode,!!document.querySelector('#asset-transfer')];
  }));
  assert.deepEqual(permissions.sort(),catalog.evm.map(n=>['evm-'+n.chainId,n.transfers?'card':'balance',n.transfers]).sort());
  await $('#assets [data-filter=all]').click();
  await $('#network-search').fill('MissingCoin');
  assert.equal(await $('#asset-transfer, #native-copy, #native-address, .native-qr').count(),0);
  for (const [chainId,symbol] of [[1,'USDT'],[8453,'USDC'],[43114,'USDe']]) {
    const token = catalog.tokens.find(t => t.chainId === chainId && t.symbol === symbol);
    await $('#network-search').fill(symbol);
    await $('[data-network="evm-'+chainId+'"]').click();
    assert.equal(await choiceText('#asset-currency'),tokenLabel(token));
    await checkText('[data-network-details]',token.contract);
  }
  await $('#network-search').fill(usdc.contract);
  await $('[data-network="evm-137"]').click();
  assert.equal(await choiceText('#asset-currency'),tokenLabel(usdc));
  await $('#network-search').fill('polygon');
  await $('[data-network="evm-137"]').click();
  assert.equal(await choiceText('#asset-currency'),'POL · Native coin');
  assert.equal(await $('[data-network="solana"]').isVisible(),false);
  await choose('#asset-currency','Other ERC-20 contract…');
  await $('#asset-contract').fill(customContract);
  assert.equal(await $('#asset-transfer').count(),0);
  assert.deepEqual((await stats()).assetReads,[]);
  await $('#asset-check').click();
  await checkText('#asset-balance','3.00000001 DEMO · Unverified token');
  assert.equal(await $('#asset-transfer').count(),0);
  await take('assets-custom','#asset-balance');
  await choose('#asset-currency','POL · Native coin');
  assert.deepEqual((await stats()).assetReads,['custom']);
  await $('#asset-check').click();
  await page.waitForFunction(()=>typeof window.finishAsset==='function');
  await choose('#asset-currency',tokenLabel(usdc));
  assert.deepEqual((await stats()).assetReads,['custom','POL']);
  await $('#asset-check').click();
  await checkText('#asset-balance','12.500001 USDC');
  await page.evaluate(()=>window.finishAsset());
  await checkText('#asset-balance','12.500001 USDC');
  assert.equal(await $('#assets [data-check]').count(),2);
  await take('assets-polygon','#asset-balance');
  stage('Polygon USDC fee preview without signing');
  await $('#asset-transfer').click();
  await checkText('#mainnet [data-mode]','Preview only');
  const target={chainId:137,contract:usdc.contract};
  assert.deepEqual(await page.evaluate(()=>window.previewTarget),target);
  assert.deepEqual(await page.evaluate(()=>window.historyTarget),{chain:'ethereum',target});
  await checkText('#mainnet',usdc.contract);
  await $('#send-recipient').fill(eth);
  await $('#mainnet-form [name=amount]').fill('1.000001');
  await click('#mainnet-form','Review USDC transfer');
  for(const detail of [usdc.contract,'Chain ID 137','1.000001 USDC','0.001875 POL','Native debit up to']){
    await checkText('#mainnet .review',detail);
  }
  assert.equal(await $('#mainnet input[type=password], #mainnet .authorize-payment').count(),0);
  assert.equal((await stats()).mainnetSends,0);
  await take('assets-usdc-preview','#mainnet .review');
  await $('#assets-back').click();
  stage('balance-only EVM network and Solana public address');
  await page.setViewportSize({width:1040,height:840});
  await $('#network-search').fill('base');
  await $('[data-network="evm-8453"]').click();
  assert.equal(await $('#asset-transfer').count(),0);
  await $('#network-search').fill('SOL');
  await $('[data-network="solana"]').click();
  assert.equal(await $('[data-network="evm-137"]').isVisible(),false);
  await checkText('[data-network-details]','WATCH ONLY');
  assert.equal(await $('#portfolio-add:enabled').count(),0);
  await $('#watch-address').fill(solanaAddress);
  assert.equal(await $('#asset-transfer').count(),0);
  assert.deepEqual((await stats()).assetReads,['custom','POL','USDC']);
  await $('#asset-check').click();
  await checkText('#asset-balance','2.000000001 SOL');
  assert.equal(await $('#asset-transfer').count(),0);
  await take('assets-solana','[data-network-details]');
  stage('asset snapshots only refill inputs and stay local to the view');
  assert.equal(await $('#assets [data-check]').count(),3);
  await $('#assets [data-check]').filter({hasText:'DEMO'}).click();
  assert.equal(await $('#asset-contract').inputValue(),customContract);
  assert.equal(await $('#asset-balance').textContent(),'');
  await nav('contacts');
  await openAssetPicker();
  assert.equal(await $('#assets [data-check]').count(),0);
  assert.deepEqual((await stats()).assetReads,['custom','POL','USDC','solana']);
  stage('SPL and Token-2022 checks by mint, changing address while waiting');
  await page.setViewportSize({width:1440,height:960});
  await $('#network-search').fill('SOL');
  await $('[data-network=solana]').click();
  await $('#watch-address').fill(solanaAddress);
  assert.deepEqual((await stats()).assetReads,['custom','POL','USDC','solana']);
  await $('#solana-tokens').click();
  await page.waitForFunction(()=>typeof window.finishTokens==='function');
  await $('#watch-address').fill(splTokens[0].mint);
  await page.evaluate(()=>window.finishTokens());
  assert.equal(await $('#asset-balance').textContent(),'');
  await $('#watch-address').fill(solanaAddress);
  await $('#solana-tokens').click();
  for(const detail of ['SPL','Token-2022',splTokens[0].mint,splTokens[1].mint,'1.000001','9007199.254740993']){
    await checkText('#asset-balance',detail);
  }
  assert.equal(await $('#asset-transfer').count(),0);
  await take('assets-solana-tokens','[data-network-details]');
  await $('#watch-address').fill('');
  assert.equal(await $('#asset-balance').textContent(),'');
  stage('native card addresses, external watch mode and transfer previews');
  const nativeReads=[];
  for(const [id,coin] of Object.entries(native)){
    await $('#network-search').fill(coin.symbol);
    await $('[data-network="'+id+'"]').click();
    await checkText('#native-address',coin.address);
    await $('#native-copy').click();
    await checkText('#native-copy','Address copied');
    await assertAddressQr(coin.address);
    await $('#native-show').click();
    const cardMode='My card · '+coin.symbol;
    assert.equal(await choiceText('#native-mode'),cardMode);
    await choose('#native-mode','Watch an external address');
    await $('#watch-address').fill(coin.recipient);
    assert.equal(await $('#asset-transfer, #native-address, #solana-tokens, #native-show, #native-copy').count(),0);
    await choose('#native-mode',cardMode);
    await checkText('#native-address',coin.address);
    assert.equal(await $('#watch-address').count(),0);
    assert.deepEqual((await stats()).nativeReads,nativeReads);
    await $('#asset-check').click();
    const precise=coin.unit==='1000000'?'3.000001':'3.00000001';
    await checkText('#asset-balance',precise+' '+coin.symbol);
    nativeReads.push(id);
    assert.deepEqual((await stats()).nativeReads,nativeReads);
    if(id==='xrp' || id==='cosmos') await take('assets-'+id,'[data-network-details]');
    await $('#asset-transfer').click();
    await checkText('#mainnet [data-mode]','Preview only');
    assert.deepEqual(await page.evaluate(()=>window.previewTarget),{native:id});
    assert.deepEqual(await page.evaluate(()=>window.historyTarget),{chain:coin.profile,target:{native:id}});
    await $('#send-recipient').fill(coin.recipient);
    await $('#mainnet-form [name=amount]').fill('1');
    const review=()=>click('#mainnet-form','Review '+coin.symbol+' transfer');
    if(id==='xrp'){
      const before=(await stats()).previews;
      for(const value of ['4294967296','10000000000']){
        await $('#send-tag').fill(value);
        await review();
        await checkText('#mainnet-form [role=alert]','4294967295');
        assert.deepEqual((await stats()).previews,before);
      }
      await $('#send-tag').fill('0');
    }else{
      assert.equal(await $('#send-tag').count(),0);
    }
    if(coin.cosmosChain){
      await checkText('#mainnet',coin.cosmosChain);
      if(coin.memo){
        const before=(await stats()).previews;
        await $('#send-memo').fill(' leading space');
        await review();
        await checkText('#mainnet-form [role=alert]','ASCII');
        assert.deepEqual((await stats()).previews,before);
        await $('#send-memo').fill('x'.repeat(129));
        await review();
        await checkText('#mainnet-form [role=alert]','ASCII');
        assert.deepEqual((await stats()).previews,before);
        await $('#send-memo').fill(coin.memo);
      }else assert.equal(await $('#send-memo').inputValue(),'');
    }else assert.equal(await $('#send-memo').count(),0);
    await review();
    if(coin.cosmosChain){
      assert.equal(await $('#mainnet .review .public-memo').innerText(),coin.memo ? JSON.stringify(coin.memo) : 'No memo');
    }
    for(const detail of [coin.address,coin.recipient,coin.profile==='ethereum'?'Ethereum':'Bitcoin',
      '1 '+coin.symbol,coin.cost+' '+coin.symbol,coin.total+' '+coin.symbol,
      id==='tron'?'Estimated fee':'Maximum fee',id==='tron'?'Estimated total':'Total up to']){
      await checkText('#mainnet .review',detail);
    }
    if(id==='xrp'){
      const tag=$('#mainnet .review span').filter({hasText:'Destination tag'});
      assert.equal(await tag.evaluate(node=>node.nextElementSibling.textContent),'0');
    }
    assert.equal(await $('#mainnet input[type=password], #mainnet .authorize-payment').count(),0);
    assert.equal((await stats()).mainnetSends,0);
    await take('assets-'+id+'-preview','#mainnet .review');
    await $('#assets-back').click();
  }
  stage('address failure clears old account data and leaves dedicated profiles usable');
  await nav('overview');
  await page.evaluate(()=>{window.addressFailure=true;});
  await openAssetPicker();
  await $('[data-network=cosmos]').click();
  await checkText('#native-address','Card address unavailable');
  assert.equal(await $('#asset-check').isDisabled(),true);
  assert.equal(await $('#asset-transfer, #native-copy, #native-show').count(),0);
  await $('[data-network=bitcoin]').click();
  await checkText('#native-address',btc(3));
  await checkText('#asset-transfer','Preview transfer');
  await page.evaluate(()=>{window.addressFailure=false;});
  stage('unsupported terminal requests never reach review or signature');
  await page.setViewportSize({width:1040,height:700});
  await nav('checkout');
  await take('qr-input','#read-qr');
  for(const raw of [parts[0],'IPIQR3:'+encoded,JSON.stringify(checkout)]){
    await $('#qr-text').fill(raw);
    await click('#read-qr','Read request');
    await checkText('#read-qr [role=alert]','IPI R1 Finance');
    await click('#read-qr','Clear');
  }
  assert.equal((await stats()).reviews,0);
  assert.equal((await stats()).signs,0);
  await nav('overview');
  await choose('#asset-select','IPI R1 Finance');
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
  stage('read-only digital NFTs, pagination, refresh and card swap');
  await page.evaluate(({sender,recipient,collection})=>{
    const api=window.ipiDesktop;
    const read=api.getWalletStatus;
    const base={chainId:'ipi-r1-finance-37905100-1',collection,next:null};
    window.nftState='disabled';
    api.assets.nfts=async(owner,after)=>{
      if(owner===recipient) return {...base,owner,tokens:['second-card']};
      if(owner!==sender) throw new Error('Unrecognized card');
      if(window.nftState==='disabled') return null;
      if(window.nftState==='empty') return {...base,owner,tokens:[]};
      if(window.nftState==='mismatch') return {...base,owner:recipient,tokens:['old-card']};
      if(window.nftState==='delayed') return new Promise(resolve=>{
        window.finishNfts=()=>resolve({...base,owner,tokens:['old-card']});
      });
      if(after==='ticket:08') return {...base,owner,tokens:['ticket:09']};
      return {...base,owner,tokens:Array.from({length:8},(_,i)=>'ticket:0'+(i+1)),next:'ticket:08'};
    };
    window.swapNftCard=second=>{
      api.getWalletStatus=second?async()=>{
        const wallet=await read();
        wallet.account.address=recipient;
        return wallet;
      }:read;
      window.changeCard();
    };
  },{sender,recipient,collection:bech32.encode('ipi',bech32.toWords(Buffer.alloc(32,12)))});
  await nav('nfts');
  await checkText('.nfts','NFT viewing is off');
  const refreshNfts=async state=>{
    await page.evaluate(s=>{window.nftState=s;},state);
    await click('.nfts','Refresh');
  };
  await refreshNfts('empty');
  await checkText('.nfts','no NFTs');
  await refreshNfts('owned');
  await checkText('.nft-list','ticket:08');
  assert.equal(await $('.nft-list li').count(),8);
  await take('nfts');
  await click('.nfts','Next');
  await checkText('.nft-list','ticket:09');
  await click('.nfts','Previous');
  await checkText('.nft-list','ticket:01');
  await page.evaluate(()=>{window.nftState='mismatch';});
  await $('#refresh').click();
  await checkText('.nfts [role="alert"]','Could not verify');
  assert.equal(await $('.nft-list').count(),0);
  await refreshNfts('delayed');
  await page.waitForFunction(()=>window.finishNfts);
  await page.evaluate(()=>window.swapNftCard(true));
  assert.equal(await $('.nfts').count(),0);
  await checkText('.nft-list','second-card');
  await page.evaluate(()=>window.finishNfts());
  assert.ok(!(await $('.nfts').innerText()).includes('old-card'));
  await page.evaluate(()=>{window.nftState='owned';window.swapNftCard(false);});
  await checkText('.nft-list','ticket:01');
  stage('card swap during an outstanding balance check and session lock');
  await nav('overview');
  await $('[data-asset="ethereum"]').click();
  await checkText('#wallet-balance','3.1 ETH');
  await page.evaluate(()=>{
    const api=window.ipiDesktop;
    const readBalance=api.getChainBalance;
    api.getChainBalance=(chain,address)=>chain==='bitcoin'?readBalance(chain,address)
      :new Promise(resolve=>{window.releaseOldBalance=()=>resolve({chain,address,amount:'987'});});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(()=>window.releaseOldBalance);
  await page.evaluate(async({eth,recipient,btc})=>{
    const api=window.ipiDesktop;
    const wallet=await api.getWalletStatus();
    Object.assign(wallet.account,{address:recipient,unlocked:true});
    wallet.chains.ethereum.address=eth;
    wallet.chains.bitcoin.address=btc;
    api.getWalletStatus=()=>new Promise(resolve=>{window.finishSwap=()=>resolve(wallet);});
    api.getChainBalance=async()=>{throw new Error('Offline');};
    window.changeCard();
  },{eth,recipient,btc:btc(4)});
  assert.equal(await $('#wallet-address, #copy-wallet').count(),0);
  await nav('receive-card');
  assert.equal(await $('#receive-qr, #copy-address').count(),0);
  await nav('overview');
  assert.equal(await $('#wallet-address, #copy-wallet').count(),0);
  await page.waitForFunction(()=>window.finishSwap);
  await page.evaluate(()=>window.finishSwap());
  await checkText('#wallet-address',eth);
  await page.evaluate(()=>window.releaseOldBalance());
  assert.equal(await $('#wallet-balance').innerText(),'— ETH');
  assert.equal(await $('#asset-balance-bitcoin').innerText(),'— BTC');
  await nav('security');
  await $('#security-lock').waitFor();
  await page.evaluate(()=>window.lockSession());
  await $('#unlock-form').waitFor();
  assert.equal(await $('#security-lock').count(),0);
  const final=await stats();
  assert.deepEqual(final,{pages:[1,2,1],saves:2,removes:1,previews:['ethereum','bitcoin','bitcoin','polygon-usdc',...Object.keys(native)],
    assetReads:['custom','POL','USDC','solana','SPL','SPL'],nativeReads:Object.keys(native),mainnetSends:0,ipiSends:0,reviews:0,signs:0,checks:0,errors:[]});
  assert.deepEqual(failures,[]);
  console.log('Offline Chromium payments smoke passed', final);
} catch(error) {
  console.error('Failed at',step,'browser errors',failures,'calls',await stats(),(await $('body').innerText()).slice(-1800));
  await take('failure');
  throw error;
} finally { await browser.close(); }
