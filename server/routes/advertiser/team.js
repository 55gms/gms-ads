import crypto from 'node:crypto';
import { Router } from 'express';
import * as v from '../../../shared/validators.js';
import { config } from '../../config.js';
import { query, tx } from '../../db/pool.js';
import { loadOrg } from '../../middleware/advertiser.js';
import { HttpError, asyncHandler } from '../../middleware/auth.js';
import { audit } from '../../services/audit.js';

export const teamRouter = Router();

const ROLES = ['owner', 'manager', 'viewer'];
const RANK = { viewer: 1, manager: 2, owner: 3 };
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const requireUserId = (req) => {
  if (!v.isUuid(req.params.userId)) throw new HttpError(404, 'not_found', 'Member not found');
};

// Locks the org's owner rows so concurrent demotions cannot both succeed.
async function ownerCount(db, orgId) {
  const { rows } = await db.query("SELECT user_id FROM advertiser_members WHERE org_id = $1 AND role = 'owner' FOR UPDATE", [orgId]);
  return rows.length;
}

// --- Members ---------------------------------------------------------------

teamRouter.get(
  '/orgs/:orgId/members',
  loadOrg('viewer'),
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT m.user_id, u.handle, m.role, m.created_at
         FROM advertiser_members m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 ORDER BY m.created_at, m.user_id`,
      [req.org.id]
    );
    res.json({ members: rows });
  })
);

teamRouter.patch(
  '/orgs/:orgId/members/:userId',
  loadOrg('owner'),
  asyncHandler(async (req, res) => {
    requireUserId(req);
    const role = v.oneOf(req.body || {}, 'role', ROLES);
    const result = await tx(async (db) => {
      await ownerCount(db, req.org.id);
      const { rows } = await db.query('SELECT role FROM advertiser_members WHERE org_id = $1 AND user_id = $2 FOR UPDATE', [req.org.id, req.params.userId]);
      if (!rows[0]) throw new HttpError(404, 'not_found', 'Member not found');
      await db.query('UPDATE advertiser_members SET role = $3 WHERE org_id = $1 AND user_id = $2', [req.org.id, req.params.userId, role]);
      const owners = await db.query("SELECT count(*)::int AS n FROM advertiser_members WHERE org_id = $1 AND role = 'owner'", [req.org.id]);
      if (owners.rows[0].n === 0) throw new HttpError(400, 'last_owner', 'There must be at least one owner');
      return { before: rows[0].role };
    });
    audit(req, 'org.member_role', 'advertiser_org', req.org.id, { userId: req.params.userId, role: [result.before, role] });
    res.json({ ok: true, role });
  })
);

// Owners remove anyone; any member can leave. The last owner cannot go.
teamRouter.delete(
  '/orgs/:orgId/members/:userId',
  loadOrg('viewer', { anyRoleWrites: true }),
  asyncHandler(async (req, res) => {
    requireUserId(req);
    const self = req.params.userId === req.user.id;
    if (!self && req.member.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only an owner can remove other members');
    await tx(async (db) => {
      await ownerCount(db, req.org.id);
      const { rowCount } = await db.query('DELETE FROM advertiser_members WHERE org_id = $1 AND user_id = $2', [req.org.id, req.params.userId]);
      if (!rowCount) throw new HttpError(404, 'not_found', 'Member not found');
      const owners = await db.query("SELECT count(*)::int AS n FROM advertiser_members WHERE org_id = $1 AND role = 'owner'", [req.org.id]);
      if (owners.rows[0].n === 0) throw new HttpError(400, 'last_owner', 'There must be at least one owner');
    });
    audit(req, self ? 'org.member_left' : 'org.member_removed', 'advertiser_org', req.org.id, { userId: req.params.userId });
    res.json({ ok: true });
  })
);

// --- Invites (owner) -------------------------------------------------------

teamRouter.get(
  '/orgs/:orgId/invites',
  loadOrg('owner'),
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT i.id, i.role, i.note, i.expires_at, i.created_at, u.handle AS invited_by_handle
         FROM advertiser_invites i LEFT JOIN users u ON u.id = i.invited_by
        WHERE i.org_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
        ORDER BY i.created_at DESC`,
      [req.org.id]
    );
    res.json({ invites: rows });
  })
);

