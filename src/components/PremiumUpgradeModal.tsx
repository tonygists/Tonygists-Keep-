import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Crown,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  Mic,
  PenTool,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type { EntitlementState } from '../types';

export interface PaymentVerificationBanner {
  status: 'verifying' | 'success' | 'failed';
  message: string;
}

interface PremiumUpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  entitlement: EntitlementState;
  userEmail: string;
  initialTab?: 'upgrade' | 'pin';
  paymentBanner?: PaymentVerificationBanner | null;
  onAccessUpdated: (access: EntitlementState) => void;
  onClearPaymentBanner?: () => void;
}

export const PremiumUpgradeModal: React.FC<PremiumUpgradeModalProps> = ({
  isOpen,
  onClose,
  entitlement,
  userEmail,
  initialTab = 'upgrade',
  paymentBanner = null,
  onAccessUpdated,
  onClearPaymentBanner,
}) => {
  const [activeTab, setActiveTab] = useState<'upgrade' | 'pin'>(initialTab);
  const [pinInput, setPinInput] = useState('');
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [submittingCancel, setSubmittingCancel] = useState(false);
  const [submittingPin, setSubmittingPin] = useState(false);
  const [restoringPurchase, setRestoringPurchase] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<{ title: string; detail: string } | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setErrorMsg(null);
      setPaymentError(null);
      setSuccessMsg(null);
      setPinInput('');
    }
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const isAdmin = Boolean(entitlement.isAdmin || entitlement.tier === 'admin');
  const isPaidPremium = entitlement.tier === 'premium' && entitlement.hasPremiumAccess;

  const formatPaymentError = (raw?: string): { title: string; detail: string } => {
    if (!raw) {
      return {
        title: 'Unable to initialize payment',
        detail: "We couldn't initialize your payment at this time. Please try again shortly or check your network connection.",
      };
    }
    const lower = raw.toLowerCase();
    if (lower.includes('prepare') || lower.includes('cannot read propert') || lower.includes('undefined') || lower.includes('typeerror')) {
      return {
        title: 'Unable to initialize payment',
        detail: "We couldn't initialize your payment at this time. Please try again shortly or check your network connection.",
      };
    }
    if (lower.includes('missing paystack_secret_key') || lower.includes('not yet configured')) {
      return {
        title: 'Payment Gateway Configuration',
        detail: 'Paystack payments are not yet configured on this server. Please contact support or enter an Admin PIN.',
      };
    }
    if (lower.includes('verified google account email is required')) {
      return {
        title: 'Google Account Required',
        detail: 'A verified Google account email address is required to subscribe to Tonygists Keep Premium.',
      };
    }
    return {
      title: 'Unable to initialize payment',
      detail: raw.length > 250 ? "We couldn't complete the payment request right now. Please try again shortly." : raw,
    };
  };

  const handleStartPaystack = async () => {
    setErrorMsg(null);
    setPaymentError(null);
    setSuccessMsg(null);
    setSubmittingCheckout(true);
    try {
      const res = await api.initializeBillingCheckout(window.location.origin);
      if (!res.authorizationUrl) {
        throw new Error('Paystack did not return a checkout URL. Please verify server billing settings.');
      }
      window.location.href = res.authorizationUrl;
    } catch (err: any) {
      setPaymentError(formatPaymentError(err?.message));
      setSubmittingCheckout(false);
    }
  };

  const handleRestorePurchase = async () => {
    setErrorMsg(null);
    setPaymentError(null);
    setSuccessMsg(null);
    setRestoringPurchase(true);
    try {
      const res = await api.restoreBillingPurchase();
      onAccessUpdated(res.access);
      if (res.restored) {
        setSuccessMsg(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to restore purchases at this time. Please verify your connection.');
    } finally {
      setRestoringPurchase(false);
    }
  };

  const handleCancelSubscription = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmittingCancel(true);
    try {
      const res = await api.cancelBillingSubscription();
      onAccessUpdated(res.access);
      setSuccessMsg(res.message || 'Your Paystack subscription has been cancelled.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not cancel subscription');
    } finally {
      setSubmittingCancel(false);
    }
  };

  const handleVerifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pinInput.trim();
    if (!trimmed) {
      setErrorMsg('Enter your administrator PIN.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmittingPin(true);
    try {
      const res = await api.verifyAdminPin(trimmed);
      onAccessUpdated(res.access);
      setPinInput('');
      setSuccessMsg('Administrator access unlocked. All premium features and admin controls are enabled.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Invalid administrator PIN');
    } finally {
      setSubmittingPin(false);
    }
  };

  const handleLockPin = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmittingPin(true);
    try {
      const res = await api.lockAdminPin();
      onAccessUpdated(res.access);
      setSuccessMsg('Administrator PIN session locked.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to lock admin session');
    } finally {
      setSubmittingPin(false);
    }
  };

  const monthlyPrice = entitlement.monthlyPriceNgn || 1000;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[92vh] rounded-3xl bg-white dark:bg-[#1C1E26] border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800 bg-gradient-to-r from-amber-500/10 via-orange-500/5 to-transparent">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-slate-950 flex items-center justify-center shadow-sm">
              <Crown className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display font-bold text-base sm:text-lg leading-tight">
                Tonygists Keep Premium
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {userEmail || 'Manage plan & media capabilities'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upgrade modal"
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="px-5 pt-3 flex items-center gap-2 border-b border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              setActiveTab('upgrade');
              setErrorMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors ${
              activeTab === 'upgrade'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            Subscription Plan
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('pin');
              setErrorMsg(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 flex items-center gap-1.5 transition-colors ${
              activeTab === 'pin'
                ? 'border-purple-600 text-purple-700 dark:text-purple-300'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            Admin PIN Access
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Payment Callback Banner */}
          {paymentBanner && (
            <div
              className={`rounded-2xl border p-3.5 flex items-start gap-2.5 text-xs ${
                paymentBanner.status === 'verifying'
                  ? 'border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                  : paymentBanner.status === 'success'
                    ? 'border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800 text-red-700 dark:text-red-300'
              }`}
            >
              {paymentBanner.status === 'verifying' ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />
              ) : paymentBanner.status === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span className="flex-1 font-medium leading-relaxed">{paymentBanner.message}</span>
              {onClearPaymentBanner && paymentBanner.status !== 'verifying' && (
                <button
                  type="button"
                  onClick={onClearPaymentBanner}
                  className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {paymentError && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 dark:border-red-900/80 bg-red-50/95 dark:bg-red-950/50 p-4 text-xs text-red-800 dark:text-red-200 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-1">
                  <div className="font-semibold text-sm leading-tight text-red-950 dark:text-red-100">
                    {paymentError.title}
                  </div>
                  <p className="text-xs text-red-700 dark:text-red-300 leading-relaxed">
                    {paymentError.detail}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 pt-0.5 pl-6.5">
                <button
                  type="button"
                  onClick={handleStartPaystack}
                  disabled={submittingCheckout}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold text-xs inline-flex items-center gap-1.5 transition disabled:opacity-60"
                >
                  {submittingCheckout && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Retry Payment
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentError(null)}
                  className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-100/60 dark:hover:bg-red-900/40 font-semibold text-xs"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {activeTab === 'upgrade' ? (
            <div className="space-y-4">
              {/* Current Access Card */}
              {(isAdmin || isPaidPremium) && (
                <div className="rounded-2xl border border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/25 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-sm text-emerald-800 dark:text-emerald-200">
                      <ShieldCheck className="w-4 h-4" />
                      <span>{entitlement.label}</span>
                    </div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-600 text-white">
                      Active
                    </span>
                  </div>
                  <p className="text-xs text-emerald-700 dark:text-emerald-300">
                    {isAdmin
                      ? 'Unrestricted access to all image attachments, audio recording, Cloudflare R2 cloud sync, and administrator controls without payment.'
                      : 'Your Paystack subscription is active. All image uploads and voice recording features are unlocked across web and Android.'}
                  </p>
                  {isPaidPremium && entitlement.subscription?.nextBillingDate && (
                    <p className="text-[11px] text-emerald-700/90 dark:text-emerald-300/90 tabular-nums">
                      Next renewal: {new Date(entitlement.subscription.nextBillingDate).toLocaleDateString()}
                    </p>
                  )}
                  {isPaidPremium && (
                    <div className="pt-1 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCancelSubscription}
                        disabled={submittingCancel}
                        className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {submittingCancel && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Cancel Auto-Renewal
                      </button>
                      <button
                        type="button"
                        onClick={handleRestorePurchase}
                        disabled={restoringPurchase}
                        className="px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/50 dark:hover:bg-emerald-950/40 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                      >
                        {restoringPurchase ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        <span>Sync Subscription Status</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Plan Pricing Card */}
              <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/60 bg-gradient-to-br from-[#FFFBEB] via-white to-[#FFF7ED] dark:from-[#231F18] dark:via-[#1C1E26] dark:to-[#1F1A17] p-5 space-y-4">
                <div className="flex items-baseline justify-between gap-3">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
                      <Sparkles className="w-3.5 h-3.5" />
                      Monthly Membership
                    </div>
                    <h3 className="font-display text-lg font-bold mt-1">
                       Unlock Image &amp; Audio Cloud Notes
                    </h3>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-display text-2xl font-black text-slate-900 dark:text-white tabular-nums">
                      &#8358;{monthlyPrice.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      per month · Paystack
                    </div>
                  </div>
                </div>

                <ul className="space-y-2.5 text-xs sm:text-sm">
                  <li className="flex items-start gap-2.5">
                    <ImageIcon className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
                    <span>
                      <strong className="font-semibold">Unlimited Image Uploads &amp; Camera Capture</strong> — Store high-resolution photos &amp; web thumbnails on Cloudflare R2 CDN.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Mic className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0 mt-0.5" />
                    <span>
                      <strong className="font-semibold">Voice Memos &amp; Audio Attachments</strong> — Record audio directly in notes or upload audio files seamlessly.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <PenTool className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      <strong className="font-semibold">Always Free</strong> — Text notes, checklists, labels, reminders, and hand drawings remain 100% free forever.
                    </span>
                  </li>
                </ul>

                {!entitlement.hasPremiumAccess && (
                  <div className="pt-1 space-y-3">
                    <button
                      type="button"
                      onClick={handleStartPaystack}
                      disabled={submittingCheckout}
                      className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-orange-500 via-amber-500 to-orange-500 hover:from-orange-600 hover:to-amber-600 text-white font-display font-bold text-sm shadow-lg shadow-orange-500/25 flex items-center justify-center gap-2 transition disabled:opacity-60"
                    >
                      {submittingCheckout ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Connecting to Paystack...</span>
                        </>
                      ) : (
                        <>
                          <Crown className="w-4 h-4" />
                          <span>Subscribe Now — &#8358;{monthlyPrice.toLocaleString()}/month</span>
                        </>
                      )}
                    </button>
                    <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                      Secured by Paystack · Verified server-side via transaction API &amp; webhook · Cancel anytime
                    </p>

                    <div className="pt-2 flex items-center justify-between border-t border-amber-200/50 dark:border-slate-800 text-xs">
                      <span className="text-slate-500 dark:text-slate-400">Already paid or subscribed?</span>
                      <button
                        type="button"
                        onClick={handleRestorePurchase}
                        disabled={restoringPurchase}
                        className="inline-flex items-center gap-1.5 font-semibold text-orange-600 dark:text-orange-400 hover:underline disabled:opacity-60"
                      >
                        {restoringPurchase ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3.5 h-3.5" />
                        )}
                        <span>{restoringPurchase ? 'Restoring...' : 'Restore Purchase'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#171920] p-4 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 flex items-center justify-center shrink-0">
                    {isAdmin ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-display font-semibold text-sm">
                      Administrator PIN Authorization
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                      Authorized Tonygists Keep administrators can enter an administrator PIN to unlock full unrestricted premium &amp; admin access without payment. Verified strictly on the server with rate-limiting protection.
                    </p>
                  </div>
                </div>

                {entitlement.isAdminPinSession ? (
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      Admin PIN Session Active
                    </span>
                    <button
                      type="button"
                      onClick={handleLockPin}
                      disabled={submittingPin}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90 disabled:opacity-60"
                    >
                      Lock Session
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleVerifyPin} className="space-y-3 pt-1">
                    <div>
                      <label
                        htmlFor="admin-pin-input"
                        className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                      >
                        Enter Administrator PIN
                      </label>
                      <input
                        id="admin-pin-input"
                        type="password"
                        inputMode="numeric"
                        maxLength={12}
                        autoComplete="off"
                        value={pinInput}
                        onChange={(e) => setPinInput(e.target.value)}
                        placeholder="••••"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#1C1E26] text-base tracking-[0.35em] font-mono focus:outline-none focus:ring-2 focus:ring-purple-500"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingPin || !pinInput.trim()}
                      className="w-full py-2.5 px-4 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      {submittingPin ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Verifying PIN...</span>
                        </>
                      ) : (
                        <>
                          <KeyRound className="w-4 h-4" />
                          <span>Unlock Administrator Access</span>
                        </>
                      )}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
