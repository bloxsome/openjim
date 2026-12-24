# Competitor feature profile: PushPress and Wodify

Feature baseline for OpenJim, an open-source gym management platform. Verified against the live vendor sites on 2026-12-23.

## How to read this

**Method.** 33 PushPress pages and 19 Wodify pages were fetched directly (product, feature, pricing, integration and comparison pages), plus the Wodify API reference at `docs.wodify.com`. Everything is the vendors' own published copy; no product was used hands-on. Performance statistics from the vendors are omitted.

**Confidence tags**

| Tag | Meaning |
| --- | --- |
| **V** | Read on the vendor's live site or API reference on 2026-12-23 |
| **S** | From search results over vendor help-center articles or third parties; not re-read live |
| **C** | A claim one vendor makes about the other |
| **—** | Not stated on any page read. Not evidence the feature is absent |

**Known limits.** The plan-comparison tables on both pricing pages lost their checkmarks in text extraction. Wodify's dashes survived, so its Essentials exclusions are readable; PushPress per-tier gating comes from its individual feature pages instead. The PushPress developer portal is a client-rendered app and was not readable.

## 1. Product structure and pricing

### PushPress

| Product | Price (USD/month) | Card rate | ACH rate | Conf. |
| --- | --- | --- | --- | --- |
| Core Free | $0 | 4.99% + $0.30 | 2.89% + $0.30 | V |
| Core Pro | $159 | 2.89% + $0.30 | 0.79% + $0.30 | V |
| Core Max | $229 | 2.75% + $0.30 | 0.79% + $0.30 | V |
| Train (add-on) | $79 | | | V |
| Grow (add-on) | $329 | | | V |
| Branded App (add-on) | $97, plus the gym's own Apple Developer account ($99/year) | | | V |
| Full stack | about $559 | | | V |

- Unlimited members, leads, admins and staff on every tier, with no per-user fee (V).
- Month-to-month, no setup fee, free data migration (V).
- Prices are USD; international pricing is by sales contact. International gyms on Free pay 1.29% on top of Stripe's base rate (V).
- The only differences between Pro and Max stated anywhere are the card rate and positioning for larger gyms (V).
- One page lists ACH as a "1% fee" and one says ACH is Pro and Max only; the pricing page gives the rates above (V, inconsistent).

**Stated tier gating (V)**

| Tier | Features |
| --- | --- |
| Free | Class scheduling, appointments, recurring billing, failed-payment retries, kiosk check-in, Member App, Staff App, Tap to Pay, Train Lite (basic workout programming), unlimited email, AI support |
| Pro and Max | AI Assistant, Member Intel, Committed Club, Rank Tracking, Rank Request, priority booking, dashboards and marketing tools, door-access setup by PushPress |
| Add-on | Full Train, Grow (includes GymHappy and the managed website), Branded App |

### Wodify

| Plan | Price | Conf. |
| --- | --- | --- |
| Essentials | No price on the pricing page. Another Wodify page says "starts at $99 per month per location"; PushPress reports a $199 list price with $100 off for booking a demo, which matches the pricing page's "Save $100 every month" badge | V / C |
| Accelerate | Not published | V |
| Ultimate | Not published | V |
| Branded App (add-on) | $79/month, plus the gym's own Apple Developer account ($99/year) | V |

- Processing: cards "as low as 2.7% + 30¢", ACH "as low as 1.5% + 30¢", varying by plan and country; lowest rates on Ultimate. No monthly processing, setup or PCI fees (V).
- Onboarding fee charged, amount not published. Month-to-month, no long-term contract (V).
- Priced per location (V).

**Plan gating read from the pricing table (V)**

| Capability | Essentials | Accelerate | Ultimate |
| --- | --- | --- | --- |
| Scheduling, billing, waivers and contracts, POS, online sales, inbox, texting, in-app messaging, waitlists, announcements, pre-built reports, payroll calculator, Ask Wodify AI | Yes | Yes | Yes |
| Active workflow automations | 2 | 15 | Unlimited |
| Lead management and conversion board, lead nurture automations | No | Yes | Yes |
| Belt and progression tracking | No | Yes | Yes |
| Family groups and shared payments | No | Yes | Yes |
| On-demand media library | No | Yes | Yes |
| At-risk client identification, insights dashboards, custom report builder | No | Yes | Yes |
| API access, MCP access | No | Yes | Yes |
| Performance Tracking, Custom Website, Unlimited Automations | Add-on | Add-on | Included |
| 1-day payouts | No | No | Yes |
| Branded App, 24/7 Access, Workout Marketplace, Heart Rate Tracking | Add-on | Add-on | Add-on |

