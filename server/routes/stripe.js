import express, { Router } from 'express';
import { asyncHandler } from '../middleware/auth.js';
import { handleStripeWebhook, webhookConfigured } from '../services/stripe.js';

// Mounted before cookies and any JSON parser: the signature covers the raw bytes.
export const stripeRouter = Router();

stripeRouter.post(
  '/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  asyncHandler(async (req, res) => {
    // Answered here so the message survives; Stripe retries 5xx until it is set up.
    if (!webhookConfigured()) return res.status(503).json({ error: 'billing_unavailable', message: 'Stripe is not configured' });
    // A bad signature throws HttpError(400); anything else is a 500 and Stripe retries.
    await handleStripeWebhook(req.body, req.get('stripe-signature'));
    res.json({ received: true });
  })
);
