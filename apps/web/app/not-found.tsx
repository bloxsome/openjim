import { LinkButton } from './ui';

export default function NotFoundPage() {
  return (
    <main className="mx-auto max-w-md space-y-4 px-4 py-8">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted">There is no page at this address. Check the link, or go on from the start page.</p>
      <LinkButton href="/">Go to the start page</LinkButton>
    </main>
  );
}
