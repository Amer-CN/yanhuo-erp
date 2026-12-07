(() => {
  window.probeEvents = [];
  const emit = (type, data = {}) => {
    if (window.probeEvents.length < 300) window.probeEvents.push({seq: window.probeEvents.length, ms: performance.now(), type, ...data});
  };
  window.probeEmit = emit;
  localStorage.setItem('yh-sync-disabled', '1');
  const open = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function(name, version) {
    emit('open-request', {name, version: version ?? null});
    const r = version === undefined ? open.call(this, name) : open.call(this, name, version);
    r.addEventListener('upgradeneeded', e => emit('upgrade', {name, oldVersion:e.oldVersion, newVersion:e.newVersion}));
    r.addEventListener('success', () => emit('open-success', {name, version:r.result.version}));
    r.addEventListener('blocked', () => emit('open-blocked', {name}));
    r.addEventListener('error', () => emit('open-error', {name, error:String(r.error)}));
    return r;
  };
  for (const method of ['add','put']) {
    const original = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function(...args) {
      const dbName = this.transaction.db.name, store = this.name;
      if (dbName === 'yanhuo-erp-backup' && store === 'snapshots') {
        const row = structuredClone(args[0]);
        emit('backup-write-request', {method,row});
        this.transaction.addEventListener('complete', () => emit('backup-write-committed', {row}));
      }
      if (dbName === 'yanhuo-erp' && ['orders','sessions'].includes(store)) emit('business-write-request', {method, store, row:structuredClone(args[0])});
      return original.apply(this,args);
    };
  }
  const req = r => new Promise((resolve,reject) => {
    r.addEventListener('success',()=>resolve(r.result),{once:true});
    r.addEventListener('error',()=>reject(r.error),{once:true});
  });
  window.probeRead = async (name='yanhuo-erp') => {
    if (!(await indexedDB.databases()).some(d=>d.name===name)) return {exists:false, rows:{}};
    const d = await req(indexedDB.open(name));
    try {
      const stores = Array.from(d.objectStoreNames);
      const tx = d.transaction(stores,'readonly');
      const entries = await Promise.all(stores.map(async s => [s,await req(tx.objectStore(s).getAll())]));
      return {exists:true,version:d.version,stores,rows:Object.fromEntries(entries)};
    } finally { d.close(); }
  };
  window.probeFixture = async (migration=false) => {
    if ((await indexedDB.databases()).length) throw new Error('Fresh-context precondition failed: databases already exist');
    const specs = {
      products:['id',['category','name','archived','sortOrder']],
      batches:['id',['productId','receivedAt','expiryDate']],
      orders:['id',['createdAt','deviceId','payMethod','voided','sessionId']],
      lines:['id',['orderId','productId']],adjustments:['id',['productId','createdAt']],
      settings:['key',[]],outbox:['id',['queuedAt']],
      sessions:['id',['status','startedAt','closedAt','deviceId']],
      conflicts:['id',['at','kind','recordId',['kind','recordId']]],
      remotePendingLines:['id',['orderId','receivedAt']],remoteOrderUndo:['orderId',['capturedAt']]
    };
    const r = indexedDB.open('yanhuo-erp',70);
    r.addEventListener('upgradeneeded',()=>{
      for (const [name,[keyPath,indexes]] of Object.entries(specs)) {
        const s = r.result.createObjectStore(name,{keyPath,autoIncrement:name==='conflicts'});
        for (const index of indexes) s.createIndex(Array.isArray(index)?'[kind+recordId]':index,index,{unique:false});
      }
    });
    const d = await req(r), t='2026-01-09T10:11:12.000Z';
    const rows = {
      products:[{id:'probe-product-v7',name:'BOOT-PROBE-NATIVE70-7319',category:'炮',unitBase:'挂',boxQty:19,priceList:7319,negotiable:true,archived:false,sortOrder:7319,createdAt:t,updatedAt:t}],
      orders:[{id:'probe-order-v7',deviceId:'probe-device-v7',operator:'probe-operator-73',createdAt:t,updatedAt:t,payMethod:'cash',totalFen:14638,note:'ORIGINAL-ORDER-7319',...(migration?{}:{sessionId:'probe-session-v7'})}],
      lines:[{id:'probe-line-v7',orderId:'probe-order-v7',productId:'probe-product-v7',qtyBase:2,unit:'base',qty:2,listUnitPriceFen:7319,unitPriceFen:7319,amountFen:14638,discountFen:0}],
      sessions:migration?[]:[{id:'probe-session-v7',deviceId:'probe-device-v7',startedAt:t,status:'open',openedBy:'probe-operator-73',patchedCount:0,note:'ORIGINAL-SESSION-7319',updatedAt:t}],
      settings:[{key:'deviceId',value:'probe-device-v7'},{key:'seeded',value:'yes'},{key:'sampleNoticeDismissed',value:'1'},...(migration?[]:[{key:'sessionsMigrated',value:'1'}])]
    };
    const tx=d.transaction(Object.keys(rows),'readwrite');
    const done = new Promise((res,rej)=>{tx.oncomplete=res;tx.onabort=()=>rej(tx.error);});
    for (const [name,items] of Object.entries(rows)) for (const row of items) tx.objectStore(name).put(row);
    await done;
    const schema = Array.from(d.objectStoreNames).map(name => {
      const s=d.transaction(name).objectStore(name);
      return {name,keyPath:s.keyPath,autoIncrement:s.autoIncrement,indexes:Array.from(s.indexNames).map(i=>({name:i,keyPath:s.index(i).keyPath}))};
    });
    d.close();
    return {migration, nativeVersion:70, dexieVersion:7,schema,source:await window.probeRead(),backup:await window.probeRead('yanhuo-erp-backup')};
  };
})();