SMS is available only in the US and Canada, with possible usage fees. Ask Wodify has monthly credits that vary by plan (V).

## 2. Feature inventory by domain

### 2.1 Memberships, plans and billing

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Plan types | Recurring, class packs / punch cards, drop-ins, trials, training packages (V) | Unlimited, limited, punch packs, drop-ins, for classes and appointments; trials and intro offers (V) |
| Hybrid plans | One plan mixes appointment credits with unlimited classes or open gym; credits granted each billing cycle (V) | Attendance types and limits per membership (V, API) |
| Commitment terms | Pricing tiers on one plan: monthly, 6-month, annual (V) | Commitment time units; auto-renew stop and resume (V, API) |
| Proration and billing day | Member picks a start date, first charge prorated, gym-wide billing day; credits prorated and rounded up (V) | Billing day per membership (V, API) |
| Plan switch | Upgrade or downgrade between recurring plans, immediately with proration or at next cycle; staff only; keeps discounts and history (V) | Adjust plans (V) |
| Purchase limits | Per-plan cap on purchases per person, tracked by email (V) | — |
| Guided setup | Plan templates with recommended pricing by gym type and location (V) | Wodify builds templates during onboarding (V) |
| Holds | Member can freeze or cancel in the app (V); hold-fee plans (S) | Holds with reasons, hold billing type and hold fees (V, API); PushPress says members must contact the gym (C) |
| Cancellation | Pending-cancellation state (V) | Scheduled deactivation, deactivation reasons and fees (V, API) |
| Family accounts | Family memberships; member adds family in the app; parent linked to child accounts (V) | Family groups, shared payments, guardian account, dependents; Accelerate and up (V) |
| Discounts | On plans and at product checkout (V) | Per-membership discounts (V, API) |
| Promo codes | — | Promo codes; limited-time or limited-quantity promos shared by QR code (V) |
| Failed payments | Automatic dunning retries, on Free too; members update their own card or bank account; overdue shown as a daily priority (V). Retry schedule not stated | Auto Bill retries with separate retry limits for cards and bank accounts; Billing Results email; members pay overdue invoices online (V) |
| No-show and late-cancel fees | Chargeable, including in bulk through the AI Assistant (V) | — |
| Tax | Shown in checkout totals (V) | Tax rates per location (V, API) |
| Surcharging | Flex Fees: gym-set surcharge up to 10%, itemized, applies to every transaction of a payment type (V) | Toggle to pass processing fees to clients on memberships, invoices, drop-ins and POS (V) |

### 2.2 Payments and point of sale

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Processor | Stripe only. Each gym holds its own Stripe account; card tokens are portable (V) | Stripe only ("exclusive platform of Wodify Payments") (V). PushPress says gyms are sub-accounts under Wodify's Stripe (C) |
| Methods | Cards, debit, ACH, mobile wallets, local bank debits for international members (V) | Cards, ACH, Stripe Link; HSA/FSA through TrueMed (V) |
| In-person | Tap to Pay on NFC iPhone (XR or newer) or Android; Stripe Terminal reader otherwise; cards can be saved for recurring billing (V) | In-person POS (V); reader hardware not stated |
| Checkout surfaces | One unified payment page across all apps; guest checkout; QR handoff to the member's phone (V) | Online sales pages; drop-in QR that takes waiver, payment and check-in on the visitor's phone (V) |
| Retail | Product sales, discounts, charge to profile, pre-orders, self-checkout in kiosk (V) | In person or in app; add to next invoice; pre-orders; "track inventory" (V) |
| Inventory | — | Stated, no detail (V) |
| Payouts | — | 2–3 business days standard; 1 day on Ultimate; instant payouts in the US for a 1.75% fee (V) |
| Disputes | Chargeback protection through Stripe (V) | Chargeback evidence workflow (V) |
| Accounting | "Accounting systems", none named (V) | QuickBooks Online and Desktop; revenue categories map to chart of accounts (V) |
| Financing | — | Wodify Capital, via Stripe Capital (V) |
| Countries | "46 countries" as a statistic; no list (V) | Not listed; payouts are country-specific (V) |

