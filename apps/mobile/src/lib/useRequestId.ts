import { isOver, RequestId } from '@openjim/api-client';
import { uuid } from 'expo';
import { useState } from 'react';
import { toApiError } from './api';

/** The id of a command that must not be done twice, by the rule both apps share. */
export function useRequestId() {
  const [request] = useState(() => new RequestId(() => uuid.v4()));
  return {
    idFor: request.idFor,
    /** Hears why it failed, and says whether that was a clear answer, so that the next try is a new request. */
    failed: (err: unknown): boolean => {
      const { status, code } = toApiError(err);
      request.answered(status, code);
      return isOver(status, code);
    },
  };
}
