export const pushDefinition = {
  name: 'Visomi Stack',
  fallback: 'activity',
  icons: [
    { src: 'brand/push-192.png', sizes: '192x192', type: 'image/png' },
    { src: 'brand/push-512.png', sizes: '512x512', type: 'image/png' },
  ],
  notices: {
    test: { path: '/notifications', message: 'pushNoticeTest' },
    activity: { path: '/', message: 'pushNoticeActivity' },
  },
} as const;

export type NoticeKind = keyof typeof pushDefinition.notices;

export function isNoticeKind(value: unknown): value is NoticeKind {
  return typeof value === 'string' && Object.hasOwn(pushDefinition.notices, value);
}
