// Minimal JSON-file store so the demo runs with zero setup.
// REPLACE with Postgres/MySQL/Mongo in production (same function signatures).
const fs = require('fs');
const FILE = './data.json';
let data = { users: {}, processedEvents: [] };
try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const save = () => fs.writeFileSync(FILE, JSON.stringify(data, null, 2));

module.exports = {
  getUser: (id) => data.users[id] || null,
  upsertUser: (id, patch) => {
    data.users[id] = { id, plan: 'free', subscriptionStatus: 'none', ...data.users[id], ...patch };
    save();
    return data.users[id];
  },
  findByCustomer: (customerId) =>
    Object.values(data.users).find((u) => u.stripeCustomerId === customerId) || null,
  // Webhook idempotency: Stripe may deliver the same event more than once.
  hasProcessed: (eventId) => data.processedEvents.includes(eventId),
  markProcessed: (eventId) => {
    data.processedEvents.push(eventId);
    data.processedEvents = data.processedEvents.slice(-1000);
    save();
  },
};