### 2.3 Scheduling, check-in and access

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Classes | Recurring templates, capacity, coach assignment and substitution, double-booking prevention (V) | Recurring classes, drag-and-drop scheduling, rooms and layouts, spot booking (V) |
| Waitlists | Automatic promotion and notification (V) | Automatic (V) |
| Priority booking | Early booking window for chosen plans; Pro and up (V) | Not supported (C) |
| Appointments | Member self-booking; weekly and monthly recurring appointments; credits optional (V) | Services, availability slots, staff preference (V) |
| Events | Free or paid events with registration and waivers; invite-only events (V) | Events and seminars with landing pages, as an add-on (V) |
| Reminders | Push reminder before class (V) | Trial and appointment reminders (V) |
| Check-in | Member app, kiosk tablet, staff single or bulk check-in (V) | Kiosk+ tap or scan, in-app barcode (beta), mobile check-in, drop-in QR (V) |
| Membership enforcement | Access revoked on pause, cancel or failed payment (V) | Kiosk shows only active members; past-due blocked (V) |
| Marketplace bookings | — | ClassPass and Wellhub (V) |
| Door access | Kisi (self-serve) and HybridAF integrations; per-plan 24-hour access setting (V) | Native 24/7 Access add-on: app unlock, rules by membership, time, role and zone, guest PINs, entry logs; locks from 33lock, Schlage, Yale, Lockly; HybridAF also supported (V) |

### 2.4 Waivers and documents

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Waivers | Signed at signup online, in person or inline at the kiosk; no separate e-signature tool (V) | Digital waivers with question-and-answer fields (V) |
| Contracts | Any member agreement as a digital document (V) | Contract templates (V) |
| Custom fields | Member profiles with custom fields (V) | Free-form and multiple-choice custom fields (V, API) |
| Staff documents | — | SOPs and documents viewable in the app (V) |

### 2.5 CRM, marketing and communications

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Where it lives | Grow add-on; unlimited leads stored in Core on every tier (V) | Accelerate and up (V) |
| Lead capture | Website forms, Facebook lead ads, Instagram, walk-ins (V) | Site and embeddable forms, Meta lead ads, Typeform, trial booking pages (V) |
| Pipeline | Stages, lead-source conversion reporting (V) | Customizable board: stages, card fields, notes, owners, tags; drop-ins tracked separately from leads (V) |
| Automations | Instant form reply, no-show and gone-quiet follow-up, trial-to-member, reactivation, reminders (V) | Pre-built and custom workflows; actions include email, SMS, staff tasks, Slack posts, printed cards (V) |
| Segmentation | By interests, purchase history, activity (V) | By age, program interest; SMS to a segment (V) |
| Inbox | One inbox for text and email (V) | One inbox for email, SMS and in-app chat, on every plan (V) |
| Channels | SMS, email, WhatsApp, social (V) | Email, SMS (US and Canada), in-app chat, push (V) |
| Email campaigns | Unlimited email on Free (V) | Campaign builder, templates, send from own domain (V) |
| Member chat | Coaches chat with members in Staff Mode (V) | 1:1 and group in-app chat (V) |
| Staff chat | DMs, groups, threads, reactions, read receipts, pins, file sharing (V) | Staff-only community boards (V) |
| Announcements | Class announcements (V) | Recurring announcements in app and on Kiosk+ (V) |
| Community | Gym-private social feed with comments and reactions (V) | Community boards per program or topic, with access control (V) |
| Reviews | GymHappy: post-class feedback, routes high scores to Google reviews and low scores to staff (V) | Google reviews displayed on site (V) |
| Website | Built and managed by PushPress; leads sync to Core (V) | Wodify Sites: built by Wodify from templates, owner-editable, AI writing assistant, blog, synced schedule (V) |
| Tracking pixels | Facebook pixel and Google Analytics on purchase pages (V) | Meta Pixel, Google Analytics (V) |

### 2.6 Retention and engagement

| Capability | PushPress | Wodify |
| --- | --- | --- |
| At-risk detection | Retention signals in Core insights (V) | Retain: model flags at-risk clients, triggers messages and tasks; Accelerate and up (V) |
| Attendance clubs and streaks | Committed Club: monthly check-in goals, multiple clubs by plan, streaks, per-club leaderboard, TV display (V) | Weekly streaks (V) |
| Milestones | Member Intel: AI pre-class briefing with new faces, milestones, birthdays, injury notes (V) | Automatic milestones and badges for members and coaches, custom thresholds and art (V) |
| Challenges | Challenges in Train (V) | Challenges, optionally paid (V) |
| Year in review | — | Yes (V, API) |

