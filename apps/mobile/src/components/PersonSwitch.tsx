import { useSession } from '@/lib/session';
import type { FamilyAtGym } from '@/lib/family';
import { Segments } from './Segments';

const ME = 'me';

/** Switches the whole app between the signed-in person and the children they act for. Nothing for those who act for nobody. */
export function PersonSwitch({ family, onChosen }: { family: FamilyAtGym; onChosen?: () => void }) {
  const { me } = useSession();
  if (family.children.length === 0) return null;
  return (
    <Segments
      label="Show and book for"
      options={[{ id: ME, name: `${me?.user.name ?? ''} (me)` }, ...family.children.map((c) => ({ id: c.personId, name: c.firstName }))]}
      value={family.child?.personId ?? ME}
      onChange={(id) => {
        onChosen?.();
        void family.choose(id === ME ? undefined : id);
      }}
    />
  );
}
