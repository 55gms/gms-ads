import Stripe from 'stripe';
import { isUuid } from '../../shared/validators.js';
import { config } from '../config.js';
import { query, tx } from '../db/pool.js';
import { logger } from '../logger.js';
import { HttpError } from '../middleware/auth.js';
import { audit } from './audit.js';
import { applyLedger } from './ledger.js';
import { invalidateVideoCache } from './video/sessions.js';

// Shares the 55GMS Stripe account: everything gms-ads creates is tagged with
// this, and webhook events for untagged objects are ignored.
const APP = 'gms-ads';
const PRODUCT_NAME = '55GMS Ads credits';
export const TOP_UP_PRESETS = [2500, 5000, 10000, 25000];
export const TOP_UP_MIN = 1000;
export const TOP_UP_MAX = 500000;

let client = null;

export const stripeConfigured = () => Boolean(config.advertiser.stripeSecretKey);
export const webhookConfigured = () => Boolean(config.advertiser.stripeSecretKey && config.advertiser.stripeWebhookSecret);

// One client for the process, created on first use.
export function getStripe() {
  if (!stripeConfigured()) throw new HttpError(503, 'billing_unavailable', 'Payments are not set up yet');
  if (!client) client = new Stripe(config.advertiser.stripeSecretKey);
  return client;
}

// Stripe errors carry their own statusCode and a raw message (an invalid key
// answers 401 "Invalid API Key provided: sk_live_…"). Log the original and
// surface a generic 502 so the client never sees Stripe's status or text, and
// webhook failures are logged and retried by Stripe.
export class BillingError extends HttpError {
  constructor() {
    super(502, 'billing_failed', 'The payment provider could not complete the request. Try again in a moment.');
  }
}

const isStripeError = (err) => err instanceof Stripe.errors.StripeError;
const isMissingCustomer = (err) => isStripeError(err) && err.code === 'resource_missing' && err.param === 'customer';

function toBillingError(action, err) {
  if (!isStripeError(err)) return err;
  logger.error('stripe request failed', {
    action,
    type: err.type,
    stripeCode: err.code,
    param: err.param,
    statusCode: err.statusCode,
    requestId: err.requestId,
    error: err.message,
  });
  return new BillingError();
}

async function callStripe(action, fn) {
  try {
    return await fn();
  } catch (err) {
    throw toBillingError(action, err);
  }
}

export function validTopUpAmount(amountCents) {
  if (!Number.isSafeInteger(amountCents)) return false;
  return TOP_UP_PRESETS.includes(amountCents) || (amountCents >= TOP_UP_MIN && amountCents <= TOP_UP_MAX);
}

// Creates the org's Stripe Customer the first time it buys credits. The
// idempotency key makes two owners racing here end up with the same customer;
// `replaces` keeps a replacement for a deleted customer from reusing that key.
async function ensureCustomer(stripe, org, replaces = null) {
  if (org.stripe_customer_id) return org.stripe_customer_id;
  const customer = await callStripe('customers.create', () =>
    stripe.customers.create(
      { name: org.name, ...(org.billing_email ? { email: org.billing_email } : {}), metadata: { app: APP, org_id: org.id } },
      { idempotencyKey: replaces ? `customer:${org.id}:replaces:${replaces}` : `customer:${org.id}` }
    )
  );
  const { rows } = await query(
    `UPDATE advertiser_orgs SET stripe_customer_id = coalesce(stripe_customer_id, $2) WHERE id = $1 RETURNING stripe_customer_id`,
    [org.id, customer.id]
  );
  return rows[0].stripe_customer_id;
}