### 2.7 Workout programming and performance

| Capability | PushPress (Train) | Wodify (Perform) |
| --- | --- | --- |
| Availability | Train Lite in Core; full Train add-on (V) | Add-on; included in Ultimate (V) |
| Builder | Daily workouts with video, image and text; fixed-start, progressive and open-enrollment programs; 1-to-1 programming (V) | Workouts made of typed components with scalings and result types; schedule and move (V) |
| Unlock rules | Next day unlocks after results are logged (V) | "Secure programming" per program (V); visibility on reservation (S) |
| Logging | Scores, PR detection, benchmark history, CSV import of history (V) | Results by component; coach can enter results; performance history (V) |
| Percentages | Member-side calculator (V) | Target weights auto-calculated per client; inline PR history for coaches (V; conceded by PushPress) |
| Leaderboard | Per class, with likes and comments (V) | Real-time, with likes and comments; shown on TV (V) |
| Habits | Custom daily habits with compliance reporting (V) | — |
| Nutrition | As a habit only (V) | Partner integration only (V) |
| Partner programming | CrossFit Affiliate Programming, Mayhem, HWPO, PRVN, Invictus, Bolder and others (V) | Workout Marketplace add-on with 17 partners, including the same names (V) |
| Media library | Rich media in workouts (V) | On-demand media library; content assignable to classes (V) |
| TV display | Screens App: classes mode and workout mode (V) | Kiosk+ shows workouts, leaderboard, announcements (V) |
| Heart rate | — | Pulse add-on on Myzone hardware: live zones on screen, post-class summaries (V) |
| Belts and ranks | Custom belts, stripes and sub-ranks; criteria by time, attendance or manual milestone; eligibility flags; bulk promotion; audit history; self-reported rank intake form (V) | Progressions with levels and criteria by attendance, time and skill; auto-generated certificates (V) |
| Competitions | Events only (V) | Arena is absent from the current site (V) |

### 2.8 Apps and surfaces

| Surface | PushPress | Wodify |
| --- | --- | --- |
| Admin web | Core dashboard (V) | Admin web (V) |
| Member mobile app | iOS and Android, co-branded, on every tier (V) | One app for clients, coaches and staff on iOS and Android (V) |
| Member web | `train.pushpress.com` for workout history (V) | Client web portal; app usable in a browser (V) |
| Staff mobile | Separate Staff App: check-in, rosters, notes, sales, appointments, chat (V) | Staff features inside the single app (V) |
| Kiosk | Kiosk Mode in the Staff App, PIN-locked: check-in, waivers, product and plan sales (V) | Kiosk+ tablet app (V) |
| TV | Screens App (V) | Kiosk+ (V) |
| Branded app | Own store listing, icon, colors, menu; live in 7–10 business days (V) | Own store listing; control of features, order, labels and icons (V) |
| In-app theming without branded app | — | Logo, colors, header image, navigation; custom dictionary for terms (V) |

### 2.9 AI

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Data assistant | AI Assistant in Core, Pro and up: answers questions on check-ins, revenue, cancellations, at-risk members (V) | Ask Wodify on every plan, credit-limited: same kind of questions, on web and mobile (V) |
| Takes actions | Charges no-shows, updates memberships, invoices, books members into classes; honours role permissions (V) | Swaps coaches, cancels classes, manages reservations, places holds, tags, messages clients (V) |
| External AI access | — | MCP connector for third-party AI tools; `llms.txt` for the API docs (V) |
| Other | Pre-class briefings, belt-structure generation, review invitations, AI support chat (V) | At-risk model, site writing assistant (V) |

### 2.10 Staff, payroll and reporting

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Roles | Role-based access control; staff permission controls (V). Custom roles not stated | Roles assignable per user (V); five fixed roles, not customizable (S) |
| Payroll | Daily payroll report; fixed and percentage pay models (V) | Payroll calculator from coach class sign-ins; payroll positions and pay rates (V) |
| Reports | Dashboard, attendance trends, retention, revenue, PT sessions, exports and custom views (V) | Pre-built reports, scheduled email delivery, insights dashboards, cohort analysis, custom report builder (V) |
| Multi-location | Not described on any page read | One account and login across locations; per-location pricing, tax, membership access; cross-location reports (V) |

