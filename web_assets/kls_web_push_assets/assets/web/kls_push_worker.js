
'use strict';

const notices = Object.freeze({
  chat: [
    'Новое сообщение в КЛС',
    'Откройте чаты, чтобы посмотреть сообщение.',
    '/chatsPageNew'
  ],
  social: [
    'Новое уведомление в КЛС',
    'Откройте социальную сеть, чтобы посмотреть.',
    '/socialHubPage'
  ],
  subscription: [
    'Обновление подписки КЛС',
    'Откройте КЛС, чтобы проверить подписку.',
    '/homeCustomPage'
  ],
  materials: [
    'Новые материалы КЛС',
    'Откройте КЛС, чтобы посмотреть.',
    '/homeCustomPage'
  ],
  live: [
    'Прямой эфир КЛС',
    'Откройте КЛС, чтобы посмотреть.',
    '/homeCustomPage'
  ],
  kafedra: [
    'Новое в Кафедре',
    'Откройте КЛС, чтобы посмотреть.',
    '/homeCustomPage'
  ],
  system: [
    'Новое уведомление КЛС',
    'Откройте КЛС, чтобы посмотреть.',
    '/homeCustomPage'
  ],
  activity: [
    'Новое событие в КЛС',
    'Откройте КЛС, чтобы посмотреть.',
    '/homeCustomPage'
  ]
});

// ==========================================
// VALIDATION
// ==========================================

function kind(value) {
  return typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(notices, value)
    ? value
    : 'system';
}

function validRoomId(value) {
  return typeof value === 'string' &&
    /^[A-Za-z0-9._:-]{1,512}$/.test(value);
}

function validEventId(value) {
  return typeof value === 'string' &&
    /^[a-f0-9]{32}$/.test(value);
}

function validBadge(value) {
  return Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 2147483647;
}

// ==========================================
// SYSTEM APP BADGE
// ==========================================

async function updateAppBadge(count) {
  if (!validBadge(count)) {
    return;
  }

  try {
    const nav = self.navigator;

    if (!nav) return;

    if (
      count === 0 &&
      typeof nav.clearAppBadge === 'function'
    ) {
      await nav.clearAppBadge();
      return;
    }

    if (typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(count);
    }
  } catch (_) {
    // Badge errors must not affect push delivery.
  }
}

// ==========================================
// SAFE NOTIFICATION TARGET
// ==========================================

function notificationTarget(data) {
  const k = kind(data?.kind);

  const target = new URL(
    notices[k][2],
    self.location.origin
  );

  if (
    k === 'chat' &&
    validRoomId(data?.roomId) &&
    validEventId(data?.eventId)
  ) {
    target.searchParams.set(
      'pushRoomId',
      data.roomId
    );

    target.searchParams.set(
      'pushOpenId',
      data.eventId
    );
  }

  return target.href;
}

// Leave the confirmed V3 path dormant. Off retains the existing legacy worker.
const KLS_CHAT_ADDRESS_V3 = false;
const MAX_NOTICE_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_MS = 120000;
const LIMIT = 128;
const validBinding = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const validTime = (at, now, max) => Number.isSafeInteger(at) && now >= at && now - at <= max;

function openRouteStore() {
  return new Promise((resolve, reject) => {
    const req = self.indexedDB.open('kls-push-route-v3', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('state');
    req.onerror = req.onblocked = () => reject(new Error('route_store_unavailable'));
    req.onsuccess = () => resolve(req.result);
  });
}

// Read, prune, claim and persist in a single IndexedDB transaction, across tabs
// and worker restarts. A completed claim leaves a tombstone until the original
// notification expires. If the bounded store is full, fall back to the list.
async function updateRoutes(mutate) {
  const db = await openRouteStore();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite');
      const store = tx.objectStore('state');
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(new Error('route_transaction_failed'));
      const read = store.get('queue');
      read.onsuccess = () => {
        try {
          const now = Date.now();
          const rows = (Array.isArray(read.result) ? read.result : []).filter(
            r => validTime(r.shownAt, now, MAX_NOTICE_AGE_MS)
          );
          for (const r of rows) {
            if (r.state === 'pending' && !validTime(r.clickedAt, now, MAX_PENDING_MS)) {
              r.state = 'done';
              delete r.roomId;
            }
          }
          result = mutate(rows, now);
          store.put(rows, 'queue');
        } catch (_) { tx.abort(); }
      };
    });
  } finally { db.close(); }
}

function enqueueRoute(data) {
  if (!KLS_CHAT_ADDRESS_V3 || data?.kind !== 'chat' || !validRoomId(data.roomId) ||
      !validEventId(data.eventId) || !validBinding(data.binding)) return Promise.resolve(false);
  return updateRoutes((rows, now) => {
    if (!validTime(data.shownAt, now, MAX_NOTICE_AGE_MS) || rows.length >= LIMIT ||
        rows.some(r => r.eventId === data.eventId && r.binding === data.binding)) return false;
    rows.push({eventId:data.eventId, roomId:data.roomId, binding:data.binding,
      shownAt:data.shownAt, clickedAt:now, state:'pending'});
    return true;
  });
}

