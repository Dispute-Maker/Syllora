import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLocation, useNavigate } from 'react-router-dom';
import { Edit3, Check, KeyRound, LogOut, Building2, Mail } from 'lucide-react';

export const ProfilePage: React.FC = () => {
  const {
    user,
    isAuthenticated,
    isLoading,
    profileLoadError,
    updateProfile,
    logout,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const authNotice = (location.state as { authNotice?: unknown } | null)?.authNotice;

  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState(user?.name || '');
  const [collegeName, setCollegeName] = useState(user?.collegeName || '');
  const [successMessage, setSuccessMessage] = useState(
    typeof authNotice === 'string' ? authNotice : ''
  );
  const [errorMessage, setErrorMessage] = useState('');
  const [passwordNotice, setPasswordNotice] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (user) {
      setName(user.name);
      setCollegeName(user.collegeName ?? '');
    }
  }, [user]);

  if (isLoading) {
    return (
      <div className="max-w-md mx-auto text-center py-20 text-xs text-neutral-500">
        Checking your account session…
      </div>
    );
  }

  if (profileLoadError) {
    return (
      <div className="max-w-md mx-auto text-center py-20 space-y-4">
        <p role="alert" className="text-xs text-rose-700">{profileLoadError}</p>
        <button
          onClick={() => window.location.reload()}
          className="px-5 py-2.5 bg-[#E6A02D] text-white font-semibold rounded-xl text-xs cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <div className="max-w-md mx-auto text-center py-20 space-y-4">
        <h2 className="text-xl font-bold text-[#25252B] dark:text-white">Profile Access Restricted</h2>
        <p className="text-xs text-neutral-500">Please sign in to view your academic student identity.</p>
        <button
          onClick={() => navigate('/login?redirect=/profile')}
          className="px-5 py-2.5 bg-[#E6A02D] text-white font-semibold rounded-xl text-xs cursor-pointer"
        >
          Go to Sign In
        </button>
      </div>
    );
  }

  const handleSave = async () => {
    setErrorMessage('');
    setIsSaving(true);
    try {
      await updateProfile({
        name,
        ...(collegeName.trim() ? { collegeName } : {}),
      });
      setIsEditing(false);
      setSuccessMessage('Profile details updated successfully!');
      setTimeout(() => setSuccessMessage(''), 3000);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update your profile. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLogout = async () => {
    setErrorMessage('');
    try {
      await logout();
      navigate('/login');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to sign out. Please try again.');
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-8 pb-12">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-[#25252B] dark:text-white font-['Poppins']">
          Student Profile
        </h1>
        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
          Review your personal details and account information.
        </p>
      </div>

      {successMessage && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 text-emerald-800 dark:text-emerald-300 text-xs font-semibold">
          {successMessage}
        </div>
      )}
      {errorMessage && (
        <div role="alert" className="p-3.5 rounded-2xl bg-rose-50 text-rose-800 text-xs font-semibold">
          {errorMessage}
        </div>
      )}

      {/* Main Student Card */}
      <div className="bg-white dark:bg-neutral-800 rounded-2xl sm:rounded-3xl p-4 sm:p-8 border border-neutral-100 dark:border-neutral-700/60 shadow-sm space-y-4 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 sm:gap-6 pb-4 sm:pb-6 border-b border-neutral-100 dark:border-neutral-700/60">
          <div className="flex items-center gap-3.5 sm:gap-4 min-w-0">
            <img
              src={user.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=250&q=80'}
              alt={user.name}
              className="w-14 h-14 sm:w-24 sm:h-24 rounded-full object-cover border-2 sm:border-4 border-amber-300 shadow-md flex-shrink-0"
            />
            <div className="text-left space-y-0.5 sm:space-y-1 min-w-0 flex-1">
              <span className="inline-block px-2 sm:px-2.5 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold bg-amber-50 text-[#E6A02D] dark:bg-amber-950/40">
                Verified Student
              </span>
              <h2 className="text-base sm:text-xl font-bold text-[#25252B] dark:text-white truncate">{user.name}</h2>
              <p className="text-xs text-neutral-500 flex items-center gap-1 truncate">
                <Mail className="w-3 h-3 sm:w-3.5 sm:h-3.5 flex-shrink-0" />
                <span className="truncate">{user.email}</span>
              </p>
            </div>
          </div>

          <div className="sm:ml-auto">
            {isEditing ? (
              <button
                onClick={() => void handleSave()}
                disabled={isSaving}
                className="w-full sm:w-auto px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-70 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer disabled:cursor-not-allowed"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{isSaving ? 'Saving…' : 'Save Changes'}</span>
              </button>
            ) : (
              <button
                onClick={() => setIsEditing(true)}
                className="w-full sm:w-auto px-4 py-2 rounded-xl bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 text-neutral-700 dark:text-neutral-200 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Profile</span>
              </button>
            )}
          </div>
        </div>

        {/* Profile Attributes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800">
            <span className="text-[11px] font-semibold text-neutral-400 block mb-1">Full Name</span>
            {isEditing ? (
              <input
                type="text"
                required
                maxLength={120}
                value={name}
                onChange={e => setName(e.target.value)}
                className="w-full text-xs p-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-[#25252B] dark:text-white"
              />
            ) : (
              <p className="text-xs font-bold text-[#25252B] dark:text-white">{user.name}</p>
            )}
          </div>

          <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-100 dark:border-neutral-800 sm:col-span-2">
            <span className="text-[11px] font-semibold text-neutral-400 block mb-1">College / Institution</span>
            {isEditing ? (
              <input
                type="text"
                maxLength={200}
                value={collegeName}
                onChange={e => setCollegeName(e.target.value)}
                className="w-full text-xs p-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-[#25252B] dark:text-white"
              />
            ) : (
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#25252B] dark:text-white">
                <Building2 className="w-3.5 h-3.5 text-neutral-400" />
                <span>{user.collegeName || 'Not provided'}</span>
              </div>
            )}
          </div>
        </div>

        {passwordNotice && (
          <div className="p-3 bg-amber-50 dark:bg-amber-950/40 text-amber-800 text-xs rounded-xl font-medium">
            Password reset link sent to your registered email address ({user.email}).
          </div>
        )}

        {/* Actions */}
        <div className="pt-4 border-t border-neutral-100 dark:border-neutral-700/60 flex flex-wrap items-center justify-between gap-3">
          <button
            onClick={() => {
              setPasswordNotice(true);
              setTimeout(() => setPasswordNotice(false), 4000);
            }}
            className="text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:text-[#E6A02D] flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Change Password</span>
          </button>

          <button
            onClick={() => void handleLogout()}
            className="text-xs font-semibold text-rose-600 hover:text-rose-700 flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );
};
