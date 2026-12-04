require('dotenv').config();
const express = require('express');
const Stripe = require('stripe');
const db = require('./db');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();
const APP_URL = process.env.APP_URL || 'http://localhost:3000';

const PLANS = {
  starter: process.env.STRIPE_PRICE_STARTER,
  pro: process.env.STRIPE_PRICE_PRO,
  scale: process.env.STRIPE_PRICE_SCALE,
};
const planFromPrice = (priceId) =>
  Object.keys(PLANS).find((k) => PLANS[k] === priceId) || 'unknown';

/* ------------------------------------------------------------------ *
 * AUTH STUB — replace with your real session/JWT middleware.
 * Never trust a user id sent from the client in production.
 * ------------------------------------------------------------------ */
const requireUser = (req, res, next) => {
  const id = req.header('x-user-id');
  if (!id) return res.status(401).json({ error: 'Not authenticated' });
  req.user = db.getUser(id) || db.upsertUser(id, { email: req.header('x-user-email') });
  next();
};

/* ------------------------------------------------------------------ *
 * WEBHOOK — must be registered BEFORE express.json() (needs raw body)
 * ------------------------------------------------------------------ */
app.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature failed:', err.message);
    return res.status(400).send('Invalid signature');
  }

  if (db.hasProcessed(event.id)) return res.json({ received: true, duplicate: true });

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object;
        if (s.mode === 'subscription') {
          const userId = s.client_reference_id;
          db.upsertUser(userId, { stripeCustomerId: s.customer, subscriptionId: s.subscription });
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        const sub = event.data.object;
        const user = db.findByCustomer(sub.customer);
        if (user) {
          const item = sub.items.data[0];
          db.upsertUser(user.id, {
            subscriptionId: sub.id,
            subscriptionStatus: sub.status, // trialing | active | past_due | canceled ...
            plan: planFromPrice(item.price.id),
            cancelAtPeriodEnd: sub.cancel_at_period_end,
            currentPeriodEnd: item.current_period_end ?? sub.current_period_end,
          });
        }
        break;
      }
      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const user = db.findByCustomer(sub.customer);
        if (user) db.upsertUser(user.id, { plan: 'free', subscriptionStatus: 'canceled' });
        break;
      }
      case 'invoice.paid':
        // Good place to send receipts / extend access / record revenue.
        break;
      case 'invoice.payment_failed': {
        const inv = event.data.object;
        const user = db.findByCustomer(inv.customer);
        if (user) db.upsertUser(user.id, { subscriptionStatus: 'past_due' });
        // TODO: email the customer a link to the billing portal.
        break;
      }
      default:
        break;
    }
    db.markProcessed(event.id);
    res.json({ received: true });
  } catch (err) {
    console.error('Webhook handler error:', err);
    res.status(500).send('Handler error'); // Stripe will retry
  }
});

app.use(express.json());
app.use(express.static('public'));

/* ------------------------------------------------------------------ *
 * Create Checkout Session (subscription)
 * ------------------------------------------------------------------ */
app.post('/api/checkout', requireUser, async (req, res) => {
  try {
    const { plan } = req.body;
    const price = PLANS[plan];
    if (!price) return res.status(400).json({ error: 'Invalid plan' });

    let { stripeCustomerId } = req.user;
    if (!stripeCustomerId) {
      const customer = await stripe.customers.create({
        email: req.user.email,
        metadata: { userId: req.user.id },
      });
      stripeCustomerId = customer.id;
      db.upsertUser(req.user.id, { stripeCustomerId });
    }

    const trialDays = Number(process.env.TRIAL_DAYS || 0);
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: stripeCustomerId,
      client_reference_id: req.user.id,
      line_items: [{ price, quantity: 1 }],
      // Payment methods are chosen automatically (cards, wallets, SEPA, iDEAL, UPI*, etc.)
      // based on Dashboard settings + customer location. *where supported by your account.
      allow_promotion_codes: true,
      billing_address_collection: 'required',
      automatic_tax: { enabled: true },              // VAT / GST / sales tax (Stripe Tax)
      tax_id_collection: { enabled: true },          // B2B VAT/GST IDs
      customer_update: { address: 'auto', name: 'auto' },
      locale: 'auto',
      subscription_data: {
        ...(trialDays > 0 && { trial_period_days: trialDays }),
        metadata: { userId: req.user.id, plan },
      },
      success_url: `${APP_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/#pricing`,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not start checkout' });
  }
});

/* ------------------------------------------------------------------ *
 * Customer Portal — manage card, invoices, upgrade/downgrade, cancel
 * ------------------------------------------------------------------ */
app.post('/api/portal', requireUser, async (req, res) => {
  try {
    if (!req.user.stripeCustomerId) return res.status(400).json({ error: 'No billing account yet' });
    const portal = await stripe.billingPortal.sessions.create({
      customer: req.user.stripeCustomerId,
      return_url: `${APP_URL}/`,
    });
    res.json({ url: portal.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not open billing portal' });
  }
});

/* Current subscription state (source of truth = webhooks -> DB) */
app.get('/api/subscription', requireUser, (req, res) => {
  const { plan, subscriptionStatus, cancelAtPeriodEnd, currentPeriodEnd } = req.user;
  res.json({ plan, subscriptionStatus, cancelAtPeriodEnd, currentPeriodEnd });
});

/* Success page helper — display only; never grant access from this call */
app.get('/api/checkout-session', requireUser, async (req, res) => {
  try {
    const s = await stripe.checkout.sessions.retrieve(req.query.session_id);
    if (s.client_reference_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    res.json({ status: s.status, paymentStatus: s.payment_status, email: s.customer_details?.email });
  } catch {
    res.status(404).json({ error: 'Session not found' });
  }
});

app.listen(process.env.PORT || 3000, () => console.log(`Zenith billing on ${APP_URL}`));