export async function createTopUpSession({ org, amountCents, user }) {
  if (!validTopUpAmount(amountCents)) {
    throw new HttpError(400, 'invalid_amount', `Choose a preset or an amount between $${TOP_UP_MIN / 100} and $${(TOP_UP_MAX / 100).toLocaleString('en-US')}`);
  }
  const stripe = getStripe();
  const minute = Math.floor(Date.now() / 60_000);
  const key = `topup:${org.id}:${user.id}:${amountCents}:${minute}`;
  const create = (customer, idempotencyKey) =>
    stripe.checkout.sessions.create(
      {
        mode: 'payment',
        customer,
        client_reference_id: org.id,
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: amountCents, product_data: { name: PRODUCT_NAME } } }],
        metadata: { app: APP, org_id: org.id, user_id: user.id },
        payment_intent_data: { metadata: { app: APP, org_id: org.id } },
        success_url: `${config.publicBaseUrl}/advertise/billing?org=${org.id}&topup=success`,
        cancel_url: `${config.publicBaseUrl}/advertise/billing?org=${org.id}&topup=cancelled`,
        customer_update: { name: 'auto' },
        billing_address_collection: 'auto',
      },
      { idempotencyKey: `${idempotencyKey}:${customer}` }
    );

  const customer = await ensureCustomer(stripe, org);
  let session;
  try {
    session = await create(customer, key);
  } catch (err) {
    if (!isMissingCustomer(err)) throw toBillingError('checkout.sessions.create', err);
    // The customer was deleted in the Stripe dashboard: forget it and make a
    // new one, once. Other requests racing here reach the same replacement.
    logger.warn('stripe customer missing, replacing it', { orgId: org.id, customer });
    await query('UPDATE advertiser_orgs SET stripe_customer_id = NULL WHERE id = $1 AND stripe_customer_id = $2', [org.id, customer]);
    const fresh = await query('SELECT stripe_customer_id FROM advertiser_orgs WHERE id = $1', [org.id]);
    const replacement = await ensureCustomer(stripe, { ...org, stripe_customer_id: fresh.rows[0].stripe_customer_id }, customer);
    session = await callStripe('checkout.sessions.create', () => create(replacement, key));
  }
  return { url: session.url };
}

// Receipts for the org's charges, newest first.
export async function listReceipts(org) {
  if (!org.stripe_customer_id) return [];
  const stripe = getStripe();
  let charges;
  try {
    charges = await stripe.charges.list({ customer: org.stripe_customer_id, limit: 50 });
  } catch (err) {
    // Deleted in the Stripe dashboard: no receipts; the next top-up replaces it.
    if (isMissingCustomer(err)) return [];
    throw toBillingError('charges.list', err);
  }
  return charges.data
    .filter((c) => c.paid && c.receipt_url)
    .map((c) => ({
      id: c.id,
      amountCents: c.amount,
      amountRefundedCents: c.amount_refunded,
      currency: c.currency,
      status: c.status,
      refunded: c.refunded,
      disputed: c.disputed,
      created: new Date(c.created * 1000).toISOString(),
      receiptUrl: c.receipt_url,
    }));
}

// --- Webhook -----------------------------------------------------------------

async function orgExists(orgId) {
  if (!isUuid(orgId)) return false;
  const { rows } = await query('SELECT 1 FROM advertiser_orgs WHERE id = $1', [orgId]);
  return rows.length > 0;
}

// Charges do not inherit the PaymentIntent's metadata, so fall back to it.
async function chargeMetadata(stripe, charge) {
  if (charge.metadata?.app === APP && charge.metadata.org_id) return charge.metadata;
  const pi = charge.payment_intent;
  if (!pi) return charge.metadata || {};
  if (typeof pi === 'object') return pi.metadata || {};
  const intent = await callStripe('paymentIntents.retrieve', () => stripe.paymentIntents.retrieve(pi));
  return intent.metadata || {};
}

async function onCheckoutPaid(session) {
  const orgId = session.metadata?.org_id;
  if (!orgId || session.client_reference_id !== orgId) {
    logger.warn('stripe checkout session org mismatch', { session: session.id, orgId, clientReferenceId: session.client_reference_id });
    return;
  }
  if (session.currency !== 'usd' || !Number.isSafeInteger(session.amount_total) || session.amount_total <= 0) {
    logger.warn('stripe checkout session has an unexpected amount', { session: session.id, currency: session.currency, amount: session.amount_total });
    return;
  }
  if (!(await orgExists(orgId))) {
    logger.warn('stripe checkout session for an unknown org', { session: session.id, orgId });
    return;
  }
  const userId = isUuid(session.metadata.user_id) ? session.metadata.user_id : null;
  const email = session.customer_details?.email || null;
  const result = await tx(async (db) => {
    const r = await applyLedger(db, {
      orgId,
      amountCents: session.amount_total,
      kind: 'topup',
      reference: session.id,
      note: 'Stripe Checkout top-up',
    });
    if (email) await db.query('UPDATE advertiser_orgs SET billing_email = $2 WHERE id = $1 AND billing_email IS NULL', [orgId, email]);
    return r;
  });
  // The buyer goes in the audit log, not the ledger row's created_by: that is
  // a foreign key, and a removed user must not make the webhook fail forever.
  if (result.applied) {
    logger.info('advertiser credits topped up', { orgId, session: session.id, amountCents: session.amount_total, balanceCents: result.balanceCents });
    audit({ user: userId ? { id: userId } : null }, 'org.topup', 'advertiser_org', orgId, { session: session.id, amountCents: session.amount_total });
  }
}

