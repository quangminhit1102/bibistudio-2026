import { useEffect, useState, type ReactNode } from "react";

export function LocaleStartup({
  initialize,
}: {
  initialize: (isCurrent: () => boolean) => Promise<ReactNode>;
}) {
  const [attempt, setAttempt] = useState(0);
  const [content, setContent] = useState<ReactNode>(null);
  const [error, setError] = useState<Error>();
  useEffect(() => {
    let current = true;
    setError(undefined);
    initialize(() => current).then(
      (value) => {
        if (current) setContent(value);
      },
      (cause) => {
        if (current) setError(cause instanceof Error ? cause : new Error(String(cause)));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt, initialize]);
  if (error)
    return (
      <div role="alert">
        <p>{error.message}</p>
        <button onClick={() => setAttempt((value) => value + 1)}>↻</button>
      </div>
    );
  return content;
}
