import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : 'An unexpected error occurred while loading Tonygists Keep.';
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo): void {
    console.error('Tonygists Keep UI error:', error, errorInfo);
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleResetAndReload = (): void => {
    try {
      localStorage.removeItem('tgk_admin_session_token');
      sessionStorage.clear();
    } catch {
      // Ignore storage access errors
    }
    window.location.href = '/';
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] dark:bg-[#121318] text-slate-900 dark:text-slate-100 p-4 sm:p-6">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-800 shadow-lg p-6 sm:p-8 text-center space-y-5">
          <div className="flex justify-center">
            <img
              src="/assets/aistudio/Screenshot_20261113-102604_174223c0.jpg"
              alt="Tonygists Keep"
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-2xl object-cover shadow-sm"
            />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              Something interrupted Tonygists Keep
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Your notes remain safely stored in your account. Reload the page to continue.
            </p>
            {this.state.errorMessage && (
              <p className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 break-words">
                {this.state.errorMessage}
              </p>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="px-5 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-semibold shadow-sm transition-colors"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium text-slate-700 dark:text-slate-200 transition-colors"
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    );
  }
}