teamRouter.post(
  '/orgs/:orgId/invites',
  loadOrg('owner'),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const role = v.oneOf(body, 'role', ROLES);
    const note = v.str(body, 'note', { required: false, max: 200 });
    const token = crypto.randomBytes(32).toString('base64url');
    const { rows } = await query(
      `INSERT INTO advertiser_invites (org_id, role, note, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, role, note, expires_at, created_at`,
      [req.org.id, role, note, hashToken(token), req.user.id, new Date(Date.now() + INVITE_TTL_MS)]
    );
    audit(req, 'org.invite_created', 'advertiser_org', req.org.id, { inviteId: rows[0].id, role });
    // The only time the link is ever shown.
    res.status(201).json({ invite: rows[0], url: `${config.publicBaseUrl}/advertise/invite/${token}` });
  })
);

teamRouter.delete(
  '/orgs/:orgId/invites/:id',
  loadOrg('owner'),
  asyncHandler(async (req, res) => {
    if (!v.isUuid(req.params.id)) throw new HttpError(404, 'not_found', 'Invite not found');
    const { rows } = await query(
      'UPDATE advertiser_invites SET revoked_at = now() WHERE id = $1 AND org_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',
      [req.params.id, req.org.id]
    );
    if (!rows[0]) throw new HttpError(404, 'not_found', 'Invite not found');
    audit(req, 'org.invite_revoked', 'advertiser_org', req.org.id, { inviteId: rows[0].id });
    res.json({ ok: true });
  })
);

// --- Accepting an invite (any signed-in advertiser) ------------------------

const tokenOr404 = (token) => {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw new HttpError(404, 'not_found', 'This invite link is not valid');
  return hashToken(token);
};

teamRouter.get(
  '/invites/:token',
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT o.name AS org_name, i.role, i.expires_at
         FROM advertiser_invites i JOIN advertiser_orgs o ON o.id = i.org_id
        WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()`,
      [tokenOr404(req.params.token)]
    );
    if (!rows[0]) throw new HttpError(404, 'not_found', 'This invite link is not valid');
    res.json({ orgName: rows[0].org_name, role: rows[0].role, expiresAt: rows[0].expires_at });
  })
);

teamRouter.post(
  '/invites/:token/accept',
  asyncHandler(async (req, res) => {
    const hash = tokenOr404(req.params.token);
    const orgId = await tx(async (db) => {
      const { rows } = await db.query(
        `SELECT id, org_id, role FROM advertiser_invites
          WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`,
        [hash]
      );
      const invite = rows[0];
      if (!invite) throw new HttpError(404, 'not_found', 'This invite link is not valid');
      await db.query('UPDATE advertiser_invites SET accepted_by = $2, accepted_at = now() WHERE id = $1', [invite.id, req.user.id]);
      const existing = await db.query('SELECT role FROM advertiser_members WHERE org_id = $1 AND user_id = $2 FOR UPDATE', [invite.org_id, req.user.id]);
      if (!existing.rows[0]) {
        await db.query('INSERT INTO advertiser_members (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [invite.org_id, req.user.id, invite.role]);
      } else if (RANK[invite.role] > RANK[existing.rows[0].role]) {
        await db.query('UPDATE advertiser_members SET role = $3 WHERE org_id = $1 AND user_id = $2', [invite.org_id, req.user.id, invite.role]);
      }
      return invite.org_id;
    });
    audit(req, 'org.invite_accepted', 'advertiser_org', orgId, null);
    res.json({ orgId });
  })
);
