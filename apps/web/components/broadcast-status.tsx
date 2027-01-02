import type { Broadcast } from '@/lib/api';
import { Badge, type Tone } from '@/app/ui';

const statuses: Record<Broadcast['status'], [string, Tone]> = {
  preparing: ['Preparing', 'info'],
  sending: ['Sending', 'info'],
  done: ['Done', 'good'],
  canceled: ['Canceled', 'neutral'],
};
export const BroadcastStatus = ({ status }: { status: Broadcast['status'] }) => <Badge tone={statuses[status][1]}>{statuses[status][0]}</Badge>;
