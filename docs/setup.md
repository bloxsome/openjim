# Setting up payments, messages and the enquiry form

## Taking payments with Stripe

1. Set `SECRETS_KEY` (`openssl rand -base64 32`) and `PUBLIC_API_URL` on the server. Keep the key safe: without it stored provider keys cannot be read.
2. In the web console, open Settings → Payment provider and choose Stripe. Register the webhook address shown there in your Stripe account.
3. Enter a restricted secret key and the webhook's signing secret.

Details, required key permissions and the events to subscribe to are in [providers/payments-stripe](../providers/payments-stripe/README.md).

## Taking payments with Square

1. Set `SECRETS_KEY` and `PUBLIC_API_URL` as above. Square signs the webhook address, so `PUBLIC_API_URL` must stay what you registered at Square.
2. In the Square Developer Console, create an application. Take the application ID and access token from its Sandbox tab to try it out, or from Production for real payments, and copy the ID of the location to be paid at. The location's currency must be the gym's.
3. In the web console, open Settings → Payment provider and choose Square. Add a webhook subscription at Square with the address shown there.
4. Enter the application ID, access token, location ID and the subscription's signature key.

This has not been run against Square itself. The events to subscribe to, what is not supported and a sandbox checklist are in [providers/payments-square](../providers/payments-square/README.md).

## Sending email and texts

In development, leave the settings empty: messages are kept in memory and shown at http://localhost:4000/v1/dev/outbox.

- **The server's sender** carries password resets and email confirmations, and everything else for gyms that have not connected an account of their own. Set `SYSTEM_EMAIL_PROVIDER=resend`, `SYSTEM_EMAIL_FROM`, `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET`; for texts `SYSTEM_SMS_PROVIDER=twilio` and the `TWILIO_*` settings. All are described in [.env.example](../.env.example).
- **A gym's own account** is connected in Settings → Email and texts, and needs `SECRETS_KEY`. Only an owner can connect or change the email account. In production it is required for marketing, so that one gym's campaigns cannot harm delivery for the others; if you run a single gym, set `SYSTEM_SENDER_ALLOWS_MARKETING=true` instead.
- **Notifications in the app** go through Expo and need your own build of the app; see [below](#notifications-in-the-app). Without them, everything goes by email and text.
- Without any email sender, staff and member invites still work: the web console shows a link to pass on. Password reset does not.
- **Owners** get password resets only through the server's sender, and invites to become one never go through a gym's own account. On a server without a sender, make a reset link for anyone who is locked out and pass it on. It works once, for one hour, and replaces any earlier one:

  ```bash
  docker compose exec server node dist/reset-link.js owner@example.com
  ```

  From a checkout: `pnpm --filter @openjim/server reset-link owner@example.com`, with the server's `DATABASE_URL` and `PUBLIC_WEB_URL` set.

## Answers to email

What members text to a gym's own number, or write in the app once Settings → Email and texts allows it, comes into the inbox without further setup. Answers to email that staff write by hand do so only if a domain takes them in:

- `SYSTEM_EMAIL_REPLY_DOMAIN` for the server's sender, such as `replies.example.com`.
- For a gym with an email account of its own, the domain it enters in Settings → Email and texts.

Every conversation has an address there that cannot be guessed. Use a domain for nothing else, because all its email then goes to the provider. [providers/email-resend](../providers/email-resend/README.md#connecting-a-gyms-resend-account) says what Resend needs. Without a domain, and for automatic email, answers go to the gym's reply-to address.

## Notifications in the app

They only reach an app that you build and publish yourself, with an Expo project, a paid Apple Developer account for iPhones and a Firebase project for Android. Then set `SYSTEM_PUSH_PROVIDER=expo`. The steps, and what to tell the app stores, are in [providers/push-expo](../providers/push-expo/README.md). Gyms have nothing to connect. In development they are shown with the email at http://localhost:4000/v1/dev/outbox.

## Putting the enquiry form on a website

Switch the form on in Settings → Enquiries and free trials, add the website's address there, and paste the code it shows:

```html
<script async src="https://app.example.com/embed.js" data-gym="your-gym"></script>
```

Browsers refuse to show the form on any site that is not listed, and every other page of OpenJim on any site at all. `utm_*` parameters of the page around the form are passed on.

To use a form of your own instead, call the API from a listed website or from your server:

1. `GET /v1/public/orgs/<gym>/enquiry-form` when the page opens. It says which fields to ask for and returns a `token`.
2. `POST /v1/public/orgs/<gym>/enquiries` with the token, `firstName`, `lastName`, `email`, and optionally `phone`, `message`, `marketingOptIn`, `source`, `medium` and `campaign`. A token works once, from three seconds after it was issued and for a day.

Set `marketingOptIn` only when the person ticked a box that says so.

## Hosting gyms of others

In production, only the first gym can be set up on a server. `REGISTRATION=open` lets anyone set one up, and so write to anyone at your cost and in your name:

- Each gym can send 200 emails and 200 texts in 24 hours through the server's sender. `SYSTEM_SENDER_DAILY_LIMIT` changes that. What is over the limit is not sent.
- A limit does not stop someone who sets up many gyms. `SYSTEM_SENDER_DAILY_LIMIT=0` does: then the server only sends password resets and email confirmations, and each gym connects an account of its own.
