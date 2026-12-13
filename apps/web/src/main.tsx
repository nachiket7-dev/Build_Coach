import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import './app.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 } },
});

class InstrumentErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Build Coach UI ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--chassis)] p-6 text-[var(--ink)]">
        <div className="hw-panel max-w-md w-full p-6 space-y-4">
          <div className="font-mono text-[11px] font-semibold text-[var(--signal-crimson)]">
            SYS.FAULT // DISPLAY MODULE
          </div>
          <h1 className="text-xl font-bold tracking-tight">Something interrupted the interface</h1>
          <p className="text-xs text-[var(--ink-2)] leading-relaxed">
            {this.state.error.message || 'An unexpected UI fault or outdated asset chunk occurred.'}
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="hw-key-primary px-4 py-2 font-mono text-xs font-semibold"
            >
              RELOAD INSTRUMENT
            </button>
            <a
              href="/"
              className="hw-key inline-flex items-center px-4 py-2 font-mono text-xs font-medium"
            >
              RETURN HOME
            </a>
          </div>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <InstrumentErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </InstrumentErrorBoundary>
  </StrictMode>,
);
