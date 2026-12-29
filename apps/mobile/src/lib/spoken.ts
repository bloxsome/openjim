/**
 * What a control is called: the text shown on it, in the order it is shown, and then anything more. People who control the phone
 * by voice say what they see, and a name that words it differently is not found.
 */
export const spoken = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(', ');
