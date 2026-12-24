import { useCallback, useState } from "react";

/** One write's saving state and the words its screen shows about it. */
export interface Write {
  readonly saving: boolean;
  readonly message: string | undefined;
  readonly write: (send: () => Promise<string | undefined>, failed: string) => Promise<void>;
}

/**
 * Runs one write for a screen, holding its saving state and message. `send()` answers the words to show
 * for a refused write, or `undefined` when it succeeded; a throw shows `failed`.
 */
export function useWrite(): Write {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  const write = useCallback(async (send: () => Promise<string | undefined>, failed: string) => {
    setSaving(true);
    setMessage(undefined);
    try {
      const refusal = await send();
      if (refusal !== undefined) setMessage(refusal);
    } catch {
      setMessage(failed);
    } finally {
      setSaving(false);
    }
  }, []);
  return { saving, message, write };
}
