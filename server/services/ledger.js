// The credits ledger. advertiser_orgs.balance_cents is a cache of the sum of an
// org's ledger rows, so the two only ever change together, inside one
// transaction, through applyLedger.

const KINDS = new Set(['topup', 'spend', 'adjustment', 'refund']);

// `db` must be a client inside tx(). Locks the org row, then inserts the entry;
// (kind, reference) is unique, so a replayed webhook or ingest run is a no-op.
// Callers touching several orgs must lock them in ascending id order.
export async function applyLedger(db, { orgId, amountCents, kind, reference, campaignId = null, userId = null, note = null }) {
  if (!KINDS.has(kind)) throw new Error(`Unknown ledger kind: ${kind}`);
  if (!Number.isSafeInteger(amountCents)) throw new Error('Ledger amount must be an integer number of cents');
  if (typeof reference !== 'string' || !reference) throw new Error('Ledger reference is required');

  const org = await db.query('SELECT balance_cents FROM advertiser_orgs WHERE id = $1 FOR UPDATE', [orgId]);
  if (!org.rows[0]) throw new Error(`Advertiser org ${orgId} not found`);

  const inserted = await db.query(
    `INSERT INTO credit_ledger (org_id, campaign_id, amount_cents, kind, reference, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (kind, reference) DO NOTHING RETURNING id`,
    [orgId, campaignId, amountCents, kind, reference, note, userId]
  );
  if (!inserted.rows[0]) return { applied: false, balanceCents: org.rows[0].balance_cents };

  const updated = await db.query('UPDATE advertiser_orgs SET balance_cents = balance_cents + $2 WHERE id = $1 RETURNING balance_cents', [orgId, amountCents]);
  return { applied: true, balanceCents: updated.rows[0].balance_cents };
}
