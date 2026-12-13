import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  details: string;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public declare props: Readonly<ErrorBoundaryProps>;
  public declare setState: (
    state:
      | ErrorBoundaryState
      | ((prevState: Readonly<ErrorBoundaryState>, props: Readonly<ErrorBoundaryProps>) => ErrorBoundaryState | Pick<ErrorBoundaryState, keyof ErrorBoundaryState> | null)
      | Pick<ErrorBoundaryState, keyof ErrorBoundaryState>
      | null,
    callback?: () => void
  ) => void;

  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    details: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let parsedMessage = error.message || 'An unexpected application error occurred.';
    let details = error.stack || '';

    try {
      const parsed = JSON.parse(error.message);
      if (parsed && typeof parsed === 'object' && parsed.error) {
        parsedMessage = `Database access error (${parsed.operationType || 'operation'} on ${parsed.path || 'collection'}): ${parsed.error}`;
        details = JSON.stringify(parsed, null, 2);
      }
    } catch {
      // Standard error message
    }

    return {
      hasError: true,
      errorMessage: parsedMessage,
      details,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Application ErrorBoundary caught an error:', error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '', details: '' });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
          <div className="max-w-lg w-full bg-slate-900 border border-red-500/40 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400 shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg font-black uppercase tracking-tight text-white">
                  System Recovery Mode
                </h1>
                <p className="text-xs text-slate-400">
                  SWED WOOD WORK MANAGEMENT SYSTEM
                </p>
              </div>
            </div>

            <div className="bg-red-950/50 border border-red-500/30 rounded-2xl p-4 text-xs text-red-200 leading-relaxed">
              <p className="font-bold text-red-100 mb-1">Something interrupted this view:</p>
              <p className="break-words">{this.state.errorMessage}</p>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">
              Your saved local records remain safely stored in browser storage. Try returning to the screen or reloading the system.
            </p>

            {this.state.details && (
              <details className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 text-[11px] text-slate-400">
                <summary className="cursor-pointer font-bold text-slate-300">Technical Details</summary>
                <pre className="mt-2 whitespace-pre-wrap break-all font-mono text-[10px] text-slate-400 max-h-40 overflow-y-auto">
                  {this.state.details}
                </pre>
              </details>
            )}

            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="flex-1 py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer border border-slate-700"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Try Again</span>
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="flex-1 py-2.5 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Reload App</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
