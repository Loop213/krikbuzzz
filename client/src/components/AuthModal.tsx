import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../api/client';

export function AuthModal() {
  const { authModalOpen, closeAuthModal, login, signup } = useAuth();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const errorId = useId();
  const nameInputId = useId();
  const emailInputId = useId();
  const passInputId = useId();
  const passHintId = useId();

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (authModalOpen && !dialog.open) {
      setError('');
      dialog.showModal();
    } else if (!authModalOpen && dialog.open) {
      dialog.close();
    }
  }, [authModalOpen]);

  const handleClose = () => {
    setError('');
    closeAuthModal();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        await signup(email.trim(), password, name.trim());
      }
      setPassword('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        handleClose();
      }}
      className="m-auto w-[min(94vw,430px)] rounded-2xl border border-[#1a3026] bg-[#0b1712] p-0 text-slate-50 shadow-2xl"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-xl font-bold text-white">
              {mode === 'login' ? 'Sign in to Krikbuzz Live' : 'Create your fan account'}
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              {mode === 'login'
                ? 'Predict overs, climb the leaderboard, and join live fan chat.'
                : 'Public signups join as fans instantly.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close sign in dialog"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#1d382c] text-slate-300 hover:bg-[#12261e] hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-[#07110d] p-1" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`min-h-10 rounded-lg text-sm font-semibold transition ${
              mode === 'login' ? 'bg-emerald-500 text-[#05110c]' : 'text-slate-300 hover:text-white'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => {
              setMode('signup');
              setError('');
            }}
            className={`min-h-10 rounded-lg text-sm font-semibold transition ${
              mode === 'signup' ? 'bg-emerald-500 text-[#05110c]' : 'text-slate-300 hover:text-white'
            }`}
          >
            Sign up
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate={false}>
          {error && (
            <div
              id={errorId}
              role="alert"
              className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
            >
              {error}
            </div>
          )}

          {mode === 'signup' && (
            <div>
              <label htmlFor={nameInputId} className="mb-1.5 block text-sm font-medium text-slate-200">
                Display name <span aria-hidden="true" className="text-emerald-400">*</span>
              </label>
              <input
                id={nameInputId}
                name="name"
                type="text"
                required
                minLength={1}
                maxLength={80}
                autoComplete="name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (error) setError('');
                }}
                placeholder="e.g. Vivek Kumar"
                className="min-h-12 w-full rounded-xl border border-[#244637] bg-[#07110d] px-3.5 text-base text-white placeholder:text-slate-500"
              />
            </div>
          )}

          <div>
            <label htmlFor={emailInputId} className="mb-1.5 block text-sm font-medium text-slate-200">
              Email address <span aria-hidden="true" className="text-emerald-400">*</span>
            </label>
            <input
              id={emailInputId}
              name="email"
              type="email"
              required
              autoComplete="email"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? errorId : undefined}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (error) setError('');
              }}
              placeholder="you@example.com"
              className="min-h-12 w-full rounded-xl border border-[#244637] bg-[#07110d] px-3.5 text-base text-white placeholder:text-slate-500"
            />
          </div>

          <div>
            <label htmlFor={passInputId} className="mb-1.5 block text-sm font-medium text-slate-200">
              Password <span aria-hidden="true" className="text-emerald-400">*</span>
            </label>
            {mode === 'signup' && (
              <p id={passHintId} className="mb-1.5 text-xs text-slate-400">
                At least 6 characters.
              </p>
            )}
            <div className="relative">
              <input
                id={passInputId}
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={mode === 'signup' ? 6 : 1}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                aria-describedby={mode === 'signup' ? passHintId : undefined}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Enter password"
                className="min-h-12 w-full rounded-xl border border-[#244637] bg-[#07110d] pl-3.5 pr-12 text-base text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="min-h-12 w-full rounded-xl bg-emerald-500 px-4 py-3 text-base font-bold text-[#05110c] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting
              ? mode === 'login'
                ? 'Signing in…'
                : 'Creating account…'
              : mode === 'login'
                ? 'Sign in'
                : 'Create account'}
          </button>

          {mode === 'login' && (
            <div className="rounded-xl border border-[#1a3026] bg-[#06100c] p-3">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Quick Demo Access
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    setError('');
                    setEmail('fan@krikbuzz.live');
                    setPassword('DemoFan123!');
                    setSubmitting(true);
                    try {
                      await login('fan@krikbuzz.live', 'DemoFan123!');
                      setPassword('');
                    } catch (err) {
                      setError(err instanceof ApiError ? err.message : 'Demo fan login failed.');
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                  className="flex min-h-11 flex-col items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-2 py-1.5 text-center transition hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <span className="text-xs font-bold text-emerald-300">Demo User</span>
                  <span className="text-[10px] text-slate-400">1-click fan login</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    const demoAdminEmail = import.meta.env.VITE_DEMO_ADMIN_EMAIL || 'admin@krikbuzz.live';
                    const demoAdminPwd = import.meta.env.VITE_DEMO_ADMIN_PASSWORD || '';
                    setError('');
                    setEmail(demoAdminEmail);
                    setPassword(demoAdminPwd);
                    if (!demoAdminPwd) return;
                    setSubmitting(true);
                    try {
                      await login(demoAdminEmail, demoAdminPwd);
                      setPassword('');
                    } catch (err) {
                      setError(err instanceof ApiError ? err.message : 'Demo admin login failed.');
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                  className="flex min-h-11 flex-col items-center justify-center rounded-xl border border-yellow-500/40 bg-yellow-500/10 px-2 py-1.5 text-center transition hover:bg-yellow-500/20 disabled:opacity-50"
                >
                  <span className="text-xs font-bold text-yellow-200">Demo Admin</span>
                  <span className="text-[10px] text-slate-400">
                    {import.meta.env.VITE_DEMO_ADMIN_PASSWORD ? '1-click admin login' : 'Fill email (enter pwd)'}
                  </span>
                </button>
              </div>
              <div className="mt-2.5 space-y-1 text-[10px] text-slate-400">
                <p>
                  <strong className="text-emerald-300">Demo User:</strong>{' '}
                  <span className="font-mono text-slate-200">fan@krikbuzz.live</span> /{' '}
                  <span className="font-mono text-slate-200">DemoFan123!</span>
                </p>
                <p>
                  <strong className="text-yellow-200">Demo Admin:</strong>{' '}
                  <span className="font-mono text-slate-200">
                    {import.meta.env.VITE_DEMO_ADMIN_EMAIL || 'admin@krikbuzz.live'}
                  </span>{' '}
                  /{' '}
                  <span className="font-mono text-slate-200">
                    {import.meta.env.VITE_DEMO_ADMIN_PASSWORD || '(set VITE_DEMO_ADMIN_PASSWORD)'}
                  </span>
                </p>
              </div>
            </div>
          )}
        </form>
      </div>
    </dialog>
  );
}
