import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { UserProfile } from '../types';

interface AuthContextType {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  profileLoadError: string | null;
  login: (email: string, pass: string, rememberMe?: boolean) => Promise<UserProfile>;
  register: (profileData: Pick<UserProfile, 'name' | 'email'>, pass: string) => Promise<UserProfile>;
  logout: () => Promise<void>;
  updateProfile: (updated: Partial<Pick<UserProfile, 'name' | 'collegeName' | 'semester'>>) => Promise<UserProfile>;
  redirectAfterLogin: string | null;
  setRedirectAfterLogin: (path: string | null) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

class AuthRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'AuthRequestError';
  }
}

interface ApiErrorBody {
  error?: {
    message?: string;
  };
}

async function getApiErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const error = (body as ApiErrorBody).error;
      if (typeof error?.message === 'string') {
        return error.message;
      }
    }
  } catch {
    // The fallback below keeps malformed server responses from hiding the HTTP status.
  }
  return 'The request could not be completed. Please try again.';
}

async function requestData<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    throw new AuthRequestError(response.status, await getApiErrorMessage(response));
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }
  if (typeof body !== 'object' || body === null || !('data' in body) || body.data === undefined) {
    throw new Error('The server returned an invalid response.');
  }
  return body.data as T;
}

async function requestLogout(): Promise<void> {
  const response = await fetch('/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok) {
    throw new AuthRequestError(response.status, await getApiErrorMessage(response));
  }
}

function clearCachedProfile(): void {
  try {
    localStorage.removeItem('syllora_user');
  } catch {
    console.error('Unable to clear the cached profile from this browser.');
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const authVersion = useRef(0);

  const [redirectAfterLogin, setRedirectAfterLogin] = useState<string | null>(() => {
    try {
      return localStorage.getItem('syllora_redirect_path') || null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    let active = true;
    const versionAtStart = authVersion.current;
    clearCachedProfile();

    void requestData<UserProfile>('/api/v1/users/me')
      .then((profile) => {
        if (active && authVersion.current === versionAtStart) {
          setUser(profile);
          setProfileLoadError(null);
        }
      })
      .catch((error: unknown) => {
        if (!active || authVersion.current !== versionAtStart) {
          return;
        }
        setUser(null);
        if (error instanceof AuthRequestError && error.status === 401) {
          setProfileLoadError(null);
        } else {
          setProfileLoadError('Unable to load your profile. Please refresh the page and try again.');
          console.error('Unable to restore the authenticated session.', error);
        }
      })
      .finally(() => {
        if (active) {
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    try {
      if (redirectAfterLogin) {
        localStorage.setItem('syllora_redirect_path', redirectAfterLogin);
      } else {
        localStorage.removeItem('syllora_redirect_path');
      }
    } catch {
      // ignore
    }
  }, [redirectAfterLogin]);

  const login = async (
    email: string,
    pass: string,
    rememberMe = true
  ): Promise<UserProfile> => {
    const profile = await requestData<UserProfile>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: pass, rememberMe }),
    });
    authVersion.current += 1;
    setUser(profile);
    setProfileLoadError(null);
    return profile;
  };

  const register = async (
    profileData: Pick<UserProfile, 'name' | 'email'>,
    pass: string
  ): Promise<UserProfile> => {
    const profile = await requestData<UserProfile>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ ...profileData, password: pass }),
    });
    authVersion.current += 1;
    setUser(profile);
    setProfileLoadError(null);
    return profile;
  };

  const logout = async () => {
    await requestLogout();
    authVersion.current += 1;
    setUser(null);
    setProfileLoadError(null);
    clearCachedProfile();
    setRedirectAfterLogin(null);
  };

  const updateProfile = async (
    updated: Partial<Pick<UserProfile, 'name' | 'collegeName' | 'semester'>>
  ): Promise<UserProfile> => {
    const profile = await requestData<UserProfile>('/api/v1/users/me', {
      method: 'PATCH',
      body: JSON.stringify(updated),
    });
    authVersion.current += 1;
    setUser(profile);
    setProfileLoadError(null);
    return profile;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isLoading,
        profileLoadError,
        login,
        register,
        logout,
        updateProfile,
        redirectAfterLogin,
        setRedirectAfterLogin
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
