import { Badge } from '../../ui/Badge.jsx';

const reviews = {
  approved: ['Approved', 'green'], in_review: ['In review', 'blue'], changes_requested: ['Changes requested', 'amber'],
  draft: ['Draft', 'gray'], rejected: ['Rejected', 'red'],
};

export default function ReviewBadge({ status, note }) {
  const [text, tone] = reviews[status] || [status, 'gray'];
  return <span title={note || undefined}><Badge tone={tone}>{text}</Badge></span>;
}
