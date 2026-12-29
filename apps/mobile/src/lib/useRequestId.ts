import { RequestId } from '@openjim/api-client';
import { uuid } from 'expo';
import { useState } from 'react';
import { toApiError } from './api';

/** The id of a command that must not be done twice, by the rule both apps share. */
export function useRequestId() {
  const [request] = useState(() => new RequestId(() => uuid.v4()));
  return {
    idFor: request.idFor,
    /** Hears why it failed, and says whether it is now known how every try went. */
    failed: (err: unknown): boolean => {
      const { status, code } = toApiError(err);
      return request.answered(status, code);
    },
    startOver: request.startOver,
  };
}
