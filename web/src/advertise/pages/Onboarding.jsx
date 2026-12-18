import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { errorMessage, fieldErrors, post } from '../../lib/api.js';
import { Button } from '../../ui/Button.jsx';
import { Field, Input } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import { advertiserApi } from '../session.js';

export default function Onboarding() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const fields = fieldErrors(error);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { org } = await post(advertiserApi('/orgs'), { name: form.get('name'), website: form.get('website'), acceptAge: form.has('age'), acceptPolicy: form.has('policy') });
      await navigate('/advertise?org=' + org.id, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return <div className="mx-auto max-w-xl">
    <PageHeader title={<><span className="mb-2 block copy-13 font-medium text-blue-text">Step 2 of 4</span>Create your organization</>} description="This is the business, game, or channel you are advertising. Your team will share its campaigns, creative library, and credit balance. Next you will add credit and launch a campaign." />
    <Card><form onSubmit={submit} className="grid gap-5">
      <Field label="Organization name" error={fields.name}>{(props) => <Input {...props} autoComplete="organization" name="name" required maxLength={80} />}</Field>
      <Field label="Website" error={fields.website}>{(props) => <Input {...props} type="url" name="website" placeholder="https://" required />}</Field>
      <label className="flex items-start gap-2 copy-14"><input type="checkbox" name="age" className="mt-1" required />I am 18 or older and authorized to act for this business</label>
      <label className="flex items-start gap-2 copy-14"><input type="checkbox" name="policy" className="mt-1" required /><span>I accept the <Link to="/advertise/policy" target="_blank" rel="noopener noreferrer" className="text-blue-text underline">advertising policy</Link>.</span></label>
      {error && <p role="alert" className="copy-14 text-red-text">{fields.acceptAge || fields.acceptPolicy || errorMessage(error)}</p>}
      <Button type="submit" loading={busy} variant="primary">Create organization</Button>
    </form></Card>
  </div>;
}
