import { Link } from 'react-router';
import { PageHeader } from '../../ui/Misc.jsx';

export default function Policy() {
  return <main className="mx-auto max-w-2xl px-5 py-8">
    <Link to="/advertise/start" className="copy-14 text-blue-text">55GMS Ads</Link>
    <PageHeader title="Advertising policy" />
    <div className="space-y-6 copy-14">
      <section><h2 className="mb-2 heading-16">Audience and content</h2>
        <p>Ads and their landing pages must be suitable for a young audience. We prohibit gambling, cryptocurrency promotions, adult content, weapons, misleading claims, malware, and political advertising.</p></section>
      <section><h2 className="mb-2 heading-16">Review</h2>
        <p>We review uploaded creatives and campaign destinations before they can serve. New creatives and changes to an approved destination require review.</p></section>
      <section><h2 className="mb-2 heading-16">Audio ads</h2>
        <p>Audio ads play between songs in 55GMS Music and must be 5 to 30 seconds long. We match their loudness to the music. They may not imitate alarms, sirens, phone notifications, or system sounds, and a person listens to every audio ad before it runs. An audio ad is clickable only when it has a companion image.</p></section>
      <section><h2 className="mb-2 heading-16">How impressions are billed</h2>
        <p>We charge a fixed price per thousand impressions. For banners, a signed impression beacon counts once after duplicate events and bot traffic are filtered. For first-party video and audio, playback starting counts as one impression. Completing a rewarded video carries no additional charge. Billing does not measure viewability.</p></section>
    </div>
  </main>;
}
