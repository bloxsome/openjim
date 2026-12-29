# @openjim/push-expo

Adapter for OpenJim's `PushProvider` port: notifications in the app, through
[Expo's push service](https://docs.expo.dev/push-notifications/overview/), which
hands them to Apple and Google.

OpenJim owns what is sent to whom, preferences, quiet hours, retries and the
message log. This adapter hands finished notifications to Expo and translates
its answers. It calls the HTTP API with `fetch` and has no dependencies.

The service belongs to whoever publishes the app. A gym has nothing to connect.

## Status

The tests run against an in-memory stand-in for Expo
(`src/testing/fakeExpo.ts`), written from the source of `expo-server-sdk` 8.1.0.
**Nothing here has been run against Expo, Apple, Google or a real phone**: work
through the [checklist](#checklist-with-a-real-phone) before relying on it.

## Using it from the server

```ts
import { ExpoPushProvider } from '@openjim/push-expo';

const push = new ExpoPushProvider({
  // accessToken: '…',    // only with "enhanced security for push notifications"
  // timeoutMs: 15_000,   // default
  // fetch, baseUrl,      // tests only
});
```

## What whoever runs the server needs

Notifications only reach an app you publish yourself, because the keys belong to
the app. You need:

1. **An Expo account and an EAS project** (`npx eas-cli init` in `apps/mobile`).
   Set its id as `OPENJIM_EAS_PROJECT_ID` when you build the app.
2. **For iPhones, a paid Apple Developer account.** `eas credentials` makes a
   push key and stores it with Expo. The key is Apple's (APNs), and the app needs
   the push capability, which `expo-notifications` adds.
3. **For Android, a Firebase project** with an Android app of your package name.
   Save its `google-services.json` and set `OPENJIM_GOOGLE_SERVICES_FILE` to its
   path when you build. Upload a service account key for FCM v1 with
   `eas credentials`.
4. **A build of the app** (`eas build`). Expo Go does not receive them.
5. **On the server**, `SYSTEM_PUSH_PROVIDER=expo`, and `EXPO_ACCESS_TOKEN` if you
   switch on enhanced security for the project. Without it, whoever learns a
   phone's token can write to that phone.
6. **In the stores**, say that the app sends notifications and that a device
   token is collected and passed to Expo, Apple and Google. Neither store charges
   for notifications.

The text of every notification passes through Expo's servers.

## What happens to a notification

| Expo's answer | Result |
| --- | --- |
| A ticket with an id | `accepted`; the receipt says more |
| A ticket or receipt with `DeviceNotRegistered` | `device_gone`; OpenJim forgets the phone |
| `InvalidCredentials`, `MismatchSenderId` | `sender_not_ready` |
| `MessageTooBig` | `content_rejected` |
| `MessageRateExceeded` | `rate_limited`, retryable |
| `ExpoError`, `ProviderError` | `unavailable`, retryable |
| Any other error of one notification | `unknown`, not repeated |
| HTTP 429 | `rate_limited`, retryable |
| HTTP 5xx, or no connection made | `unavailable`, retryable |
| HTTP 401 or 403 | `unauthorized` |
| Any other refusal of a whole request | sent again in smaller parts until the one Expo does not like stands alone |
| Timeout, connection lost, unreadable success | `unknown` outcome: it may have gone out |

- 100 notifications go in one request, and 300 receipts are asked for at once.
- Tokens of several projects cannot share a request. Expo then says which belongs
  to which, and each project gets a request of its own.
- Every notification has the message's id as `collapseId` and `tag`, so that one
  that does go out twice should take the place of the first.
- Expo's own error messages contain the token. They are never passed on.
- `delivered` means that Apple or Google took it. No service says whether the
  phone showed it or anyone saw it.

## Where this comes from

From the source of `expo-server-sdk` 8.1.0: addresses, limits, the form of
tickets and receipts, error codes of tickets and receipts, and message fields.
The kit itself is not used: it repeats requests on its own, and OpenJim decides
about that.

From memory, not confirmed:

- the error `PUSH_TOO_MANY_EXPERIENCE_IDS` and that its details list the tokens
  of each project (if they do not, requests are divided in halves instead);
- `MismatchSenderId`;
- that a 5xx means that nothing was sent, which is why it is repeated;
- the limit of 600 notifications a second for a project. OpenJim does not hold
  itself to it, and relies on the 429.

## Checklist with a real phone

On an iPhone and on an Android phone, with an app built by EAS:

Registering
- [ ] The app asks after a booking, not at the start, and `GET /v1/me/device`
      then says `registered: true`.
- [ ] The token has the form `ExponentPushToken[…]`.
- [ ] After a refusal, "Open phone settings" leads to the right page, and coming
      back to the app registers the phone.
- [ ] Android 13 and later asks for permission; older versions do not.

Receiving
- [ ] With the phone locked, the app closed, in the background and open: it is
      shown, with sound, title and text, and the icon and color are right.
- [ ] Tapping it opens the right screen in each of those cases, and after a
      sign-in when signed out.
- [ ] For a gym, a child and a mode other than the ones last looked at.
- [ ] The message log moves from "Sent" to "Delivered".
- [ ] Two phones of one account both get it, and it appears once on each.
- [ ] A phone switched off until after the class began does not show it.

Changing hands
- [ ] After signing out, nothing arrives, and what was shown is gone from the
      phone. Try it without a connection too.
- [ ] After somebody else has signed in, only their notifications arrive.
- [ ] After the app is deleted, the next notification gives `device_gone` and the
      phone disappears from `push_devices`. Note whether the ticket or the
      receipt says so, and how long it takes.

Expo
- [ ] A wrong `EXPO_ACCESS_TOKEN` gives `unauthorized`.
- [ ] Without the FCM key, Android gives `InvalidCredentials`.
- [ ] A token of another project in the same request: compare the error with the
      one above.

## Development

```sh
npx vitest run
npx tsc -p tsconfig.json --noEmit
pnpm build
```
