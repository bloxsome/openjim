import { useRouter } from 'expo-router';
import { PersonSwitch } from '@/components/PersonSwitch';
import { Empty, Muted, Screen } from '@/components/ui';
import { useGym } from '@/lib/gym';

/** Chooses whom the app is about: the signed-in person, or a child they act for. */
export default function PersonScreen() {
  const { family } = useGym();
  const router = useRouter();
  return (
    <Screen>
      {family.children.length === 0 ? (
        <Empty title="You act for nobody else here">The gym can link you to your children, so that you can book and sign for them.</Empty>
      ) : (
        <>
          <PersonSwitch family={family} onChosen={() => (router.canGoBack() ? router.back() : router.replace('/schedule'))} />
          <Muted>The schedule, bookings, workouts, waivers and check-in code are then theirs. Your payment methods stay your own.</Muted>
        </>
      )}
    </Screen>
  );
}
