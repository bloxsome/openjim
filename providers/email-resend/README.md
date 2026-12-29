# @openjim/email-resend

Resend adapter for OpenJim's `EmailProvider` port.

OpenJim owns templates, consent, suppression, quiet hours, retries and the
message log. This adapter hands one finished email at a time to Resend
(`POST /emails`), translates Resend's delivery webhooks, and fetches the text of
email that comes in (`GET /emails/receiving/{id}`). It calls the REST
API with `fetch`; the official SDK is not a dependency. Its published types
were read to check request and event shapes.

## Status

The tests run against an in-memory stand-in for Resend
(`src/testing/fakeResend.ts`). They show that the adapter sends what it is meant
to send and handles the answers that were modelled. **They do not show that
Resend accepts those requests.** Nothing here has been run against a real
account yet: work through the [checklist](#checklist-against-a-real-account)
before relying on it.

## Using it from the server

```ts
import { ResendEmailProvider } from '@openjim/email-resend';

const resend = new ResendEmailProvider({
  // orgId is null for the installation's own sender. Return undefined when Resend is not connected.
  credentials: async (orgId) => loadResendCredentials(orgId), // { apiKey, webhookSecret }
  // timeoutMs: 15_000,   // default
  // fetch, baseUrl,      // tests only
});
```

- The resolver is called on every operation, so a rotated key is used from the
  next call on.
- `parseWebhook` picks the signing secret by `request.orgId`, so each
  organization needs its own webhook address, plus one for the installation.
  Pass the unparsed body.

## Connecting a gym's Resend account

1. **Verify the sending domain.** In Resend, open Domains, add the domain the
   gym sends from (a subdomain such as `mail.yourgym.com` keeps its reputation
   separate), and add the DNS records shown there. Wait until the domain is
   listed as verified. The sender address in OpenJim must be on this domain.
2. **Create an API key.** Open API Keys and create one with "Sending access",
   limited to that domain if you like. To have answers come into OpenJim's inbox
   it must be "Full access" instead: a sending-only key may not read received
   email, and the inbox then shows that an answer came but not what it says.
3. **Add the webhook.** Open Webhooks and add the address shown in OpenJim's
   settings (it is specific to the organization). Subscribe it to:

   | Resend event | Becomes |
   | --- | --- |
   | `email.delivered` | `delivered` |
   | `email.bounced` | `bounced`; permanent only when Resend's bounce type is `Permanent` |
   | `email.suppressed` | `bounced`, permanent: Resend no longer sends to this address |
   | `email.complained` | `complained` |
   | `email.failed` | `failed` |
   | `email.received` | an email that came in; only needed for the inbox |

   Every other event is acknowledged and ignored.
4. **Enter both values in OpenJim**: the API key (`re_…`) and the webhook's
   signing secret (`whsec_…`). OpenJim checks their format and makes one read
   call (`GET /domains`). A sending-only key may not read; Resend's answer
   saying so counts as proof that the key works. The signing secret can only be
   checked for format until the first webhook arrives.
5. **For answers in the inbox**, turn on receiving in Resend for a subdomain used
   for nothing else, such as `replies.yourgym.com`, and add the MX record shown
   there. Mail to the whole subdomain then goes to Resend, so never use the domain
   the gym reads its own email at. Enter the subdomain in OpenJim's settings.

## Email that comes in

The webhook says only who wrote to whom. The adapter asks Resend for the text, takes
the plain part, or the words of the HTML part when there is no other, and never
passes on HTML. Files are counted, not fetched. An answer that a program sent
(`Auto-Submitted`, `Precedence` and similar headers) is marked as such.
A key that may not read, or an email Resend no longer has, is reported as a text that
cannot be read. Any other failure is thrown, so that Resend delivers the webhook again.

## How a send is reported

The message id is sent as `Idempotency-Key` and as the tag
`openjim_message_id`, which Resend repeats in webhooks. An id that is not a
valid tag value (letters, digits, `_`, `-`, at most 256) is left out of the tags.

| Resend answer | Result |
| --- | --- |
| 2xx with an id | `accepted` |
| Wrong, suspended or restricted key; any 401 | `unauthorized` |
| Any 429, daily or monthly quota | `rate_limited`, retryable |
| 5xx | `unavailable`, retryable |
| Any other 403 (unverified domain, testing domain), `invalid_from_address`, `validation_error` about `from` | `sender_not_ready` |
| `validation_error` about `to` | `invalid_recipient` |
| Other 400, 413, 422, 451 | `content_rejected` |
| 409 `invalid_idempotent_request`: this id was already used for different content | `unknown`, not retryable. The earlier version may have been delivered. |
| 409 `concurrent_idempotent_requests`: an earlier attempt is still running | **thrown**; repeating returns that attempt's result |
| Timeout, connection failure, 2xx without an id | **thrown**; repeat with the same message id |

Resend is understood to remember idempotency keys for 24 hours. **A repeat after
that is delivered as a new message**, so stop retrying an unknown outcome before then,
and store the rendered message so that a repeat is identical.

Line breaks and control characters in names, subjects and header values become
a space. Addresses containing spaces, commas, brackets or quotes are refused
before Resend is called.

## Checklist against a real account

Confirmed from the SDK's types and code (6.51.2): the address, field names,
`Authorization` and `Idempotency-Key` headers, error names, event names and
payload shapes, tags arriving as an object in webhooks, and the signature
algorithm, and the event and address for received email. The rest was written from memory.

- [ ] A full-access and a sending-only key both pass `verifyCredentials`; the
      latter is answered with the name `restricted_api_key`. A deleted key gives
      "did not accept this API key".
- [ ] A plain send arrives with sender name, reply-to, text, HTML, a
      `List-Unsubscribe` header and a readable PDF attachment.
- [ ] A display name with quotes, a backslash, a comma and non-Latin letters is
      accepted and shown correctly.
- [ ] Repeating a send with the same message id returns the same email id and
      delivers once. Changing the subject gives 409 `invalid_idempotent_request`.
      Also check whether a request that was refused uses up its key.
- [ ] Sending from an unverified domain, and from `onboarding@resend.dev` to
      someone else, gives 403 and so `sender_not_ready`.
- [ ] An invalid recipient gives `validation_error` with `` `to` `` in the
      message: the adapter relies on that wording.
- [ ] Note the status and name returned when a quota is reached, and what
      `email_above_quota` means (treated as a quota).
- [ ] A webhook verifies with its signing secret and arrives with `svix-id`,
      `svix-timestamp` and `svix-signature` headers. The SDK's types do not name them.
- [ ] `delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev` and
      `suppressed@resend.dev` each produce the expected event, with the
      `openjim_message_id` tag. Note the exact spelling of `bounce.type`.
- [ ] An answer to an email staff sent arrives as `email.received`, with the
      address it was sent to in `to` or `received_for`, and its text can be read
      with a full-access key. With a sending-only key it is refused as
      `restricted_api_key`. An out-of-office answer is marked as automatic.

## Development

```sh
npx vitest run
npx tsc -p tsconfig.json --noEmit
pnpm build
```
