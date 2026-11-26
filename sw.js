const C='refine-os-v2';
self.addEventListener('install',e=>{self.skipWaiting();});
self.addEventListener('activate',e=>{e.waitUntil((async()=>{
  const keys=await caches.keys();await Promise.all(keys.filter(k=>k!==C).map(k=>caches.delete(k)));
  await self.clients.claim();
})());});
self.addEventListener('fetch',e=>{
  const req=e.request;let url;try{url=new URL(req.url);}catch(_){return;}
  if(req.method!=='GET'||url.origin!==location.origin)return; // let Supabase/Airwallex/CDN pass through untouched
  // APP SHELL: the HTML page and the service worker must ALWAYS come from the network so a new
  // deploy is never shadowed by a stale cached copy. Cache is only a last-resort offline fallback.
  if(req.mode==='navigate'||url.pathname==='/'||url.pathname.endsWith('/index.html')||url.pathname.endsWith('/sw.js')){
    e.respondWith(fetch(req).catch(()=>caches.match(req)));return;
  }
  // Other same-origin assets (icons, manifest): cache in the background, serve network-first.
  e.respondWith(fetch(req).then(res=>{const c=res.clone();caches.open(C).then(x=>x.put(req,c)).catch(()=>{});return res;}).catch(()=>caches.match(req)));
});
// Web push — show notification even when the app is closed
self.addEventListener('push',e=>{
  let d={title:'Refine Soccer',body:''};
  try{d=e.data?e.data.json():d;}catch(_){try{d.body=e.data.text();}catch(__){}}
  e.waitUntil(self.registration.showNotification(d.title||'Refine Soccer',{
    body:d.body||'',icon:'/icon-192.png',badge:'/icon-192.png',data:{url:d.url||'/'}
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const url=(e.notification.data&&e.notification.data.url)||'/';
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    for(const c of cs){if('focus' in c)return c.focus();}
    if(self.clients.openWindow)return self.clients.openWindow(url);
  }));
});
