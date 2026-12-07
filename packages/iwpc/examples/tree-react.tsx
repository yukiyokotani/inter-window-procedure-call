import { useChildren, useCloseGuard, useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';

export function Editor() {
  const [dirty, setDirty] = useState(false);
  const iwpc = useIwpc();

  // Refuses close requests while there are unsaved changes.
  useCloseGuard(iwpc, () => !dirty);

  // This window's children, re-rendering when one joins or leaves.
  const children = useChildren(iwpc);

  return (
    <textarea
      onChange={() => setDirty(true)}
      placeholder={`${children.length} windows open from here`}
    />
  );
}