### 2.11 Integrations and developer platform

| Capability | PushPress | Wodify |
| --- | --- | --- |
| Integrations | Stripe, Slack, Zapier, Mailchimp, Google Calendar, Google Analytics, Facebook Ads, Kisi, HybridAF (V) | Stripe, QuickBooks, TrueMed, ClassPass, Wellhub, Meta Leads, Meta Pixel, Google Analytics, Mailchimp, Callingly, Typeform, SurveyMonkey, AMcards, Thankster, WordPress, Slack, Google Calendar, Zapier, Shopify, HybridAF, Myzone, HSN (V) |
| API | "Public API access" stated (V). REST at `api.pushpress.com/v3` with API keys and an npm SDK (S) | REST at `api.wodify.com/v1`; `x-api-key` header; 331 endpoints in 15 groups; Accelerate and up (V) |
| API scope | Customers, check-ins, classes, enrollments, messaging (S) | Leads, clients, memberships, classes, appointments, communications, progressions, workouts, documents; financials read-only (V) |
| API gaps | — | No invoice or charge creation, retail, reports or door events (V) |
| Webhooks | Webhook subscriptions with secret rotation (S) | None: every endpoint is flagged non-webhook and no webhook guide exists (V) |
| Migration | Free; 3-step import tool; members, plans, billing schedules, attendance; cards move Stripe-to-Stripe; signed waivers and chat history do not move (V) | Done by Wodify's team as part of paid onboarding (V) |

## 3. Where the two differ

- **Pricing transparency.** PushPress publishes every price and has a free tier funded by a 4.99% card rate. Wodify publishes almost no prices.
- **Packaging.** PushPress splits into Core, Grow and Train with separate member and staff apps. Wodify is one platform and one app, gated by tier.
- **Payments.** Both are Stripe-only. PushPress gyms own their Stripe account; Wodify resells Stripe as Wodify Payments.
- **Door access.** Wodify has a native product with smart-lock support; PushPress relies on Kisi and HybridAF.
- **Developer surface.** Wodify's API is broad but has no webhooks and no write access to billing. PushPress has webhooks but its API was not verified live.
- **Unique to PushPress:** purchase limits, priority booking, hybrid plans, habit tracking, GymHappy reviews, staff chat, self-reported rank intake.
- **Unique to Wodify:** promo codes, heart rate, native access control, MCP connector, QuickBooks sync, marketplace bookings, milestone badges, custom dictionary.

## 4. OpenJim requirements and what the profile implies

Stated requirements: open source; a web app and a mobile app; payments through an abstract provider interface so that Square and other processors can be plugged in.

The rest of this section is inference from the inventory, not sourced fact.

### 4.1 Surfaces to plan for

Both vendors ship six surfaces. The first three are table stakes; the rest can be modes of the same apps.

| Surface | Needed for |
| --- | --- |
| Admin web app | All configuration, billing, reporting |
| Member mobile app (iOS and Android) | Booking, check-in, payments, workout logging, chat |
| Member web | Signup, purchase pages, self-service billing |
| Staff mode in the mobile app | Roster, check-in, notes, sales |
| Kiosk mode on a tablet | Self check-in, waivers, purchases |
| TV display | Class roster, workout, leaderboard |

Both vendors require the gym's own Apple Developer account for a branded app. For a self-hosted open-source product every deployment is effectively a branded app, so build and store submission need to be easy.

### 4.2 Payment provider interface

Both competitors are locked to Stripe, so provider choice is a real differentiator. The feature inventory implies the interface has to cover these capabilities:

| Capability | Driven by |
| --- | --- |
| Customer and vaulted payment methods (card and bank debit) | Recurring billing, self-service card updates |
| One-off charge | Drop-ins, retail, events, no-show fees |
| Charge a saved method off-session | Membership billing, retries |
| Refund, partial refund | Plan switches, cancellations |
| Hosted or embedded checkout | Online sales pages, guest checkout, QR handoff |
| In-person payment (reader or tap to pay) | Kiosk and staff-mode sales; save card for later |
| Surcharge or fee pass-through line | Flex Fees, Wodify's fee toggle |
| Tax line | Per-location tax rates |
| Dispute events and evidence submission | Chargeback handling |
| Payout and fee reporting | Finance reports, accounting sync |
| Normalized provider webhooks | Payment success, failure, dispute, payout |
| Token export or migration | Data ownership; PushPress markets this |

