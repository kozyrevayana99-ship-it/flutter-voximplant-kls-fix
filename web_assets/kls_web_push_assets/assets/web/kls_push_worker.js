'use strict';
const notices=Object.freeze({
  chat:['Новое сообщение в КЛС','Откройте чаты, чтобы посмотреть сообщение.','/chatsPageNew'],
  social:['Новое уведомление в КЛС','Откройте социальную сеть, чтобы посмотреть.','/socialHubPage'],
  subscription:['Обновление подписки КЛС','Откройте КЛС, чтобы проверить подписку.','/homeCustomPage'],
  materials:['Новые материалы КЛС','Откройте КЛС, чтобы посмотреть.','/homeCustomPage'],
  live:['Прямой эфир КЛС','Откройте КЛС, чтобы посмотреть.','/homeCustomPage'],
  kafedra:['Новое в Кафедре','Откройте КЛС, чтобы посмотреть.','/homeCustomPage'],
  system:['Новое уведомление КЛС','Откройте КЛС, чтобы посмотреть.','/homeCustomPage'],
  activity:['Новое событие в КЛС','Откройте КЛС, чтобы посмотреть.','/homeCustomPage']
});
function kind(k){return typeof k==='string'&&Object.prototype.hasOwnProperty.call(notices,k)?k:'system';}
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('push',e=>{
  let msg={};try{msg=e.data?.json()??{};}catch(_){}
  const k=kind(msg.kind);const [title,body]=notices[k];
  const tag=typeof msg.event==='string'&&/^[a-f0-9]{32}$/.test(msg.event)?'kls-'+msg.event:undefined;
  e.waitUntil(self.registration.showNotification(title,{body,tag,data:{kind:k},lang:'ru'}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();const target=new URL(notices[kind(e.notification.data?.kind)][2],self.location.origin).href;
  e.waitUntil((async()=>{const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const same=tabs.find(client=>client.url===target);if(same){await same.focus();return;}await self.clients.openWindow(target);})());
});
