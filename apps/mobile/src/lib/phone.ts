import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Linking, Platform } from 'react-native';
import type { Permission, PhoneNotifications } from './phone.types';

/** Expo sends only to apps of a project; one built without gets no notifications, and does not offer them. */
const projectId: unknown = (Constants.expoConfig?.extra?.eas as { projectId?: unknown } | undefined)?.projectId;
const ios = Platform.OS === 'ios';

const permissionIn = (status: Notifications.NotificationPermissionsStatus): Permission =>
  status.granted ? 'granted' : status.canAskAgain ? 'ask' : 'blocked';

/** The server sends to this channel. Android 13 does not ask for permission before there is one. */
async function makeChannel(): Promise<void> {
  if (ios) return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'From the gym',
    importance: Notifications.AndroidImportance.HIGH,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
}

const expoPhone = (project: string): PhoneNotifications => ({
  service: 'expo',
  platform: ios ? 'ios' : 'android',
  permission: async () => permissionIn(await Notifications.getPermissionsAsync()),
  ask: async () => {
    await makeChannel();
    return permissionIn(await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } }));
  },
  token: async () => {
    await makeChannel();
    return (await Notifications.getExpoPushTokenAsync({ projectId: project })).data;
  },
  onTokenChange: (changed) => {
    const subscription = Notifications.addPushTokenListener(changed);
    return () => subscription.remove();
  },
  onOpened: (opened) => {
    const open = (response: Notifications.NotificationResponse) => {
      // Otherwise the same one would be opened again at the next start.
      Notifications.clearLastNotificationResponse();
      opened(response.notification.request.content.data);
    };
    const first = Notifications.getLastNotificationResponse();
    if (first) open(first);
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
  },
  showIf: (wanted) =>
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        const show = wanted(notification.request.content.data);
        return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
      },
    }),
  silence: async () => {
    await Promise.all([Notifications.dismissAllNotificationsAsync(), Notifications.unregisterForNotificationsAsync()]);
  },
  openSettings: () => Linking.openSettings(),
});

export const phone: PhoneNotifications | null = typeof projectId === 'string' && projectId !== '' ? expoPhone(projectId) : null;
