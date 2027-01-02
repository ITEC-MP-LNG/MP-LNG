
self.addEventListener('push', (event) => {
  let data = {};

  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {
      title: '통합 현장 관리',
      body: event.data ? event.data.text() : '새로운 알림이 있습니다.'
    };
  }

  const title = data.title || '통합 현장 관리';

  const options = {
    body: data.body || '새로운 업무 알림이 있습니다.',
    icon: '/icon-192.jpg',
    badge: '/notification-badge-korean.png',
    data: {
      url: data.url || '/',
      group: data.group
    },
    tag: data.tag || 'daily-work-notification',
    renotify: false
  };

  if (!data.group) {
    event.waitUntil(self.registration.showNotification(title, options));
    return;
  }

  // 반복 알람: 같은 배의 이전 알림을 지우고 새로 띄워 매번 소리와 진동이 나게 합니다.
  event.waitUntil(
    self.registration.getNotifications()
      .then((shown) => shown.filter((n) => n.data?.group === data.group).forEach((n) => n.close()))
      .catch(() => {})
      .then(() => self.registration.showNotification(title, { ...options, requireInteraction: true, vibrate: [400, 200, 400, 200, 400] }))
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = new URL(
    event.notification.data?.url || '/',
    self.location.origin
  ).href;

  event.waitUntil(
    clients.matchAll({
      type: 'window',
      includeUncontrolled: true
    }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin)) {
          return client.navigate(targetUrl).then(() => client.focus());
        }
      }

      return clients.openWindow(targetUrl);
    })
  );
});
