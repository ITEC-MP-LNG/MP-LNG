import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ShipMonitor from '@/components/ShipMonitor';
import { SHIP_MONITOR_ENABLED } from '@/lib/shipMonitor';

export const metadata: Metadata = { title: '압력 모니터링' };

export default function ShipMonitorPage() {
  if (!SHIP_MONITOR_ENABLED) notFound();
  return <ShipMonitor />;
}
