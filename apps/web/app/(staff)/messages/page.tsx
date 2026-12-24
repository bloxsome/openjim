'use client';

import { MessageLog } from '@/components/messages';
import { Card } from '../../ui';

export default function MessagesPage() {
  return (
    <Card title="Log">
      <MessageLog />
    </Card>
  );
}
