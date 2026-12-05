import { useRef, useState } from 'react';

/**
 * A count that handlers (which run outside render) can change and read back:
 * `add` returns the new count, which a state updater cannot.
 */
export function useCounter(): {
  count: number;
  add: (by: number) => number;
} {
  const total = useRef(0);
  const [count, setCount] = useState(0);
  const [add] = useState(() => (by: number) => {
    total.current = Math.max(0, total.current + by);
    setCount(total.current);
    return total.current;
  });
  return { count, add };
}
