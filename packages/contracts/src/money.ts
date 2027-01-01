/**
 * How many decimals amounts of a currency are stored with, for every currency a gym can choose. `Intl` answers this too,
 * but differently from one version of Node.js or a browser to the next, and then the server and the apps disagree on what
 * a stored number means.
 *
 * The numbers are how amounts have been typed in and shown so far, so that what is stored keeps its meaning. They are not
 * ISO 4217, which has decimals for currencies whose small coins are gone, such as COP and IDR. The exception is HUF: recent
 * browsers showed it without decimals, while Stripe charged the stored number in hundredths.
 *
 * Changing a number changes what every stored amount in that currency is worth. A payment provider that counts in other units
 * converts in its adapter.
 */
const BY_DECIMALS = {
  0: 'AFN ALL BIF CLP COP DJF GNF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP MGA MMK PKR PYG RWF SOS SYP UGX VND VUV XAF XOF XPF YER',
  2:
    'AED AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY CRC CUP CVE CZK DKK DOP DZD ' +
    'EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF ILS INR JMD KES KGS KHR KYD KZT LKR LRD LSL MAD MDL MKD MNT ' +
    'MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SRD ' +
    'SSP STN SVC SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD XCG ZAR ZMW ZWG',
  3: 'BHD JOD KWD LYD OMR TND',
};

const DECIMALS: ReadonlyMap<string, number> = new Map(
  Object.entries(BY_DECIMALS).flatMap(([decimals, codes]) => codes.split(' ').map((code) => [code, Number(decimals)] as const)),
);

/** ISO 4217 codes of the currencies a gym can have its prices in. */
export const CURRENCIES: readonly string[] = [...DECIMALS.keys()].sort();

/** Decimals of an amount in this currency: 2 for USD, 0 for JPY, 3 for KWD. */
export const currencyDigits = (currency: string): number => DECIMALS.get(currency) ?? 2;

/** Minor units as a plain decimal, such as 4900 to "49.00", worked out on the digits and never on a float. */
export function minorToDecimal(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const text = String(Math.abs(Math.trunc(minor))).padStart(digits + 1, '0');
  return `${minor < 0 ? '-' : ''}${digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text}`;
}

const formats = new Map<string, Intl.NumberFormat>();

/** Minor units as an amount for people, such as "$49.00" or "¥4,900". Without a locale, as the device writes it. */
export function formatMoney(minor: number, currency: string, locale?: string): string {
  const digits = currencyDigits(currency);
  try {
    // Made once: making one takes many times as long as using it.
    const key = `${locale} ${currency}`;
    let format = formats.get(key);
    if (!format) formats.set(key, (format = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits })));
    return format.format(minor / 10 ** digits);
  } catch {
    // Plans made before currencies were checked can have any three characters.
    return `${minorToDecimal(minor, currency)} ${currency}`;
  }
}