One design consequence: keep the subscription engine in OpenJim (billing day, proration, holds, dunning, credits per cycle) and ask providers only to charge a stored payment method. Provider-native subscription products differ too much to hide behind one interface, and both vendors' billing features go beyond what any of them offers.

### 4.3 Scope guidance

- **Table stakes (both have them):** plan types, recurring billing with dunning, holds, family accounts, class and appointment scheduling, waitlists, three check-in paths, waivers, retail POS, member app, staff tools, role-based access, basic reports.
- **Paywalled by both, so the clearest open-source advantage:** lead pipeline and automations, workout programming and logging, belt tracking, advanced reporting, API and webhooks, branded app.
- **Gaps in one or both:** custom roles, real inventory management, webhooks plus billing write access in the API, published multi-location support, native nutrition, self-hosting and data ownership.
- **Costly to match, defer:** managed websites, heart-rate hardware, native door-lock support, AI assistants, marketplace bookings, programming-partner marketplace.

## 5. Still unverified

1. Wodify's Accelerate and Ultimate prices and the onboarding fee (not published).
2. PushPress per-tier gating for features not named in section 1, and what Max adds beyond the card rate.
3. PushPress API resources, auth and webhook events (developer portal not readable).
4. PushPress multi-location support and custom roles.
5. Dunning schedules for both.
6. Supported countries and currencies for both.

## Sources

Fetched live on 2026-12-23.

PushPress
- https://www.pushpress.com/pricing
- https://www.pushpress.com/products/core
- https://www.pushpress.com/products/grow
- https://www.pushpress.com/products/train
- https://www.pushpress.com/products/branded-member-app
- https://www.pushpress.com/products/gymhappy
- https://www.pushpress.com/feature-list/staff-app
- https://www.pushpress.com/feature-list/member-app
- https://www.pushpress.com/feature-list/committed-club
- https://www.pushpress.com/features (and all 22 pages under it, including hybrid-plans, membership-pricing-tiers, prorated-billing-plans, membership-management-plan-switch, plan-purchase-limits, flex-fees-transaction-management, payment-collection-pages, tap-to-pay-gym-payments, priority-booking, recurring-appointments-gym-scheduling, rank-tracking, rank-request, member-intel, ai-assistant, 24-7-gym-access, kisi, hybridaf, people-profile, staff-app-chat-for-gyms, sell-plans-staff-app)
- https://www.pushpress.com/integrations
- https://www.pushpress.com/free-gym-management-software
- https://www.pushpress.com/gym-retention-software
- https://www.pushpress.com/compare/pushpress-vs-wodify

Wodify
- https://www.wodify.com/pricing
- https://www.wodify.com/products
- https://www.wodify.com/products/payments
- https://www.wodify.com/products/performance-tracking
- https://www.wodify.com/products/workflows
- https://www.wodify.com/products/mobile-app
- https://www.wodify.com/products/branded-app
- https://www.wodify.com/products/24-hour-gym-access
- https://www.wodify.com/products/group-heart-rate-tracking
- https://www.wodify.com/products/gym-website-builder
- https://www.wodify.com/products/ai-solutions-for-gyms-and-fitness
- https://www.wodify.com/use-cases/lead-management
- https://www.wodify.com/use-cases/membership-management
- https://www.wodify.com/use-cases/operations
- https://www.wodify.com/use-cases/retain-clients
- https://www.wodify.com/use-cases/scale-your-business
- https://www.wodify.com/solutions/martial-arts
- https://www.wodify.com/solutions/gym-check-in-software
- https://www.wodify.com/integrations
- https://docs.wodify.com

From search results, not re-read live (tag S)
- https://help.pushpress.com/en/articles/508580-core-plans-creating-a-hold-fee
- https://help.wodify.com/hc/en-us/articles/360060499674-Understanding-Permissions-for-Client-Staff-Coach-Manager-and-Admin-Roles
- https://help.wodify.com/hc/en-us/articles/36971376330263-Explore-Perform-The-Workout-Builder
- https://www.npmjs.com/package/@pushpress/pushpress
- https://github.com/api-evangelist/pushpress
