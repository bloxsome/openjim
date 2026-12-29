# @openjim/payments-stripe

Stripe adapter for OpenJim's `PaymentProvider` port.

OpenJim owns subscriptions, invoices, renewals and retries. This adapter only
asks Stripe to store payment methods and move money. It uses Customers,
Checkout Sessions, PaymentMethods, PaymentIntents, Refunds and, for card
readers, Terminal, and never Stripe Billing,
Subscriptions, Invoices, Products or Prices.

Each gym connects **its own Stripe account** by entering its own keys. There is
no platform account and no Stripe Connect in this version.

## Status

The adapter is covered by unit tests that run against an in-memory stand-in for
Stripe (`src/testing/fakeStripe.ts`). Those tests show that the adapter sends
the requests it is meant to send and handles the responses that were modelled.
**They do not show that Stripe accepts those requests.** Nothing here has been
run against a real Stripe account yet: work through the
[test-mode checklist](#manual-test-mode-checklist) before relying on it.

## Using it from the server

```ts
import { StripePaymentProvider } from '@openjim/payments-stripe';

const stripe = new StripePaymentProvider({
  // Decrypt and return what the organization saved, or undefined if it has not connected Stripe.
  credentials: async (orgId) => loadStripeCredentials(orgId), // { secretKey, webhookSecret }
  // maxNetworkRetries: 2,   // default
  // fetch,                  // tests only
});
```

- The resolver is called on every operation, so a rotated key is used from the
  next call on. One Stripe client is kept per secret key.
- When the resolver returns nothing, operations throw
  `Stripe is not connected for this organization`.
- `parseWebhook` needs `request.orgId`, so the server must expose one webhook
  address per organization and pass the unparsed body.
- `stripeMode(secretKey)` returns `'test'`, `'live'` or `undefined` from the key
  prefix, for showing a "test mode" badge.

## Connecting a gym's Stripe account

1. **Create a restricted key.** In the Stripe Dashboard go to Developers → API
   keys → Create restricted key. Give it **Write** on:
   - Customers
   - Checkout Sessions
   - PaymentIntents
   - Refunds
   - PaymentMethods
   - Terminal, only if the gym takes cards on a reader

   Leave everything else at None. A standard secret key (`sk_…`) also works but
   can do far more than OpenJim needs. Never enter the publishable key (`pk_…`).

2. **Add a webhook endpoint.** In Developers → Webhooks, add an endpoint with
   the URL shown in OpenJim's settings (it is specific to the organization). Subscribe it to exactly these events:

   | Stripe event | Becomes |
   | --- | --- |
   | `payment_intent.succeeded` | `payment.succeeded` |
   | `payment_intent.payment_failed` | `payment.failed` |
   | `refund.created`, `refund.updated`, `refund.failed` | `refund.updated` (once succeeded, or failed or canceled, which count the same) |
   | `charge.dispute.created` | `dispute.opened` |
   | `charge.dispute.closed` | `dispute.closed` (won or lost) |
   | `payment_method.updated`, `payment_method.automatically_updated` | `method.updated` |
   | `payment_method.detached` | `method.removed` |

   Every other event is acknowledged and ignored, so subscribing to more is
   harmless but pointless. Do not also subscribe to `charge.refund.updated`: it
   repeats the `refund.*` events.

3. **Enter both values in OpenJim**: the key from step 1 and the endpoint's
   signing secret (`whsec_…`) from step 2. OpenJim checks the key format, makes
   one read-only call (`GET /v1/customers?limit=1`) to prove the key works, and
   stores both encrypted. The signing secret can only be checked for format
   until the first webhook arrives.

4. **For card readers, create a Location** in Stripe under Terminal. Readers are
   then connected in OpenJim under Settings → Card readers, with the code the
   reader shows.

5. **Turn on the payment methods you want** in Stripe under Settings → Payment
   methods. For bank debits, enable the one for your region (ACH Direct Debit,
   SEPA Direct Debit, Bacs Direct Debit or BECS Direct Debit).

Use test-mode keys (`sk_test_…` / `rk_test_…`) and a test-mode webhook endpoint
first. Live and test mode have separate keys and separate signing secrets.

## What each operation does

| Port method | Stripe call | Notes |
| --- | --- | --- |
| `createCustomer` | `POST /v1/customers` | Sends email, name and metadata `openjim_person_id`, `openjim_org_id`. The idempotency key is a hash of organization, person, email and name, so an identical retry returns the same customer. |
| `beginMethodSetup` | `POST /v1/checkout/sessions`, `mode=setup` | Returns `{ provider: 'stripe', data: { url, sessionId } }`. `returnUrl` is required; the person comes back to it with `setup=done` or `setup=canceled` appended. `card` offers cards (Apple Pay and Google Pay appear inside the card form and are saved as cards). `bank_debit` offers `us_bank_account`, `sepa_debit`, `bacs_debit`, `au_becs_debit`; Stripe shows whichever the account is eligible for. `wallet` throws `UnsupportedCapabilityError`. |
| `listMethods` | `GET /v1/customers/:id/payment_methods` | All pages. Cards and bank debits are returned; other types are left out. |
| `detachMethod` | `POST /v1/payment_methods/:id/detach` | A method that is unknown or already detached counts as done. |
| `charge` | `POST /v1/payment_intents` with `confirm=true` | See below. |
| `refund` | `POST /v1/refunds` by PaymentIntent | A partial refund first reads the PaymentIntent to check the currency. Refusals from Stripe (over-refund, already refunded, unknown payment) come back as `{ status: 'failed' }`. |
| `chargeState`, `refundState` | `GET /v1/payment_intents/:id`, `GET /v1/refunds/:id` | Asked about what is still pending after a day, in case its webhook was lost. |
| `createCheckout` | `POST /v1/checkout/sessions`, `mode=payment` | One inline line item named "Payment"; nothing is added to the product catalog. With `saveMethod`, sets `setup_future_usage=off_session` and needs a customer. |
| `listReaders`, `registerReader` | `GET`, `POST /v1/terminal/readers` | A new reader is put at the account's first Terminal location; which OpenJim location it stands at is kept by OpenJim. |
| `beginInPersonPayment` | `POST /v1/payment_intents` with `card_present` | In CAD also `interac_present`. Not confirmed, and not on any reader yet. |
| `presentOnReader` | `POST /v1/terminal/readers/:id/process_payment_intent` | The buyer can cancel on the reader. Offline and busy become `ReaderUnavailableError`. |
| `readerPaymentState` | `GET` the PaymentIntent, then the reader | A decline or a cancellation at the reader cancels the PaymentIntent, so that `failed` is final. |
| `cancelReaderPayment` | `cancel_action` on the reader if it shows this payment, then cancel the PaymentIntent | When the card was faster, the answer is `succeeded`. |
| `parseWebhook` | none | Verifies `Stripe-Signature` over the raw bytes with the organization's signing secret, using the SDK and its default five-minute tolerance. |

### Charges

A charge is one request: a PaymentIntent created and confirmed with the stored
method, `off_session` taken from the input, redirects disabled
(`automatic_payment_methods[allow_redirects]=never`), and OpenJim's idempotency
key sent as Stripe's `Idempotency-Key`.

| Stripe answer | Result |
| --- | --- |
| `succeeded` | `succeeded` |
| `processing` (bank debits) | `pending`; the outcome arrives by webhook |
| `requires_action` | The PaymentIntent is **canceled**, then `failed`, `authentication_required`, not retryable |
| Card error (HTTP 402) | `failed` with the PaymentIntent id when Stripe sends one, a mapped reason, and Stripe's customer-facing message |
| Unknown stored method | `failed`, `invalid_method`, not retryable |
| Amount under or over what Stripe charges, or a currency the method does not take (`amount_too_small`, `amount_too_large`, `payment_method_currency_mismatch`) | `failed`, `amount_refused`, not retryable |
| Network error, rate limit, 5xx, bad key, idempotency misuse, other invalid request | **thrown**; retry with the same idempotency key |

Decline reasons (`src/declines.ts`):

| Stripe `code` / `decline_code` | Reason | Retry the same method? |
| --- | --- | --- |
| `insufficient_funds` | `insufficient_funds` | yes |
| `expired_card`, `expired_payment_method` | `expired_method` | no |
| `authentication_required` | `authentication_required` | no |
| `incorrect_number`, `invalid_number`, `incorrect_cvc`, `invalid_cvc`, `invalid_expiry_*`, `invalid_account`, `account_closed`, `debit_not_authorized`, … | `invalid_method` | no |
| `card_declined` with `generic_decline`, `do_not_honor`, `try_again_later`, `issuer_not_available`, `processing_error`, `reenter_transaction`, `card_velocity_exceeded`, `withdrawal_count_limit_exceeded`, or no decline code | `card_declined` | yes |
| `card_declined` with anything else (`lost_card`, `stolen_card`, `fraudulent`, …) | `card_declined` | no |
| anything else | `unknown` | no |

When Stripe passes on the issuer's `advice_code`, it overrides the table for
`card_declined`: `do_not_try_again` and `confirm_card_data` mean no,
`try_again_later` means yes.

Stripe keeps idempotency keys for a limited time (understood to be about a
day; not confirmed for this API version). The billing
engine should use a new key for each dunning attempt and reuse a key only to
retry the same attempt after an error.

A charge or refund first sent more than 12 hours ago is therefore looked for
before it is sent again: a charge among the customer's PaymentIntents, by the
`paymentId` in its metadata, and a refund among the payment's refunds, by
`openjim_key`.

### Money and currencies

OpenJim's decimals per currency are fixed in `packages/contracts/src/money.ts`.
Where Stripe counts in another unit, `src/units.ts` converts every amount sent
and every amount read back, webhooks included.

| Currency | OpenJim stores | Stripe is sent |
| --- | --- | --- |
| HUF | hundredths: 15,000 Ft is `1500000` | the same. Only payouts must be whole forints |
| ISK, UGX | whole units: 5,000 is `5000` | times 100, always ending in 00: `500000` |
| JPY, KRW, CLP | whole units | the same |
| the others listed | hundredths | the same. For TWD, as for HUF, only payouts must be whole |

Source: Stripe's [Supported currencies](https://docs.stripe.com/currencies)
(two decimals unless listed otherwise, zero-decimal currencies, and special cases
for HUF, ISK, TWD and UGX) and
[Deprecation of fractional ISK charges and refunds](https://support.stripe.com/questions/deprecation-of-fractional-isk-charges-and-refunds),
read through a search engine in December 2026, not on the pages themselves.

`capabilities().currencies` is a fixed list of widely supported currencies. It
is not read from the account, so a gym may see a currency its account cannot
actually charge. A gym cannot connect Stripe or make a plan in a currency that is
not listed. One that did so before there was a list goes on being charged, except
in the currencies of `UNSURE`: those with three decimals (BHD, JOD, KWD, LYD, OMR,
TND), whose unit at Stripe could not be confirmed, and those OpenJim stores
without decimals and Stripe is understood to count in hundredths, such as IDR and
COP. Before a charge in one of these is refused, Stripe is asked whether it was
made earlier. To add a currency, confirm its unit first, and add it to
`STRIPE_UNITS` if it is not OpenJim's.

A payment in ISK or UGX made before the conversion existed was charged at a
hundredth of its price. Refund it in the Stripe Dashboard.

## Not supported yet

- **Stripe Connect.** No platform account, no application fees, no onboarding
  flow. Each gym pastes its own keys.
- **Tap to Pay, and readers that connect over Bluetooth.** They need Stripe's
  mobile SDK. Only readers that Stripe's API can drive work.
- **Wallets as their own kind.** Apple Pay and Google Pay work inside the card
  form and are stored as cards. PayPal, Link and similar are not offered when
  saving a method and are not listed.
- **Canadian pre-authorized debit (`acss_debit`) setup.** It needs mandate
  terms and a currency up front. Existing ones are listed and can be charged.
- **Dispute evidence.** Disputes are reported (`dispute.opened`,
  `dispute.closed`) but must be answered in the Stripe Dashboard.
- **Payout reporting.**
- **Surcharges** as a separate line; the charged amount is the whole amount.

## Manual test-mode checklist

None of this is verified by the automated tests. Use a Stripe test-mode account.
The test card numbers below were written from memory of Stripe's testing page;
check them against the current page before concluding that a mapping is wrong.

Connecting
- [ ] A restricted key with exactly the five Write permissions above passes
      `verifyCredentials` and can perform every step below. Note any step that
      returns a permission error; the list of permissions then needs another entry.
- [ ] A deleted key, and a key with Customers set to None, each produce the
      intended message.
- [ ] The account's default API version does not matter: requests are pinned to
      the SDK's version (`2026-12-16.endive`).

Saving a method
- [ ] `beginMethodSetup('card')`: Stripe accepts `mode=setup` with
      `allowed_payment_method_types[0]=card` and **no** `currency`; the hosted
      page opens, and test card `4242 4242 4242 4242` returns to
      `…?setup=done`. Cancel returns to `…?setup=canceled`.
- [ ] `beginMethodSetup('bank_debit')`: Stripe accepts a list containing types
      the account is not eligible for and shows only the eligible ones. If it
      rejects the request instead, the list has to be narrowed per account.
- [ ] The same when no bank debit is enabled at all: note the error the member
      would see.
- [ ] The saved method appears in `listMethods` with the right brand, last four
      digits and expiry, for a card and for a bank debit.
- [ ] A card saved through Apple Pay or Google Pay is listed as a card.
- [ ] `detachMethod` removes it; calling it again succeeds.

Charging
- [ ] Off-session charge of a saved card succeeds with
      `automatic_payment_methods[allow_redirects]=never` and no `return_url`.
- [ ] Off-session charge of a saved bank debit is accepted without passing a
      mandate id, and returns `processing`.
- [ ] Repeating a charge with the same idempotency key returns the same
      PaymentIntent and charges once.
- [ ] Test cards for each decline produce the expected reason:
      `4000 0000 0000 9995` insufficient funds, `4000 0000 0000 0069` expired,
      `4000 0000 0000 0002` generic decline, `4000 0000 0000 9987` lost card,
      `4000 0000 0000 0127` incorrect CVC.
- [ ] `4000 0027 6000 3184` (always authenticate), charged **off-session**:
      Stripe answers with a 402 `authentication_required` error carrying the
      PaymentIntent, and the result is `failed` / `authentication_required`.
- [ ] The same card charged **on-session** (`offSession: false`): Stripe returns
      `requires_action`, the adapter cancels the PaymentIntent, and it shows as
      canceled in the Dashboard.
- [ ] Charging a method id that was detached returns `resource_missing` with
      `param=payment_method` (the adapter relies on both fields).
- [ ] A charge of 10 cents returns `amount_too_small` and leaves no payment behind.
- [ ] The decline message returned is the customer-facing sentence, with no
      request id in front.

Refunding
- [ ] Full refund, partial refund, then a refund with no amount refunds exactly
      the remainder.
- [ ] Refunding more than remains, and refunding again after a full refund,
      return an invalid-request error (HTTP 400) and so a `failed` result.
- [ ] Refunding a bank debit returns `pending` and later a `refund.updated` event.

Checkout
- [ ] `createCheckout` opens a payment page for the amount, in the right currency.
- [ ] The Dashboard shows a charge of `1500000` HUF as 15,000.00 Ft, and one of
      `5000` ISK as 5,000 kr.
- [ ] With `saveMethod`, the method used is attached to the customer and can be
      charged off-session afterwards.
- [ ] The resulting `payment_intent.succeeded` event carries the metadata.

Card readers (a simulated reader has the registration code `simulated-wpe`, from memory)
- [ ] With Write on Terminal added, the restricted key can list and register
      readers; without it, registering says which permission is missing.
- [ ] Without a Terminal location, registering says to create one.
- [ ] A payment shows on the reader, and a card held to it ends as `succeeded`.
- [ ] A declined card, a cancellation on the reader and a cancellation at the till
      each end as `failed`, with the PaymentIntent canceled in the Dashboard.
- [ ] Canceling while the card is being read ends as `succeeded` or `failed`,
      never as both.
- [ ] A reader that is off, and one that is busy, give the intended messages.
- [ ] In CAD, an Interac card is accepted and can be refunded without the card.

Webhooks
- [ ] A real delivery to the organization's address verifies with the
      endpoint's signing secret. (The server must hand over the body unparsed.)
- [ ] Each subscribed event arrives in the expected shape: trigger a successful
      payment, a failed one, a refund, a dispute (card `4000 0000 0000 0259`),
      a dispute closure, and a method detach.
- [ ] `refund.created` for a card refund: check whether it already has status
      `succeeded`, and whether `refund.updated` follows. Either way the billing
      module must tolerate the same refund being reported twice.
- [ ] Events from payments made outside OpenJim on the same Stripe account
      arrive too. Confirm the billing module ignores payment ids it does not know.
- [ ] A replayed delivery older than five minutes is rejected.

## Development

```sh
npx vitest run
npx tsc -p tsconfig.json --noEmit
pnpm build
```

The kit's shared contract suite runs in `src/contract.test.ts` against the
in-memory Stripe. To run it against a sandbox instead, supply a harness whose
`attachSucceedingMethod` / `attachDecliningMethod` attach Stripe's test payment
methods (`pm_card_visa`, `pm_card_chargeDeclined`) to the customer; that needs a
call the adapter itself does not make (`POST /v1/payment_methods/:id/attach`).
