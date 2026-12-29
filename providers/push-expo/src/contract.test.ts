import { describePushProviderContract } from '@openjim/provider-kit/testing';
import { ExpoPushProvider } from './provider.js';
import { FakeExpo } from './testing/index.js';

describePushProviderContract('expo (in-memory Expo)', async () => {
  const expo = new FakeExpo();
  let n = 0;
  const phone = () => `ExponentPushToken[phone-${++n}]`;
  const phoneIn = (list: Map<string, string>) => {
    const token = phone();
    list.set(token, 'DeviceNotRegistered');
    return token;
  };
  return {
    provider: new ExpoPushProvider({ fetch: expo.fetch }),
    phone,
    gonePhone: () => phoneIn(expo.ticketErrors),
    stalePhone: () => phoneIn(expo.receiptErrors),
    lostPhone: () => {
      const token = phone();
      expo.lost.add(token);
      return token;
    },
    arrived: (token) => expo.arrived.filter((m) => m.to === token).map((m) => m.title),
  };
});
