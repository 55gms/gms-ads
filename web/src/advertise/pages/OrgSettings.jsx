import { useState } from 'react';
import { useRevalidator } from 'react-router';
import { errorMessage, fieldErrors, patch } from '../../lib/api.js';
import { Button } from '../../ui/Button.jsx';
import { Field, Input } from '../../ui/Field.jsx';
import { Card, PageHeader } from '../../ui/Misc.jsx';
import { useOrg, useOrgApi } from '../session.js';

export default function OrgSettings() {
  const org = useOrg();
  const api = useOrgApi();
  const { revalidate } = useRevalidator();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [errors, setErrors] = useState({});
  const owner = org.role === 'owner';
  async function save(e) {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setErrors({});
    try {
      await patch(api(''), values);
      await revalidate();
      setFeedback('Organization settings saved.');
    } catch (err) {
      setErrors(fieldErrors(err));
      setFeedback(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <PageHeader title="Organization settings" />
    <Card title="Business details" className="max-w-2xl">
      <form className="grid gap-4" onSubmit={save}>
        <Field label="Organization name" error={errors.name}>{(props) => <Input {...props} name="name" required maxLength={80} defaultValue={org.name} readOnly={!owner} />}</Field>
        <Field label="Website" error={errors.website}>{(props) => <Input {...props} name="website" type="url" required defaultValue={org.website} readOnly={!owner} />}</Field>
        {owner && <Button className="justify-self-start" variant="primary" type="submit" loading={busy}>Save changes</Button>}
        {feedback && <p role="status">{feedback}</p>}
      </form>
    </Card>
  </>;
}
