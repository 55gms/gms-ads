import { useState } from 'react';
import { useLoaderData, useNavigate, useParams } from 'react-router';
import { errorMessage, post } from '../../lib/api.js';
import { Button } from '../../ui/Button.jsx';
import { absoluteTime } from '../../lib/format.js';
import { advertiserApi } from '../session.js';

export default function Invite() {
  const invite = useLoaderData();
  const { token } = useParams();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function accept() {
    setBusy(true);
    try {
      const { orgId } = await post(advertiserApi('/invites/' + encodeURIComponent(token) + '/accept'));
      await navigate('/advertise?org=' + orgId, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return <main className="grid min-h-dvh place-items-center bg-background-200 p-4">
    <section className="w-full max-w-md rounded-md border border-gray-400 bg-background-100 p-8">
      <h1 className="heading-24">Join {invite.orgName}</h1>
      <p className="mt-3 copy-14 text-gray-900">Accept this invitation to join as {invite.role === 'owner' ? 'an' : 'a'} {invite.role}. The link expires {absoluteTime(invite.expiresAt)}.</p>
      {error && <p role="alert" className="mt-3 copy-14 text-red-text">{error}</p>}
      <Button loading={busy} variant="primary" onClick={accept} className="mt-6">Accept invitation</Button>
    </section>
  </main>;
}
