import * as Linking from 'expo-linking';
import { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { toApiError, unwrap, type ApiError, type PaymentMethod, type PaymentOptions } from '@/lib/api';
import { useGym } from '@/lib/gym';
import { abandonHostedSetup, beginHostedSetup, isSafeHostedUrl, isWebPage, type SetupOrigin } from '@/lib/hostedSetup';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useAction } from '@/lib/useAction';
import { Button, Choice, ErrorNotice, Loading, Notice } from './ui';

/** Methods the development ("fake") payment provider accepts. Each one behaves as its label says when charged. */
const TEST_METHODS = [
  { id: 'pm_fake_ok', label: 'Test card: always succeeds' },
  { id: 'pm_fake_decline', label: 'Test card: always declined' },
  { id: 'pm_fake_insufficient_funds', label: 'Test card: insufficient funds' },
  { id: 'pm_fake_expired', label: 'Test card: expired' },
  { id: 'pm_fake_pending', label: 'Test bank debit: settles later' },
] as const;

interface Props {
  /** The screen showing this panel; the member is brought back to it after a provider-hosted form. */
  origin: SetupOrigin;
  onAdded: (method: PaymentMethod) => void | Promise<void>;
  /** Close the panel. Also called once the member has been sent to the provider's page. */
  onCancel: () => void;
}

/**
 * Where the provider's hosted form sends the member afterwards; it adds `setup=done` or
 * `setup=canceled`. In the installed app that is a link into the app. The web build has no
 * such link, so it is the page being looked at, minus the answer to any earlier attempt.
 */
function returnUrl(): string {
  if (Platform.OS !== 'web') return Linking.createURL('payment-methods');
  const here = new URL(window.location.href);
  here.searchParams.delete('setup');
  here.hash = '';
  return here.toString();
}

/**
 * Saves a payment method. Card details are never typed into this app: when the gym's
 * provider hosts its own form (the setup answer carries a `url`), the member is sent there
 * in the browser and <HostedSetupReturn> picks the method up when they come back.
 * A provider whose card fields only work inside a web page (Square) is used on the
 * member's page of the web app instead. That page has no link back into this app.
 */
export function AddPaymentMethod({ origin, onAdded, onCancel }: Props) {
  const styles = useStyles();
  const { api, me } = useSession();
  const { orgId } = useGym();
  const [openError, setOpenError] = useState<string | null>(null);
  const [options, setOptions] = useState<PaymentOptions>();
  const [optionsError, setOptionsError] = useState<ApiError | null>(null);
  const [choice, setChoice] = useState<string>(TEST_METHODS[0].id);
  const { busy, error, run } = useAction();

  useEffect(() => {
    let live = true;
    // Asking how this gym takes payments starts nothing at the provider; a form is only requested on press.
    unwrap(api.GET('/v1/my/orgs/{orgId}/payment-options', { params: { path: { orgId } } })).then(
      (data) => live && setOptions(data),
      (err: unknown) => live && setOptionsError(toApiError(err)),
    );
    return () => {
      live = false;
    };
  }, [api, orgId]);

  const save = () =>
    run('attach', async () => {
      // Registers the member with the provider; the test provider then accepts any of its test methods.
      await unwrap(api.POST('/v1/my/orgs/{orgId}/payment-methods/setup', { params: { path: { orgId } }, body: { kind: 'card' } }));
      const method = await unwrap(api.POST('/v1/my/orgs/{orgId}/payment-methods', { params: { path: { orgId } }, body: { providerMethodId: choice } }));
      await onAdded(method);
    });

  const openForm = () =>
    run('hosted', async () => {
      setOpenError(null);
      const userId = me?.user.id;
      if (!userId) return;
      const path = { orgId };
      const [url, methods] = await Promise.all([
        options?.webFormUrl ??
          unwrap(api.POST('/v1/my/orgs/{orgId}/payment-methods/setup', { params: { path }, body: { kind: 'card', returnUrl: returnUrl() } })).then(
            (started) => started.data.url,
          ),
        unwrap(api.GET('/v1/my/orgs/{orgId}/payment-methods', { params: { path } })),
      ]);
      const allowed = options?.webFormUrl ? isWebPage(url) : isSafeHostedUrl(url);
      if (!allowed || !url) {
        setOpenError('The payment provider sent a link this app will not open. Nothing was opened. Please ask at the front desk.');
        return;
      }
      await beginHostedSetup({ userId, orgId, origin, knownIds: methods.map((m) => m.id) });
      try {
        if (Platform.OS === 'web') window.location.assign(url);
        else await Linking.openURL(url);
      } catch {
        await abandonHostedSetup(false);
        setOpenError('Could not open the payment page in your browser. Please try again.');
        return;
      }
      onCancel();
    });

  const inBrowser = options?.hostedSetup === true || !!options?.webFormUrl;
  let content;
  if (options?.provider === null) {
    content = (
      <Notice title="Online payment is not set up">This gym does not take payments in the app yet. Please pay at the front desk.</Notice>
    );
  } else if (optionsError) {
    content = <ErrorNotice error={optionsError} />;
  } else if (!options) {
    content = <Loading label="Contacting the payment provider…" />;
  } else if (inBrowser) {
    content = (
      <>
        <Text style={styles.text}>
          {options.webFormUrl
            ? 'Your card is entered on the web page for members, which opens in your browser. Sign in there with the same account and add your card under Payment methods, then come back to this app yourself.'
            : "Your card is entered on the payment provider's secure page, which opens in your browser. This app never sees the card number. You come back here when you are done."}
        </Text>
        {openError ? <Notice tone="danger">{openError}</Notice> : null}
        <ErrorNotice error={error} />
        <Button label="Add card" busyLabel="Opening…" busy={busy === 'hosted'} onPress={openForm} />
      </>
    );
  } else if (options.provider !== 'fake') {
    content = (
      <Notice title="Card entry is not available yet">
        This gym takes payments through {options.provider}. Entering a card for that provider is not available in this build of the app. Please ask at
        the front desk.
      </Notice>
    );
  } else {
    content = (
      <>
        <Notice title="Test mode">This gym uses the test payment provider. No real card is involved and no money moves.</Notice>
        <View accessibilityRole="radiogroup" style={styles.choices}>
          {TEST_METHODS.map((m) => (
            <Choice key={m.id} label={m.label} detail={m.id} selected={choice === m.id} onPress={() => setChoice(m.id)} disabled={busy !== null} />
          ))}
        </View>
        <ErrorNotice error={error} />
        <Button label="Save test method" busyLabel="Saving…" busy={busy === 'attach'} onPress={save} />
      </>
    );
  }

  return (
    <View style={styles.panel}>
      <Text accessibilityRole="header" style={styles.title}>
        Add a payment method
      </Text>
      {content}
      <Button label={options?.provider === 'fake' || inBrowser ? 'Cancel' : 'Close'} variant="link" onPress={onCancel} disabled={busy !== null} />
    </View>
  );
}

const useStyles = makeStyles(({ color, radius, space, font }) => ({
  panel: { backgroundColor: color.surface, borderColor: color.border, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  title: { fontSize: font.size.md, fontWeight: '700', color: color.text },
  text: { fontSize: font.size.md, color: color.text, lineHeight: 21 },
  choices: { gap: space.sm },
}));
