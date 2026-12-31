// Choix de plusieurs messages à la fois, dans une conversation.
import { create } from 'zustand';
import { toast } from './store';

export const useChoose = create<{ channel: number | null; ids: number[] }>(() => ({ channel: null, ids: [] }));
export const startChoose = (channel: number, id: number) => useChoose.setState({ channel, ids: [id] });
export const stopChoose = () => useChoose.setState({ channel: null, ids: [] });
export function toggleChoose(id: number) {
  const { ids } = useChoose.getState();
  if (!ids.includes(id) && ids.length >= 100) return toast('100 messages au maximum', 'error');
  useChoose.setState({ ids: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] });
}
