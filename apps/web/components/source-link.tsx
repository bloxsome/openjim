/** The license gives everyone who uses this installation its source. The server knows where that is. */
export const SourceLink = () => (
  <a href="/v1/source" target="_blank" rel="noreferrer" className="text-muted underline hover:text-text">
    Source code
  </a>
);

export const SourceFooter = () => (
  <footer className="mt-10 text-center text-xs">
    <SourceLink />
  </footer>
);
