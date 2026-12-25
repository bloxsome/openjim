import { Redirect } from 'expo-router';

/** Bookings used to be a tab of their own; their old address leads to where they are now. */
export default function BookingsRedirect() {
  return <Redirect href={{ pathname: '/schedule', params: { view: 'bookings' } }} />;
}
