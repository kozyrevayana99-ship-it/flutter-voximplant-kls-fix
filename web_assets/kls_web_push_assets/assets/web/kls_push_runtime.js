/* KLS Web Push browser opt-in. No account credentials or secrets. */
(()=>{'use strict';
/* Browser opt-in glue. No location, account profile, cookies, or native push changes. */
const workerDirectory='/assets/packages/kls_web_push_assets/assets/web/';
const workerPath=workerDirectory+'kls_push_worker.js';

// navigator.serviceWorker.ready watches the page's matching registration,
// which could be Flutter's unrelated root worker. Wait for this exact scope.
async function waitForDedicatedActivation(registration, env) {
  const active=()=>registration.active?.state==='activated';
  if(active())return true;
  return new Promise(resolve=>{
    let timer, tracked=new Set(), done=false;
    const finish=(ok)=>{
      if(done)return;
      done=true;
      (env.clearTimeout??clearTimeout)(timer);
      registration.removeEventListener('updatefound',check);
      for(const worker of tracked)worker.removeEventListener('statechange',check);
      tracked.clear();
      resolve(ok);
    };
    function check(){
      if(active()){finish(true);return;}
      for(const worker of [registration.active,registration.installing,registration.waiting]){
        if(worker&&!tracked.has(worker)){tracked.add(worker);worker.addEventListener('statechange',check);}
      }
    }
    registration.addEventListener('updatefound',check);
    timer=(env.setTimeout??setTimeout)(()=>finish(active()),3500);
    check();
  });
}

async function resolvePushManager(env) {
  const iOS=/iPhone|iPad|iPod/.test(env.navigator?.userAgent??'');
  const installed=env.navigator?.standalone===true||env.matchMedia?.('(display-mode: standalone)').matches===true;
  if(!env.isSecureContext)return {error:'https_required'};
  if(iOS&&!installed)return {error:'install_home_screen'};
  if(env.Notification?.permission==='denied')return {error:'permission_denied'};
  if(!env.navigator?.serviceWorker||!env.PushManager)return {error:'push_unsupported'};
  const root=env.location.origin;
  const script=new URL(workerPath,root);const scope=new URL(workerDirectory,root);
  try {
    const status=await env.fetch(script.href,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'error'});
    const type=status.headers.get('Content-Type')??'';
    if(!status.ok||!/(text|application)\/(javascript|ecmascript)\b/i.test(type))return {error:'push_worker_not_deployed'};
    const registration=await env.navigator.serviceWorker.register(script.href,{scope:scope.href,updateViaCache:'none'});
    if(registration.scope!==scope.href||!registration.pushManager)return {error:'push_worker_scope'};
    if(!await waitForDedicatedActivation(registration,env))return {error:'push_worker_not_active'};
    return {manager:registration.pushManager,registration};
  } catch {return {error:'push_worker_unavailable'};}
}


// Prepare off the click path. No permission prompts, opt-in writes or retries on entry.
async function prepareWebOptIn(env, {config, getRegistered, save, disable}) {
  if (!config?.enabled || typeof config.applicationServerKey !== 'string' ||
      !/^[A-Za-z0-9_-]{87}$/.test(config.applicationServerKey)) return {state:'unavailable'};
  const ready = await resolvePushManager(env);
  if (!ready.manager) return {state:ready.error};
  const manager = ready.manager;
  let existing = await manager.getSubscription().catch(() => undefined);
  if (existing === undefined) return {state:'unavailable'};
  const key = Uint8Array.from(env.atob(config.applicationServerKey.replace(/-/g,'+').replace(/_/g,'/')+'='), c=>c.charCodeAt(0));
  const registered = existing && typeof getRegistered === 'function'
    ? await getRegistered(existing.endpoint) : false;
  if (existing && registered !== true && registered !== false) return {state:'unavailable'};
  let pending = false;
  return {
    state: registered === true ? 'enabled' : 'off',
    // Intentionally not async: subscribe runs in the original button gesture.
    enable() {
      if (pending) return Promise.resolve('busy');
      pending = true;
      return start();
      function start() {
        let subscription;
        try { subscription = existing || manager.subscribe({userVisibleOnly:true, applicationServerKey:key}); }
        catch (_) { pending=false; return Promise.resolve('permission_or_subscription_failed'); }
        return Promise.resolve(subscription).then(async sub => {
          existing = sub;
          // A browser permission alone is not a successful KLS registration.
          try { return (await save(sub.toJSON())) === true ? 'enabled' : 'registration_failed'; }
          catch (_) { return 'registration_failed'; }
        }, () => 'permission_or_subscription_failed').finally(() => { pending=false; });
      }
    },
    async turnOff() {
      if (pending) return 'busy';
      pending = true;
      try {
        // Detach just this account and installation. Do not revoke browser-wide permission.
        return existing && (await disable(existing.endpoint)) === true ? 'off' : 'registration_failed';
      } catch (_) { return 'registration_failed'; }
      finally { pending=false; }
    }
  };
}


// The signed-in app owns transport/session. DOM events carry no credentials,
// push endpoint, account ID, or authority to bypass server-side checks.
function createWebUiBridge(env, {prepare=prepareWebOptIn}={}) {
  const root=env.document.documentElement;
  let generation=0, controller, state='unavailable';
  const display=(next)=>{
    state=next;
    root.setAttribute('data-kls-web-push',next);
    env.dispatchEvent(new env.Event('kls-web-push-state'));
  };
  function reset(){
    generation++;
    controller=undefined;
    display('unavailable');
  }
  async function bind(contract){
    reset();
    const current=generation;
    try {
      const prepared=await prepare(env,contract);
      if(current!==generation)return;
      if(typeof prepared.enable==='function')controller=prepared;
      display(({install_home_screen:'install',permission_denied:'blocked'})[prepared.state]??prepared.state);
    } catch { if(current===generation)display('unavailable'); }
  }
  function change(enable,event){
    if (!controller || event.target!==env ||
        (enable ? !['off','error'].includes(state) : state!=='enabled')) return;
    const current=generation, before=state;
    state='busy'; // Keep UI pending until the action resolves. Guard against duplicate events.
    const action=enable ? controller.enable() : controller.turnOff();
    Promise.resolve(action).then(result=>{
      if(current!==generation)return;
      display(result==='enabled'||result==='off'?result:enable?'error':before);
    },()=>{if(current===generation)display(enable?'error':before);});
  }
  const onEnable=(event)=>change(true,event), onDisable=(event)=>change(false,event);
  env.addEventListener('kls-web-push-enable',onEnable);
  env.addEventListener('kls-web-push-disable',onDisable);
  reset();
  return {bind,reset,dispose(){
    reset();
    env.removeEventListener('kls-web-push-enable',onEnable);
    env.removeEventListener('kls-web-push-disable',onDisable);
  }};
}

/*
 * Bind permission to a verified current app session and the exact installation.
 * The application supplies an authenticated JSON request scoped to its fixed
 * notification-center address. The bridge never reads credentials from the DOM.
 */
function registrationContract(applicationServerKey, request) {
  async function call(action,data) {
    try { return await request({action,...data}); }
    catch { return undefined; }
  }
  return {
    config:{enabled:true,applicationServerKey},
    async getRegistered(endpoint) {
      const result=await call('web_push_status',{endpoint});
      if (result?.status===200 && result.data?.success===true) return true;
      if (result?.status===404 && result.data?.error==='subscription_not_bound') return false;
      return undefined;
    },
    async save(subscription) {
      const r=await call('web_push_register',{subscription});
      return r?.status===200&&r.data?.success===true;
    },
    async disable(endpoint) {
      const r=await call('web_push_unregister',{endpoint});
      return r?.status===200&&r.data?.success===true;
    }
  };
}


// The Flutter widget dispatches JSON requests/replies but sends auth itself.
// The browser runtime only manages this installation and never receives the
// login token. No permission request merely because the owner opened a page.
function attachKlsWebBootstrap(env, {timeout=8000}={}) {
  const ui=createWebUiBridge(env);
  const pending=new Map();
  let active='', generation=0;
  function reset(){
    generation++;
    active='';
    for(const cancel of [...pending.values()]) cancel();
    ui.reset();
  }
  function request(body,scope){
    if (!active||active!==scope||pending.size>=4) return Promise.resolve(undefined);
    const id=env.crypto.randomUUID().replace(/-/g,'');
    return new Promise(resolve=>{
      const finish=(res)=>{
        if (!pending.delete(id))return;
        env.clearTimeout(timer);
        env.removeEventListener('kls-web-push-api-result',receive);
        resolve(res);
      };
      const receive=(event)=>{
        if(event.target!==env||typeof event.detail!=='string'||event.detail.length>4600)return;
        let decoded;
        try{decoded=JSON.parse(event.detail);}catch{return;}
        if(decoded?.id===id&&decoded?.scope===scope&&decoded?.result)finish(decoded.result);
      };
      const timer=env.setTimeout(finish,timeout);
      pending.set(id,finish);
      env.addEventListener('kls-web-push-api-result',receive);
      env.dispatchEvent(new env.CustomEvent('kls-web-push-api',{detail:JSON.stringify({id,scope,body})}));
    });
  }
  async function connect(event) {
    if(event.target!==env||typeof event.detail!=='string'||!/^kls-[A-Za-z0-9-]{12,128}$/.test(event.detail)) return;
    if(active===event.detail)return;
    reset();
    active=event.detail;
    const token=generation;
    const scope=active;
    const config=await request({action:'web_push_config'},scope);
    if(token!==generation||scope!==active||config?.status!==200||config.data?.success!==true)return;
    await ui.bind(registrationContract(config.data.application_server_key,(body)=>request(body,scope)));
  }
  function disconnect(event){if(event.target===env&&event.detail===active)reset();}
  env.addEventListener('kls-web-push-connect',connect);
  env.addEventListener('kls-web-push-disconnect',disconnect);
  env.dispatchEvent(new env.Event('kls-web-push-bridge-ready'));
  return {dispose(){
    reset();
    ui.dispose();
    env.removeEventListener('kls-web-push-connect',connect);
    env.removeEventListener('kls-web-push-disconnect',disconnect);
  }};
}

// Local icon badge bridge. Flutter publishes only an absolute count, never
// account IDs, tokens, or chat contents. The DOM value is not persisted.
// A missing value means the server count is not known yet: leave the badge alone.
function attachUnreadBadge(env) {
  const root=env.document.documentElement;
  const nav=env.navigator;
  const attribute='data-kls-unread-badge';
  const eventName='kls-unread-badge';
  let revision=0;
  let queue=Promise.resolve();
  function sync() {
    const raw=root.getAttribute(attribute);
    if(typeof raw!=='string'||!/^(0|[1-9][0-9]{0,9})$/.test(raw))return;
    const count=Number(raw);
    if(!Number.isSafeInteger(count)||count>2147483647)return;
    const current=++revision;
    queue=queue.then(async()=>{
      if(current!==revision)return;
      try {
        if(count===0&&typeof nav?.clearAppBadge==='function') {
          await nav.clearAppBadge();
        } else if(typeof nav?.setAppBadge==='function') {
          await nav.setAppBadge(count);
        }
      } catch (_) {
        // Unsupported or denied badge access must not affect push or login.
      }
    });
  }
  env.addEventListener(eventName,event=>{
    if(event.target===env)sync();
  });
  // Covers a verified count published before this runtime finished loading.
  sync();
}

if (!window.isSecureContext || window !== window.top) return;
const rootElement=document.documentElement;
if (rootElement.getAttribute('data-kls-web-push-runtime')==='ready') return;
rootElement.setAttribute('data-kls-web-push-runtime','ready');
attachUnreadBadge(window);
attachKlsWebBootstrap(window);
})();
