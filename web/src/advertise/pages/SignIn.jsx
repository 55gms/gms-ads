import { ArrowRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Button } from '../../ui/Button.jsx';

export default function SignIn() {
  const [params] = useSearchParams();
  const returnTo = params.get('returnTo') || '/advertise';
  return <main className="grid min-h-dvh place-items-center bg-background-200 p-4">
    <div className="w-full max-w-md rounded-lg border border-gray-400 bg-background-100 p-8">
      <h1 className="heading-24">Sign in to 55GMS Ads</h1>
      <p className="mt-2 copy-14 text-gray-900">Use your 55GMS account to manage your organization’s advertising.</p>
      {params.get('error') && <p role="alert" className="mt-4 copy-14 text-red-text">{params.get('error')}</p>}
      <Button as="a" className="mt-6 w-full" variant="primary" trailingIcon={ArrowRight} href={'/advertise/auth/login?returnTo=' + encodeURIComponent(returnTo)}>Sign in with 55GMS</Button>
      <Link className="mt-4 block text-center copy-13 text-gray-900 underline" to="/advertise/policy">Advertising policy</Link>
    </div>
  </main>;
}
