# @openjim/sms-twilio

Twilio adapter for OpenJim's `SmsProvider` port.

OpenJim owns templates, consent, quiet hours, retries and the message log. This
adapter hands one finished text to Twilio's Messages API, and translates
Twilio's delivery reports and incoming replies. It calls the REST API with
`fetch`; the `twilio` package is used only in tests.

A gym can connect **its own Twilio account**, or the server administrator can
configure one sender for the whole installation.

## Status

The tests run against an in-memory stand-in for Twilio
(`src/testing/fakeTwilio.ts`). Request signatures are also checked against
Twilio's own SDK. **Nothing here has been run against a real Twilio account**:
work through the [checklist](#checklist-with-a-real-account) before relying on it.

## Using it from the server

```ts
import { TwilioSmsProvider } from '@openjim/sms-twilio';

const twilio = new TwilioSmsProvider({
  // null asks for the installation's own sender. Return undefined when not connected.
  credentials: async (orgId) => loadTwilioCredentials(orgId), // { accountSid, authToken, sender }
  // timeoutMs: 15_000,   // default
  // fetch, baseUrl,      // tests only
});
```

What the webhook route must do:

- Pass `url` exactly as Twilio called it: public scheme and host, path and query
  string. Behind a proxy, build it from the configured public address. A
  different port is tolerated, a different scheme or host is not.
- Pass the body unparsed.
- Use the same route for delivery reports and replies, or two routes: the
  adapter tells them apart by content.
- Answer with status 204 and no body, or with an empty `<Response/>` as
  `text/xml`. Twilio treats the answer to an incoming text as instructions, so
  a JSON body logs an error in Twilio and plain text may be sent to the member.

## Connecting a gym's Twilio account

1. **Get a sender.** In the Twilio Console buy a phone number that can send SMS
   in the gym's country. One number is enough for most gyms. With several
   numbers, create a messaging service (Messaging → Services), add the numbers
   to its sender pool, and use its SID (`MG…`). Trial accounts can only text
   numbers verified in Twilio, so upgrade the account first.

2. **Register it, for US numbers.** US carriers block texts from unregistered
   local numbers. Under Messaging → Regulatory Compliance, register the gym as
   an A2P 10DLC brand and create a campaign describing what it sends and how
   members agreed to it, then attach the number (through a messaging service).
   Approval can take days to weeks and has fees. A toll-free number needs
   toll-free verification instead. Until this is done, sends fail with error
   30034 (10DLC) or 30032 (toll-free). Other countries have their own rules.

3. **Allow the countries you text** under Messaging → Settings → Geo permissions.

4. **Set the incoming webhook** so that replies, including STOP, reach OpenJim.
   Copy the address shown in OpenJim's settings and set it with method
   **HTTP POST**:
   - for a phone number: Phone Numbers → the number → Messaging → "A message comes in";
   - for a messaging service: the service → Integration → "Send a webhook". The
     service's setting normally takes the place of the number's.

   Delivery reports need no setup: their address is sent with every text.

5. **Enter three values in OpenJim**: the account SID (`AC…`), the primary auth
   token, and the number (`+15551234567`) or messaging service SID. OpenJim
   checks their format and reads the account once (`GET /Accounts/{SID}.json`).
   It does not check that the sender belongs to the account; send a test text.
   API keys (`SK…`) are not supported, because Twilio signs webhooks with the
   auth token.

If the auth token is changed in Twilio, enter the new one at once: until then
sends are refused and webhooks are rejected.

### STOP and START

Twilio itself answers STOP, START and HELP and blocks texts to people who
replied STOP. OpenJim is told as well, but must not send its own confirmation or
the member gets two. With Advanced Opt-Out on a messaging service, a gym can
choose its own keywords; the adapter then uses Twilio's `OptOutType`.

## What happens to a text

Twilio has no idempotency key for messages (`idempotentSends: false`), so a
repeated request is a second text. The adapter never retries and never follows
redirects.

| Twilio's answer | Result |
| --- | --- |
| 2xx with a message SID | `accepted` |
| 4xx | `rejected`; Twilio refused it, nothing was sent |
| No connection made (refused, unknown host, connect timeout) | `rejected`, `unavailable`, retryable |
| 5xx, 408, redirect, unreadable success | **thrown**: a gateway may fail after the message was queued |
| Timeout or connection lost once connected | **thrown** |

| Codes on sending | Reason | Retry? |
| --- | --- | --- |
| 21211, 21614, 21635 | `invalid_recipient` | no |
| 21610 | `recipient_suppressed` | no |
| 21212, 21408, 21603, 21606, 21608, 21612, 21659, 21660, 21701, 21703–21705, 30032, 30034 | `sender_not_ready` | no |
| 21602, 21617, 30004, 30007 | `content_rejected` | no |
| 20003, 20005, 20008, 30002, other 401, 403 or 404 | `unauthorized` | no |
| 14107, 20429, 21611, 30001, 63038, other 429 | `rate_limited` | yes |
| anything else | `unknown` | no |

| Delivery report | Event |
| --- | --- |
| `delivered`, `read` | `delivered` |
| `undelivered` or `failed` with 21211, 21614, 21635 or 30006 | `bounced`, permanent |
| the same with 30005 | `bounced`, not permanent: carriers also report it for phones that are merely off |
| any other `undelivered` or `failed`, such as 30003 (phone off) or 21610 (opted out) | `failed` |
| `canceled` | `failed` |
| `accepted`, `scheduled`, `queued`, `sending`, `sent` | none |

Some carriers never confirm delivery, so a text can stay at "sent" for good.

## Not supported yet

- API keys, and webhooks signed with a Twilio shared key (HMAC-SHA256)
- Pictures (MMS); an incoming picture arrives as its text and the number of pictures
- Short codes and names as a sender, except inside a messaging service
- Twilio regions other than the default

## Checklist with a real account

Error codes, webhook fields and Console menu names come from memory or from
search results, not from the SDK. Correct them here if they differ.

Connecting
- [ ] Correct credentials pass; a wrong token, an unknown account SID, test
      credentials and a suspended account each give the intended message.

Sending
- [ ] A text from a number arrives, and one through a messaging service.
- [ ] A landline, a malformed number (`+15005550001` with test credentials gives
      21211), a country that is not enabled, and a sender from another account
      each give the reason in the table.
- [ ] After replying STOP, a send gives `recipient_suppressed`. Check whether a
      messaging service instead accepts it and reports 21610 later.
- [ ] An unregistered US number reports 30034.

Webhooks
- [ ] A delivery report verifies, and carries both the message SID and our
      `messageId`.
- [ ] Reports verify through the production proxy.
- [ ] A reply verifies on the number's address and on the service's address.
- [ ] STOP, START and HELP arrive with the right keyword, and the member gets
      exactly one answer.
- [ ] With Advanced Opt-Out, a custom keyword arrives with `OptOutType`.
- [ ] A phone that is switched off: note which status and code arrive, and when.
- [ ] Twilio's debugger shows no warnings about our answers.

## Development

```sh
npx vitest run
npx tsc -p tsconfig.json --noEmit
pnpm build
```