// amount_refunded is cumulative, so each event debits only what the ledger has
// not already taken back for this charge. Replays and out-of-order delivery
// are both no-ops.
async function onChargeRefunded(stripe, charge) {
  const meta = await chargeMetadata(stripe, charge);
  if (meta.app !== APP) return;
  const orgId = meta.org_id;
  if (!(await orgExists(orgId))) {
    logger.warn('stripe refund for an unknown org', { charge: charge.id, orgId });
    return;
  }
  const total = charge.amount_refunded;
  if (!Number.isSafeInteger(total) || total <= 0) return;
  const result = await tx(async (db) => {
    await db.query('SELECT 1 FROM advertiser_orgs WHERE id = $1 FOR UPDATE', [orgId]);
    const { rows } = await db.query(
      "SELECT coalesce(sum(-amount_cents), 0)::bigint AS taken FROM credit_ledger WHERE kind = 'refund' AND org_id = $1 AND starts_with(reference, $2)",
      [orgId, `${charge.id}:`]
    );
    const delta = total - rows[0].taken;
    if (delta <= 0) return { applied: false };
    return applyLedger(db, {
      orgId,
      amountCents: -delta,
      kind: 'refund',
      reference: `${charge.id}:${total}`,
      note: 'Refunded in Stripe',
    });
  });
  if (result.applied) {
    logger.info('advertiser credits refunded', { orgId, charge: charge.id, refundedCents: total, balanceCents: result.balanceCents });
    audit({}, 'org.refunded', 'advertiser_org', orgId, { charge: charge.id, refundedCents: total });
  }
}

async function onDisputeCreated(stripe, dispute) {
  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return;
  const charge = await callStripe('charges.retrieve', () => stripe.charges.retrieve(chargeId, { expand: ['payment_intent'] }));
  const meta = await chargeMetadata(stripe, charge);
  if (meta.app !== APP) return;
  const orgId = meta.org_id;
  if (!(await orgExists(orgId))) {
    logger.warn('stripe dispute for an unknown org', { dispute: dispute.id, orgId });
    return;
  }
  const { rows } = await query(
    "UPDATE advertiser_orgs SET status = 'suspended', suspended_reason = 'Payment disputed' WHERE id = $1 AND status <> 'suspended' RETURNING id",
    [orgId]
  );
  if (rows[0]) {
    invalidateVideoCache();
    logger.warn('advertiser org suspended for a payment dispute', { orgId, dispute: dispute.id, charge: chargeId });
    audit({}, 'org.suspended', 'advertiser_org', orgId, { reason: 'Payment disputed', dispute: dispute.id, charge: chargeId });
  }
}

export async function handleStripeWebhook(rawBody, signature) {
  if (!webhookConfigured()) throw new HttpError(503, 'billing_unavailable', 'Payments are not set up yet');
  const stripe = getStripe();
  let event;
  try {
    if (!Buffer.isBuffer(rawBody) || !signature) throw new Error('missing body or signature');
    event = stripe.webhooks.constructEvent(rawBody, signature, config.advertiser.stripeWebhookSecret);
  } catch (err) {
    logger.warn('stripe webhook rejected', { error: err.message });
    throw new HttpError(400, 'bad_signature', 'Webhook signature check failed');
  }

  const object = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      if (object.metadata?.app !== APP) return;
      if (object.payment_status !== 'paid') return;
      await onCheckoutPaid(object);
      return;
    case 'charge.refunded':
      await onChargeRefunded(stripe, object);
      return;
    case 'charge.dispute.created':
      await onDisputeCreated(stripe, object);
      return;
    default:
      return;
  }
}
