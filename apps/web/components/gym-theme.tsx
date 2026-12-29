import { themeCss } from '@openjim/ui';

/**
 * Gives the page the gym's own color for as long as this is on it, over the default of the root layout. Nothing but a hex
 * color gets into the stylesheet: `themeCss` takes anything else for the default.
 */
export const GymTheme = ({ color }: { color: string | null | undefined }) => (color ? <style>{themeCss(color)}</style> : null);
