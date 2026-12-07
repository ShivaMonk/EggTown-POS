import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error?.message || 'Unexpected error occurred.' };
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      let parsedMsg = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage);
        if (parsed?.error) {
          parsedMsg = `Permission or data error on ${parsed.path || 'database'} (${parsed.operationType || 'operation'}): ${parsed.error}`;
        }
      } catch {
        // Keep raw message
      }

      return (
        <div className="flex min-h-screen items-center justify-center bg-[#0B162C] p-6 text-white">
          <div className="w-full max-w-lg rounded-xl border border-white/15 bg-[#132347] p-8">
            <div className="flex items-center gap-3 text-[#F5B700]">
              <AlertTriangle className="h-6 w-6" />
              <h2 className="font-display text-xl font-bold">Application Notice</h2>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-slate-200">{parsedMsg}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                window.location.reload();
              }}
              className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#F5B700] px-4 py-2.5 text-sm font-semibold text-[#0B162C] hover:bg-[#FFD13B]"
            >
              <RefreshCw className="h-4 w-4" />
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
