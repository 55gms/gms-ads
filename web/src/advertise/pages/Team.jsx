import { useState } from 'react';
import { useNavigate, useRevalidator } from 'react-router';
import { del, errorMessage, patch, post } from '../../lib/api.js';
import { absoluteTime } from '../../lib/format.js';
import { Button } from '../../ui/Button.jsx';
import { Field, Input, Select } from '../../ui/Field.jsx';
import { Card, CopyButton, PageHeader } from '../../ui/Misc.jsx';
import { ConfirmModal } from '../../ui/Overlay.jsx';
import { Table } from '../../ui/Table.jsx';
import { useAdvertiser, useOrg, useOrgApi } from '../session.js';
import { useRead } from '../useRead.js';

const roles = ['viewer', 'manager', 'owner'];
const options = roles.map((role) => <option key={role} value={role}>{role}</option>);

export default function Team() {
  const org = useOrg();
  const { user } = useAdvertiser();
  const api = useOrgApi();
  const owner = org.role === 'owner';
  const { revalidate } = useRevalidator();
  const navigate = useNavigate();
  const members = useRead(api('/members'));
  const invites = useRead(owner ? api('/invites') : null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [remove, setRemove] = useState(null);
  async function change(action) {
    setBusy(true);
    setProblem('');
    try { await action(); members.refresh(); invites.refresh(); }
    catch (err) { setProblem(errorMessage(err)); }
    finally { setBusy(false); }
  }
  function createInvite(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    change(async () => {
      const { url } = await post(api('/invites'), body);
      setLink(url);
      form.reset();
    });
  }
  const leaving = remove?.user_id === user.id;
  return <>
    <PageHeader title="Team" description={org.name} />
    {(problem || members.message || invites.message) && <p role="alert" className="mb-4 text-red-text">{problem || members.message || invites.message}</p>}
    <Table rows={members.data?.members || []} rowKey="user_id" loading={!members.data && !members.message} columns={[
      { key: 'handle', header: 'Member', render: (r) => '@' + r.handle },
      { key: 'role', header: 'Role', render: (r) => owner ? <Select size="sm" value={r.role} aria-label={'Role for @' + r.handle} disabled={busy}
        onChange={(e) => { const role = e.target.value; change(async () => { await patch(api('/members/' + r.user_id), { role }); await revalidate(); }); }}>{options}</Select> : r.role },
      { key: 'action', header: 'Membership', render: (r) => (owner || r.user_id === user.id) && <Button size="sm" disabled={busy} onClick={() => setRemove(r)}>{r.user_id === user.id ? 'Leave' : 'Remove'}</Button> },
    ]} />
    <ConfirmModal open={Boolean(remove)} onClose={() => setRemove(null)} title={leaving ? 'Leave this organization?' : 'Remove this member?'}
      description={remove && '@' + remove.handle + ' will lose access to ' + org.name + '.'} confirmLabel={leaving ? 'Leave' : 'Remove'} onConfirm={() => change(async () => {
        await del(api('/members/' + remove.user_id));
        if (leaving) { await revalidate(); navigate('/advertise', { replace: true }); }
      })} />
    {owner && <>
      <Card title="Invite a member" className="mt-6 max-w-2xl" description="Each link can be accepted once and expires in seven days.">
        <form onSubmit={createInvite} className="grid gap-3">
          <Field label="Role">{(props) => <Select {...props} name="role">{options}</Select>}</Field>
          <Field label="Note" optional>{(props) => <Input {...props} name="note" maxLength={200} />}</Field>
          <Button type="submit" className="justify-self-start" loading={busy} variant="primary">Create invite link</Button>
        </form>
        {link && <div className="mt-4"><Field label="Copy this invite link now">{(props) => <div className="flex items-center gap-2"><Input {...props} value={link} readOnly /><CopyButton value={link} label="Copy invite link" /></div>}</Field></div>}
      </Card>
      <h2 className="mt-6 mb-3 heading-16">Pending invitations</h2>
      <Table rows={invites.data?.invites || []} loading={!invites.data && !invites.message} empty="No pending invitations." columns={[
        { key: 'role', header: 'Role' }, { key: 'note', header: 'Note' },
        { key: 'expires_at', header: 'Expires', render: (r) => absoluteTime(r.expires_at) },
        { key: 'action', header: 'Access', render: (r) => <Button size="sm" disabled={busy} onClick={() => change(async () => { await del(api('/invites/' + r.id)); setLink(''); })}>Revoke</Button> },
      ]} />
    </>}
  </>;
}
