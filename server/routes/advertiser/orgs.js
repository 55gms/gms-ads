import { Router } from 'express';
import * as v from '../../../shared/validators.js';
import { query, tx } from '../../db/pool.js';
import { loadOrg } from '../../middleware/advertiser.js';
import { asyncHandler } from '../../middleware/auth.js';
import { audit } from '../../services/audit.js';

export const orgsRouter = Router();

orgsRouter.post(
  '/orgs',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const fields = {};
    const collect = (fn) => {
      try {
        return fn();
      } catch (err) {
        if (!(err instanceof v.ValidationError)) throw err;
        Object.assign(fields, err.fields);
        return null;
      }
    };
    const name = collect(() => v.str(body, 'name', { min: 1, max: 80 }));
    const website = collect(() => v.httpsUrl(body, 'website'));
    if (body.acceptAge !== true) fields.acceptAge = 'You must confirm you are 18 or older and authorized to act for this business';
    if (body.acceptPolicy !== true) fields.acceptPolicy = 'You must accept the advertising policy';
    if (Object.keys(fields).length) throw new v.ValidationError('Check the highlighted fields', fields);

    const org = await tx(async (db) => {
      const { rows } = await db.query(
        'INSERT INTO advertiser_orgs (name, website, created_by) VALUES ($1, $2, $3) RETURNING id, name, website, status, balance_cents',
        [name, website, req.user.id]
      );
      await db.query("INSERT INTO advertiser_members (org_id, user_id, role) VALUES ($1, $2, 'owner')", [rows[0].id, req.user.id]);
      return rows[0];
    });
    audit(req, 'org.created', 'advertiser_org', org.id, { name });
    res.status(201).json({ org: { ...org, role: 'owner' } });
  })
);

orgsRouter.patch(
  '/orgs/:orgId',
  loadOrg('owner'),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const name = v.str(body, 'name', { required: false, min: 1, max: 80 });
    const website = body.website === undefined ? null : v.httpsUrl(body, 'website');
    if (!name && !website) throw new v.ValidationError('Nothing to update', { name: 'Nothing to update' });
    const { rows } = await query(
      'UPDATE advertiser_orgs SET name = coalesce($2, name), website = coalesce($3, website) WHERE id = $1 RETURNING id, name, website, status, balance_cents',
      [req.org.id, name, website]
    );
    audit(req, 'org.updated', 'advertiser_org', req.org.id, { name: [req.org.name, rows[0].name], website: [req.org.website, rows[0].website] });
    res.json({ org: { ...rows[0], role: req.member.role } });
  })
);
