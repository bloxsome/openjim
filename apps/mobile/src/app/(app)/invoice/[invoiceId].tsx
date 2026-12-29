import { useLocalSearchParams, useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { Badge, Button, Card, Empty, ErrorNotice, Loading, Muted, Row, Screen } from '@/components/ui';
import { toApiError, unwrap } from '@/lib/api';
import { dateIn, invoiceTone, money, statusLabel, taxLabel } from '@/lib/format';
import { useGym } from '@/lib/gym';
import { useSession } from '@/lib/session';
import { makeStyles } from '@/lib/theme';
import { useQuery } from '@/lib/useQuery';

export default function InvoiceScreen() {
  const styles = useStyles();
  const { invoiceId } = useLocalSearchParams<{ invoiceId: string }>();
  const { api } = useSession();
  const { orgId, gym } = useGym();
  const router = useRouter();
  const query = useQuery(`invoice:${orgId}:${invoiceId}`, () =>
    unwrap(api.GET('/v1/my/orgs/{orgId}/invoices/{invoiceId}', { params: { path: { orgId, invoiceId } } })).catch((err: unknown) => {
      if (toApiError(err).status === 404) return null;
      throw err;
    }),
  );

  if (query.loading) return <Loading />;
  const invoice = query.data;
  if (!invoice) {
    return (
      <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
        <ErrorNotice error={query.error} />
        {query.error ? null : <Empty title="This invoice does not exist">Your invoices are listed under Membership.</Empty>}
        <Button label="Back to membership" variant="secondary" onPress={() => router.navigate('/membership')} />
      </Screen>
    );
  }
  const amount = (minor: number) => money(minor, invoice.currency);
  const refunded = invoice.payments.reduce((sum, p) => sum + p.refundedAmount, 0);
  const refundedTax = invoice.payments.reduce((sum, p) => sum + p.refundedTaxAmount, 0);

  return (
    <Screen refreshing={query.refreshing} onRefresh={() => void query.refresh()}>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={styles.title}>
          {amount(invoice.amount)}
        </Text>
        <Badge label={statusLabel(invoice.status)} tone={invoiceTone[invoice.status]} />
      </View>
      <Muted>{dateIn(invoice.createdAt, gym.timezone)}</Muted>
      <ErrorNotice error={query.error} />
      {invoice.payer ? (
        <Card>
          <Row label="For" value={invoice.personName ?? ''} />
          <Row label="Paid by" value={invoice.payer.name} />
        </Card>
      ) : null}
      <Card>
        {invoice.lines.map((line) => (
          <View key={line.id} style={styles.line}>
            <View style={styles.lineText}>
              <Text style={styles.name}>{line.description}</Text>
              <Muted>
                {line.quantity === 1 ? '' : `${line.quantity} × `}
                {amount(line.unitAmount)}
                {line.tax ? ` · ${line.tax.inclusive ? 'includes' : 'plus'} ${amount(line.taxAmount)} ${taxLabel(line.tax)}` : ''}
              </Muted>
              {line.discountAmount > 0 ? (
                <Muted>
                  {amount(line.discountAmount)} off{line.discountReason ? `: ${line.discountReason}` : ''}
                </Muted>
              ) : null}
              {line.returnedQuantity > 0 ? <Muted>{line.returnedQuantity} returned</Muted> : null}
            </View>
            <Text style={styles.name}>{amount(line.amount)}</Text>
          </View>
        ))}
      </Card>
      <Card>
        {invoice.taxAmount !== 0 ? (
          <>
            <Row label="Before tax" value={amount(invoice.amount - invoice.taxAmount)} />
            <Row label="Tax" value={amount(invoice.taxAmount)} />
          </>
        ) : null}
        <Row label="Total" value={amount(invoice.amount)} />
        {refunded > 0 ? <Row label="Refunded" value={refundedTax > 0 ? `${amount(refunded)}, including ${amount(refundedTax)} tax` : amount(refunded)} /> : null}
      </Card>
    </Screen>
  );
}

const useStyles = makeStyles(({ color, space, type, font }) => ({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  title: { ...type.title, color: color.text },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  lineText: { flex: 1, gap: 2 },
  name: { fontSize: font.size.md, fontWeight: '600', color: color.text },
}));
