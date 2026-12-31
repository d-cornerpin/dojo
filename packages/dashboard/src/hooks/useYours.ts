import { useEffect, useState } from 'react';
import type { ActivityItem } from '@dojo/shared';
import { useActivity } from '../components/ActivityProvider';
import { getActivity } from '../lib/api';

/** What waits on the owner, from Activity's own list: asked again whenever that changes. */
export function useYours(): ActivityItem[] {
  const activity = useActivity();
  const [items, setItems] = useState<ActivityItem[]>([]);
  useEffect(() => {
    let current = true;
    void getActivity('yours', '').then((r) => { if (current && r.ok) setItems(r.data.items); });
    return () => { current = false; };
  }, [activity]);
  return items;
}
