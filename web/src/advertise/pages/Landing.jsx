import { ArrowRight, BarChart3, Gamepad2, ShieldCheck, Tag } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { http } from '../../lib/api.js';
import { Button } from '../../ui/Button.jsx';
import { dollars } from '../session.js';

// The public front door for advertisers: /advertise/start is the link the
// "Advertise here" ad on 55GMS points to, and /advertise/login (where signed-out
// visitors land) shows the same page. Signing in goes through 55GMS, and a first
// sign-in continues straight into creating an organization.

const FORMATS = [
  ['banner', 'Banner', 'Display slots beside and below games on every 55GMS page', false],
  ['video_embedded', 'Embedded video', 'Plays in a slot on the page when it scrolls into view', true],
  ['video_fullscreen', 'Full-screen video', 'Shown between games and at natural breaks', true],
  ['video_rewarded', 'Rewarded video', 'Players choose to watch it for an in-game reward', true],
];

const REASONS = [
  [Gamepad2, 'Reach players while they play', 'Your ad runs on 55GMS itself, on the pages people keep open while they play: banners next to games and video between them.'],
  [Tag, 'A fixed price, no bidding', 'Every format has one published price per thousand impressions. Add credit, set a budget, and spending stops when it runs out.'],
  [ShieldCheck, 'Reviewed, family-safe inventory', 'Every creative and link is checked before it serves, so your ad never sits next to scams or adult content.'],
  [BarChart3, 'Reports you can check any time', 'Impressions, clicks, CTR, and spend by day and by campaign, with CSV export.'],
];

const STEPS = [
  ['Sign in with 55GMS', 'Use the account you already play on. There is no new password to make.'],
  ['Create your organization', 'Give your business or channel a name and a website. Invite teammates later if you like.'],
  ['Add credit', 'Top up with a card through Stripe. You only spend what your campaigns serve.'],
  ['Launch a campaign', 'Upload a banner or video, pick a budget, and submit it. It starts serving once it is approved.'],
];

function useSummary() {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let live = true;
    http.get('/api/advertiser/public', { skipAuthRefresh: true, skipAuthRedirect: true })
      .then(({ data }) => live && setSummary(data))
      .catch(() => live && setSummary({ enabled: false, failed: true }));
    return () => { live = false; };
  }, []);
  return summary;
}

export default function Landing() {
  const [params] = useSearchParams();
  const summary = useSummary();
  const returnTo = params.get('returnTo') || '/advertise';
  const error = params.get('error');
  const signIn = '/advertise/auth/login?returnTo=' + encodeURIComponent(returnTo);
  const open = summary?.enabled === true;
  const formats = FORMATS.filter(([, , , video]) => !video || summary?.video);

  const cta = summary === null
    ? <Button size="lg" variant="primary" loading disabled>Sign in with 55GMS</Button>
    : open
      ? <Button as="a" size="lg" variant="primary" trailingIcon={ArrowRight} href={signIn}>Sign in with 55GMS</Button>
      : <p role="status" className="rounded-md border border-gray-400 bg-background-100 px-4 py-3 copy-14 text-gray-900">Self-serve advertising is opening soon. Check back shortly.</p>;

  return <div className="min-h-dvh bg-background-200">
    <header className="mx-auto flex max-w-[1080px] items-center justify-between px-5 py-5">
      <Link to="/advertise/start" className="heading-16">55GMS Ads</Link>
      <Link to="/advertise/policy" className="copy-14 text-gray-900 hover:text-gray-1000">Advertising policy</Link>
    </header>

    <main className="mx-auto max-w-[1080px] px-5 pb-24">
      <section className="py-12 md:py-20">
        <p className="copy-14 font-medium text-blue-text">Advertise on 55GMS</p>
        <h1 className="mt-3 max-w-[720px] text-[40px] leading-[1.1] font-semibold tracking-tight md:text-[56px]">Put your game, channel, or brand in front of 55GMS players.</h1>
        <p className="mt-5 max-w-[600px] text-[18px] leading-7 text-gray-900">
          Run banner and video ads across every 55GMS site. Sign in with your 55GMS account, add credit, and launch your first campaign in a few minutes.
        </p>
        {error && <p role="alert" className="mt-6 max-w-[600px] rounded-sm border border-red-border bg-red-soft px-3 py-2 copy-14 text-red-text">{error}</p>}
        <div className="mt-8 flex flex-wrap items-center gap-4">
          {cta}
          {open && summary.minTopUpCents && <span className="copy-14 text-gray-900">Start with as little as {dollars(summary.minTopUpCents)}.</span>}
        </div>
      </section>

      <section aria-labelledby="why" className="border-t border-gray-400 py-14">
        <h2 id="why" className="heading-24">Why advertise here</h2>
        <div className="mt-8 grid gap-8 sm:grid-cols-2">
          {REASONS.map(([Icon, title, body]) => <div key={title} className="flex gap-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-md border border-gray-400 bg-background-100"><Icon size={18} strokeWidth={1.5} aria-hidden="true" /></span>
            <div><h3 className="heading-16">{title}</h3><p className="mt-1 copy-14 text-gray-900">{body}</p></div>
          </div>)}
        </div>
      </section>

      {open && summary.pricing && <section aria-labelledby="pricing" className="border-t border-gray-400 py-14">
        <h2 id="pricing" className="heading-24">Pricing</h2>
        <p className="mt-2 copy-14 text-gray-900">Price per 1,000 impressions (CPM). A campaign keeps the price it had when you submitted it.</p>
        <div className="mt-6 overflow-hidden rounded-lg border border-gray-400 bg-background-100">
          {formats.map(([key, name, body]) => <div key={key} className="flex items-center justify-between gap-4 border-t border-gray-400 px-5 py-4 first:border-t-0">
            <div><p className="font-medium">{name}</p><p className="copy-13 text-gray-900">{body}</p></div>
            <p className="shrink-0 heading-20 tabular-nums">{dollars(summary.pricing[key])}<span className="copy-13 font-normal text-gray-900"> CPM</span></p>
          </div>)}
        </div>
      </section>}

      <section aria-labelledby="how" className="border-t border-gray-400 py-14">
        <h2 id="how" className="heading-24">How it works</h2>
        <ol className="mt-8 grid gap-6 md:grid-cols-4">
          {STEPS.map(([title, body], i) => <li key={title} className="rounded-lg border border-gray-400 bg-background-100 p-5">
            <span className="grid size-7 place-items-center rounded-full bg-gray-1000 copy-13 font-medium text-background-100">{i + 1}</span>
            <h3 className="mt-4 heading-16">{title}</h3>
            <p className="mt-1 copy-14 text-gray-900">{body}</p>
          </li>)}
        </ol>
        {open && <div className="mt-10"><Button as="a" size="lg" variant="primary" trailingIcon={ArrowRight} href={signIn}>Get started</Button></div>}
      </section>

      <footer className="border-t border-gray-400 pt-8 copy-13 text-gray-900">
        Ads must follow the <Link to="/advertise/policy" className="underline">advertising policy</Link>. 55GMS staff sign in <Link to="/login" className="underline">here</Link>.
      </footer>
    </main>
  </div>;
}
