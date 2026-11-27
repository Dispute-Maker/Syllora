import React, { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { GraduationCap, LogIn, AlertCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const LoginPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { login, redirectAfterLogin, setRedirectAfterLogin } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const requestedRedirect = searchParams.get('redirect') || redirectAfterLogin;
  const redirectParam =
    requestedRedirect?.startsWith('/') &&
    !requestedRedirect.startsWith('//') &&
    !requestedRedirect.includes('\\')
      ? requestedRedirect
      : '/profile';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setError('Please provide both student email and password.');
      return;
    }

    setError('');
    setIsSubmitting(true);
    try {
      await login(email, password, rememberMe);
      setRedirectAfterLogin(null);
      navigate(redirectParam, { state: { authNotice: 'Signed in successfully.' } });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to sign in. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center py-6 sm:py-10 px-3 sm:px-4">
      <div className="max-w-md w-full bg-white dark:bg-neutral-800 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-neutral-100 dark:border-neutral-700/60 shadow-xl space-y-5 sm:space-y-6">
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#E6A02D] text-white flex items-center justify-center mx-auto shadow-md">
            <GraduationCap className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold text-[#25252B] dark:text-white font-['Poppins']">
            Welcome to Syllora
          </h1>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Sign in to download study notes, access previous papers, and bookmark units.
          </p>
        </div>

        {requestedRedirect && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 text-amber-800 dark:text-amber-200 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>Sign in required to view or download protected syllabus materials.</span>
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-rose-50 text-rose-800 text-xs font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
              Email Address
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="e.g. aman.mca24@syllora.edu"
              className="w-full text-xs rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-[#25252B] dark:text-white p-3 focus:outline-none focus:border-[#E6A02D]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
              Password
            </label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full text-xs rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 text-[#25252B] dark:text-white p-3 focus:outline-none focus:border-[#E6A02D]"
            />
          </div>

          <div className="flex items-center justify-between text-xs">
            <label className="flex items-center gap-2 text-neutral-500 cursor-pointer">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={e => setRememberMe(e.target.checked)}
                className="rounded text-[#E6A02D] focus:ring-0"
              />
              <span>Remember me</span>
            </label>
            <span className="text-[#E6A02D] hover:underline cursor-pointer">Forgot password?</span>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 rounded-xl bg-[#E6A02D] hover:bg-[#cf8e24] disabled:opacity-70 text-white font-semibold text-xs transition-colors shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
          >
            <LogIn className="w-4 h-4" />
            <span>{isSubmitting ? 'Signing in…' : 'Sign In to Account'}</span>
          </button>
        </form>

        <p className="text-center text-xs text-neutral-500">
          Don't have a student profile?{' '}
          <Link to="/register" className="font-semibold text-[#E6A02D] hover:underline">
            Register here
          </Link>
        </p>
      </div>
    </div>
  );
};
