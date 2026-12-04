# Zenith – Stripe Checkout + Billing Integration

Subscriptions via Stripe Checkout, webhooks as the source of truth, Customer Portal for self-service, and Stripe Tax for global compliance.

## 1. Stripe Dashboard setup (test mode first)
1. **Product catalog** → create 3 products (Starter / Pro / Scale) each with a *recurring monthly* price. Copy the `price_...` IDs into `.env`.
2. *(Global)* On each price, add **currency options** (EUR, GBP, INR, etc.) or enable **Adaptive Pricing** in Settings → Checkout.
3. **Settings → Tax** → enable Stripe Tax, add your business origin address and registrations.
4. **Settings → Billing → Customer portal** → enable it; allow plan switching, cancellation, invoice history.
5. **Settings → Payment methods** → enable the local methods you want (SEPA, iDEAL, UPI, wallets, etc.).

## 2. Run locally
```bash
npm install
cp .env.example .env     # fill in keys + price IDs
npm run dev
# in another terminal:
stripe login
stripe listen --forward-to localhost:3000/webhook   # prints whsec_... → put in .env
```
Open http://localhost:3000 and pay with `4242 4242 4242 4242`, any future date/CVC.
Other test cards: `4000 0000 0000 9995` (declined), `4000 0025 0000 3155` (3D Secure).

## 3. Go live
- Swap to live `sk_live_...` and live price IDs; create a **live webhook endpoint** in Dashboard → Developers → Webhooks pointing at `https://YOUR_DOMAIN/webhook` with events:
  `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
- Replace the **auth stub** (`requireUser`) and the **JSON-file DB** (`db.js`) with your real ones.
- Serve over HTTPS; keep secret keys in env vars only.

## Design notes
- **Never grant access from the success page** — only from webhook-updated subscription status.
- Webhook handler is **idempotent** (event IDs tracked) and verifies signatures against the raw body.
- Dunning: `invoice.payment_failed` marks `past_due`; enable Smart Retries in Dashboard → Billing → Revenue recovery.
