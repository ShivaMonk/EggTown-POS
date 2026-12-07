import React from 'react';
import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-[#0B162C] px-3.5 py-2 text-xs font-medium text-[#F5B700] shadow-lg border border-[#F5B700]/30">
      <WifiOff className="h-4 w-4" />
      <span>Offline Mode — Cached menu loaded; live sync resumes when online.</span>
    </div>
  );
};
