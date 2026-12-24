'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { api, type CommerceStatus, type Product } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';

const Status = createContext<CommerceStatus | undefined>(undefined);

/** The till outside OpenJim that this gym sells at too, if any. Read again on every page of the shop, because it is set up on one of them. */
export function useCommerceStatus(allowed: boolean, page: string): CommerceStatus | undefined {
  const { orgId } = useStaff();
  return useLoad<CommerceStatus>(allowed ? () => api.GET('/v1/orgs/{orgId}/commerce', { params: { path: { orgId } } }) : null, [orgId, page]).data;
}

export function CommerceProvider({ status, children }: { status: CommerceStatus | undefined; children: ReactNode }) {
  return <Status value={status}>{children}</Status>;
}

/** For pages of the shop: what an outside till is called, and what it counts. */
export function useCommerce() {
  const status = useContext(Status);
  return {
    nameOf: (provider: string) => status?.available.find((a) => a.provider === provider)?.displayName ?? provider,
    countedElsewhere: (product: Product, locationId: string) => product.keptIn !== null && !!status?.connection?.locations.some((l) => l.locationId === locationId),
  };
}
