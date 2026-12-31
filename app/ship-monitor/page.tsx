import type { Metadata } from 'next';
import ShipMonitor from '@/components/ShipMonitor';

export const metadata: Metadata = { title: '압력 모니터링' };

export default function ShipMonitorPage() {
  return <ShipMonitor />;
}
