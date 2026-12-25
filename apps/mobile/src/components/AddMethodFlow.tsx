import type { PaymentMethod } from '@/lib/api';
import { clearSetupOutcome, type SetupOrigin } from '@/lib/hostedSetup';
import { AddPaymentMethod } from './AddPaymentMethod';
import { HostedSetupReturn, useHostedSetupPending } from './HostedSetupReturn';
import { Button } from './ui';

interface Props {
  origin: SetupOrigin;
  /** Whether the panel for adding a method is open. The screen keeps this: it holds back its own button meanwhile. */
  adding: boolean;
  onAdding: (adding: boolean) => void;
  /** On the button that opens the panel. */
  label: string;
  disabled: boolean;
  /** A method was saved on the provider's page and the member is back. */
  onSaved: (method: PaymentMethod) => void;
  /** A method was saved in the panel. */
  onAdded: (method: PaymentMethod) => void | Promise<void>;
}

/** "Add payment method" for a screen: the button, the panel it opens, and what the provider's page answered. */
export function AddMethodFlow({ origin, adding, onAdding, label, disabled, onSaved, onAdded }: Props) {
  const awaitingProvider = useHostedSetupPending();
  return (
    <>
      <HostedSetupReturn onSaved={onSaved} />
      {awaitingProvider ? null : adding ? (
        <AddPaymentMethod origin={origin} onCancel={() => onAdding(false)} onAdded={onAdded} />
      ) : (
        <Button
          label={label}
          variant="secondary"
          disabled={disabled}
          onPress={() => {
            clearSetupOutcome();
            onAdding(true);
          }}
        />
      )}
    </>
  );
}
