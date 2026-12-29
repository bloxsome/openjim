# @openjim/payments-square

Square adapter for two of OpenJim's ports: `PaymentProvider` (cards) and
`CommerceProvider` (products and stock of Square's register). They share a
package because they share the account: one set of keys, one HTTP client, one
webhook address and signature. A gym can use either without the other.

OpenJim owns subscriptions, invoices, renewals and retries. This adapter only
asks Square to store cards and move money, and to read and write its catalogue
and stock. It uses Customers, Cards, Payments, Refunds, Locations, payment links,
Catalog and Inventory over plain HTTPS, and never Square Subscriptions or
Invoices.

Each gym connects **its own Square account** by entering its own credentials.

## Status

**This adapter has not been run against Square itself, neither live nor in the
sandbox.** Its tests use an in-memory stand-in (`src/testing/fakeSquare.ts`)
written from the types and comments in Square's `square` npm package 47.0.0 (API
version 2026-12-16). They show that the adapter sends what it is meant to send
and handles the answers that were modelled, not that Square agrees. Work through
the [sandbox checklist](#manual-sandbox-checklist) before relying on it.

## Connecting a gym's Square account

You need a Square account in the gym's currency, with a location that can take
card payments. Names of pages in Square's Developer Console may have changed.

1. **Create an application** in the Square Developer Console. Its Credentials
   page has a Sandbox and a Production tab. Start with Sandbox.
2. **Copy the application ID and the access token**, both from the same tab, and
   the **location ID** from the Locations page.
3. **Add a webhook subscription** with the address shown in OpenJim under
   Settings → Payment provider when you choose Square. It is specific to the gym.
   Subscribe to:

   | Square event | Becomes |
   | --- | --- |
   | `payment.created`, `payment.updated` | `payment.succeeded` or `payment.failed`, once final |
   | `refund.created`, `refund.updated` | `refund.updated`, once final |
   | `dispute.created` | `dispute.opened` |
   | `dispute.state.updated` | `dispute.closed` (won, lost or accepted) |
   | `card.updated`, `card.automatically_updated` | `method.updated` |
   | `card.disabled` | `method.removed` |
   | `catalog.version.updated` | `catalogue.changed` |
   | `inventory.count.updated` | `stock.changed` |

   The last two are only needed to keep products and stock alike.

   Other events are acknowledged and ignored.
4. **Enter everything in OpenJim**, with the subscription's signature key.
   OpenJim reads the account's locations once to prove that the token works, and
   refuses a location that is closed, cannot take cards, or is paid in another
   currency than the gym's prices. The signature key cannot be checked until the
   first event arrives.

The application ID decides the environment: `sandbox-sq0idb-…` is the sandbox,
`sq0idp-…` is live. To go live, repeat all four steps with the Production tab.
Cards stored in the sandbox do not exist in the live account.

Square signs the webhook address together with the body. The server's
`PUBLIC_API_URL` must therefore be exactly what was registered: after changing it,
change the address at Square too.

## What each operation does

| Port method | Square call | Notes |
| --- | --- | --- |
| `createCustomer` | `POST /v2/customers` | The idempotency key is a hash of everything sent, so an identical retry returns the same customer. |
| `beginMethodSetup` | none | Returns the application ID, location ID and the person's name and email for Square's card fields (Web Payments SDK). |
| `completeMethodSetup` | `POST /v2/cards` | Stores the one-time token those fields return. The idempotency key is a hash of customer and token. |
| `listMethods` | `GET /v2/cards` | All pages, enabled cards only. |
| `detachMethod` | `POST /v2/cards/:id/disable` | Square never deletes a card. Unknown or already disabled counts as done. |
| `charge` | `POST /v2/payments` | See below. |
| `refund` | `POST /v2/refunds` | Square always wants an amount, so a refund without one first reads what is left of the payment. |
| `chargeState`, `refundState` | `GET /v2/payments/:id`, `GET /v2/refunds/:id` | Asked about what is still pending after a day, in case its webhook was lost. |
| `createCheckout` | `POST /v2/online-checkout/payment-links` | Square's page has no way to give up, so `cancelUrl` is not used. |
| `parseWebhook` | none | Verifies `x-square-hmacsha256-signature` over the address and the raw body. |

### Charges

Every charge names the location, is captured at once, and says whether the
person is there (`customer_details.customer_initiated`). OpenJim's payment id is
sent as `reference_id`, which Square returns in events, so an event that arrives
before the answer still finds its payment.

| Square answer | Result |
| --- | --- |
| `COMPLETED` | `succeeded` |
| `APPROVED`, `PENDING` | `pending`; the outcome arrives by webhook |
| `FAILED`, `CANCELED`, or a `PAYMENT_METHOD_ERROR` | `failed` with a mapped reason |
| Unknown or disabled card, unknown customer | `failed`, `invalid_method`, not retryable |
| Amount or currency refused | `failed`, `unknown`, not retryable |
| `IDEMPOTENCY_KEY_REUSED` | The earlier payment is looked up by `reference_id` and its result returned; if it is not found, thrown |
| Network error, rate limit, 5xx, refused token, any other invalid request | **thrown**; retry with the same idempotency key |

Lost connections, rate limits and 5xx answers are tried twice more with the same
key first. Keys longer than Square's 45 characters are hashed.

How long Square remembers a key is not documented. A charge first sent more
than 12 hours ago is therefore looked for by `reference_id` before it is sent
again. Refunds carry no reference of ours, so a repeated refund still relies on
its key alone.

Decline reasons (`src/declines.ts`):

| Square code | Reason | Retry the same card? |
| --- | --- | --- |
| `INSUFFICIENT_FUNDS` | `insufficient_funds` | yes |
| `CARD_EXPIRED`, `EXPIRATION_FAILURE`, `INVALID_EXPIRATION`, … | `expired_method` | no |
| `CARD_DECLINED_VERIFICATION_REQUIRED` | `authentication_required` | no |
| `INVALID_CARD`, `CVV_FAILURE`, `PAN_FAILURE`, `INVALID_ACCOUNT`, `CARD_NOT_SUPPORTED`, … | `invalid_method` | no |
| `GENERIC_DECLINE`, `CARD_DECLINED`, `TRANSACTION_LIMIT` | `card_declined` | yes |
| `CARD_DECLINED_CALL_ISSUER`, `VOICE_FAILURE`, `CARDHOLDER_INSUFFICIENT_PERMISSIONS` | `card_declined` | no |
| any other `PAYMENT_METHOD_ERROR` | `unknown` | no |

### Webhooks

Square's signature carries no time, so an old delivery cannot be told from a new
one. The adapter reports final states only, and the billing module applies each
once, so repeats and events out of order change nothing.

### Products and stock

| Port method | Square call | Notes |
| --- | --- | --- |
| `readAccount` | `GET /v2/locations` | The merchant id tells one account from another. |
| `listItems` | `GET /v2/catalog/list?types=ITEM` | All pages. Services, tickets, gift cards and the like are left out. |
| `findDeleted` | `POST /v2/catalog/batch-retrieve` | With `include_deleted_objects`. |
| `saveItem` | `GET` then `POST /v2/catalog/object` | A write replaces the whole object, so what Square has is read first and sent back with only OpenJim's part changed. A change made meanwhile is refused by version, read again and tried up to three times. The variant's id is kept in `user_data`. |
| `readStock` | `POST /v2/inventory/counts/batch-retrieve` | State `IN_STOCK` only. |
| `listSales` | `POST /v2/inventory/changes/batch-retrieve` | Adjustments between `IN_STOCK` and the sold and returned states, without those OpenJim made (`reference_id` starts with `oj-`). |
| `changeStock` | `POST /v2/inventory/changes/batch-create` | An adjustment, never a physical count. One first sent more than 12 hours ago is looked for by `reference_id` before it is sent again. |

An item OpenJim retires is taken off sale at the linked locations and stays in
Square. OpenJim never deletes one.

### Money and currencies

Both sides count in the currency's smallest unit. A Square location takes one
currency; `capabilities().currencies` is that one, and a charge in another fails.
First the payments of all locations are searched for it, in case it was made
before the gym chose this location.

## Not supported

- **Card entry in the mobile app.** Square's in-app form is a native module the
  app does not contain. The app opens the member page of the web app instead.
- **Storing the card at checkout.** `createCheckout` refuses `saveMethod`
  (`savesMethodAtCheckout` is false).
- **Bank debits, Apple Pay, Google Pay, Cash App and gift cards.**
- **In-person payments, surcharges, payout reports and answering disputes.**
- **OAuth.** Each gym pastes its own access token.
- **Taxes, categories, pictures and modifiers** of Square's catalogue. They stay as
  they are on either side.
- **Sales at Square's register as sales in OpenJim.** They change the stock; the
  money and the buyer stay in Square.
- **Items sold by weight, with a price typed in, or with different prices per
  location.** They are reported to staff and left alone.

## Manual sandbox checklist

None of this is verified by the automated tests.

Connecting
- [ ] The Sandbox credentials are accepted; a changed token and a location of
      another account each give the intended message.
- [ ] A Production token with a Sandbox application ID is refused.

Storing a card
- [ ] Square's card fields appear in the web app for a member and for staff.
- [ ] A sandbox test card is stored and listed with brand and last four digits.
- [ ] A test card that Square refuses to store gives "The card was not accepted".
- [ ] Sending the same token twice returns the same card.
- [ ] Removing a card disables it at Square; doing it twice succeeds.

Charging
- [ ] A purchase and a renewal both succeed, at the right location and amount.
- [ ] Declines answer with the codes in the table above, and with a payment.
- [ ] Charging a disabled card: note status, code and `field`. The adapter relies
      on `field: source_id` or a card error to call it `invalid_method`.
- [ ] Repeating a charge with the same key returns the same payment, also after
      a decline. The same key with another body gives `IDEMPOTENCY_KEY_REUSED`.
- [ ] In a region with strong customer authentication, a stored card can be
      charged without the person.

Refunding
- [ ] In part, then the rest, then once more, which must fail.
- [ ] A refund that is `PENDING` is settled by webhook.

Webhooks
- [ ] Square's test event and a real payment both verify.
- [ ] Each event in the table arrives in the expected shape. The name
      `dispute.created`, and `data.object.dispute` in both dispute events, could
      not be confirmed from the package.

Products and stock
- [ ] `GET /v2/locations` returns `merchant_id`.
- [ ] A product created by OpenJim appears once in Square, with its price, SKU and
      barcode, on sale only at the linked locations; also when the same request is
      sent twice.
- [ ] Changing it from OpenJim keeps its taxes, categories, pictures and
      modifiers, and prices at locations that are not linked.
- [ ] Retiring it in OpenJim hides it on the register at the linked locations only.
- [ ] A line break in a description survives (it is sent as `<br>` in
      `description_html`).
- [ ] Editing an item in Square while OpenJim writes it: note the status and code.
      The adapter expects 409, `CONFLICT` or `VERSION_MISMATCH`.
- [ ] An item deleted in Square is in the answer of `batch-retrieve` with
      `is_deleted`; one that never existed is left out and does not fail the rest.
- [ ] Duplicating an item in Square: note whether `user_data` is copied.
- [ ] A sale, a refund with restock and an online order each appear as an
      adjustment with the states in `src/commerce.ts`. An order that is reserved
      first and sold later must be counted once.
- [ ] `reference_id` comes back in listed changes. Without it, OpenJim's own sales
      are told apart by `source.application_id` only.
- [ ] Square accepts `IN_STOCK` to `SOLD`, `IN_STOCK` to `WASTE`, `NONE` to
      `IN_STOCK` and `UNLINKED_RETURN` to `IN_STOCK` from an application.
- [ ] A count can go below zero.
- [ ] A physical count typed in on the register: note whether it is listed as an
      adjustment too, and that `calculated_at` moves.
- [ ] How soon after a sale the count and the list of changes both show it. A
      count that shows a sale before the list does is first taken for a
      correction.
- [ ] Both webhook events arrive, and the limits on ids per request (100 are sent).

## Development

```sh
npx vitest run
npx tsc -p tsconfig.json --noEmit
pnpm build
```