function routeRequest(op, binding) {
  return updateRoutes(rows => {
    if (op === 'has_pending') return rows.some(r => r.state === 'pending');
    if (!validBinding(binding)) return null;
    if (op === 'forget') {
      // Only the former approved binding, never another session's pending tap.
      for (const r of rows) if (r.binding === binding && r.state === 'pending') {
        r.state = 'done';
        delete r.roomId;
      }
      return true;
    }
    const row = rows.find(r => r.state === 'pending' && r.binding === binding);
    if (!row) return null;
    const result = {roomId:row.roomId, eventId:row.eventId};
    row.state = 'done';
    delete row.roomId;
    return result;
  });
}

self.addEventListener('message', event => {
  const data = event.data;
  const port = event.ports?.[0];
  const from = event.source?.url;
  if (!KLS_CHAT_ADDRESS_V3 || !port || !from ||
      new URL(from).origin !== self.location.origin ||
      data?.type !== 'kls-route-v3' ||
      !['has_pending','claim','forget'].includes(data.op)) return;
  event.waitUntil(routeRequest(data.op, data.binding)
    .then(value => port.postMessage(value), () => port.postMessage(null)));
});

// ==========================================
// INSTALL
// ==========================================

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

// ==========================================
// PUSH
// ==========================================

if (!KLS_CHAT_ADDRESS_V3) {
// Existing production handlers, unchanged while the new path is off.
self.addEventListener('push', event => {
  let msg = {};

  try {
    const decoded = event.data?.json();

    if (
      decoded &&
      typeof decoded === 'object' &&
      !Array.isArray(decoded)
    ) {
      msg = decoded;
    }
  } catch (_) {
    // Keep existing notification fallback.
  }

  const k = kind(msg.kind);

  const [title, body] = notices[k];

  const eventId = validEventId(msg.event)
    ? msg.event
    : null;

  const tag = eventId
    ? 'kls-' + eventId
    : undefined;

  const roomId =
    k === 'chat' &&
    validRoomId(msg.room_id)
      ? msg.room_id
      : null;

  const notificationData = {
    kind: k
  };

  if (roomId && eventId) {
    notificationData.roomId = roomId;
    notificationData.eventId = eventId;
  }

  const tasks = [
    self.registration.showNotification(
      title,
      {
        body,
        tag,
        data: notificationData,
        lang: 'ru'
      }
    )
  ];

  // Only chat notifications may change
  // the unread message badge.
  // Missing badge leaves the current count unchanged.
  if (
    k === 'chat' &&
    validBadge(msg.app_badge)
  ) {
    tasks.push(
      updateAppBadge(msg.app_badge)
    );
  }

  event.waitUntil(
    Promise.all(tasks)
  );
});

// ==========================================
// NOTIFICATION CLICK
// ==========================================

self.addEventListener(
  'notificationclick',
  event => {
    event.notification.close();

    const target = notificationTarget(
      event.notification.data
    );

    event.waitUntil(
      (async () => {
        const tabs = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true
        });

        const same = tabs.find(
          client => client.url === target
        );

        if (same) {
          await same.focus();
          return;
        }

        // Do not forcibly navigate an existing
        // window that may be recording a workout.
        await self.clients.openWindow(target);
      })()
    );
  }
);
} else {
// V3: no direct route metadata in the URL or background badge in this branch.
self.addEventListener('push',e=>{
  let msg={};try{const decoded=e.data?.json();if(decoded&&typeof decoded==='object'&&!Array.isArray(decoded))msg=decoded;}catch(_){}
  const k=kind(msg.kind);const [title,body]=notices[k];
  const tag=typeof msg.event==='string'&&/^[a-f0-9]{32}$/.test(msg.event)?'kls-'+msg.event:undefined;
  const notificationData = {kind:k};
  if (KLS_CHAT_ADDRESS_V3 && k === 'chat' && tag &&
      validRoomId(msg.room_id) && validBinding(msg.registration_binding)) {
    Object.assign(notificationData, {roomId:msg.room_id, eventId:msg.event,
      binding:msg.registration_binding, shownAt:Date.now()});
  }
  e.waitUntil(self.registration.showNotification(title,{body,tag,data:notificationData,lang:'ru'}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();const target=new URL(notices[kind(e.notification.data?.kind)][2],self.location.origin).href;
  e.waitUntil((async()=>{
    const queued = await enqueueRoute(e.notification.data).catch(() => false);
    const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const same=tabs.find(client=>client.url===target);if(same){await same.focus();if(queued)same.postMessage({type:'kls-route-v3-pending'});return;}await self.clients.openWindow(target);})());
});
}
