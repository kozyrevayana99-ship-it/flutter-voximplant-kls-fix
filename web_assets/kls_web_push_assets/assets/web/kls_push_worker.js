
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

// ==========================================
// INSTALL
// ==========================================

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

// ==========================================
// PUSH
// ==========================================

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
