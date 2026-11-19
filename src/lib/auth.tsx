import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, usernameToEmail } from './supabase';
import { configureFormat } from './format';
import type { PaymentMethod, Profile, Role } from './types';

export interface Settings {
  store_name: string;
  store_address: string;
  store_phone: string;
  receipt_footer: string;
  currency_symbol: string;
  timezone: string;
  payment_methods: PaymentMethod[];
  cashier_discount_limit: number;
  idle_timeout_minutes: number;
  default_low_stock_level: number;
  default_markup_percent: number;
  receipt_width: '58mm' | '80mm';
  last_backup: { at: string; name: string; status?: string } | null;
}

const DEFAULT_SETTINGS: Settings = {
  store_name: 'My Store',
  store_address: '',
  store_phone: '',
  receipt_footer: '',
  currency_symbol: '₱',
  timezone: 'UTC',
  payment_methods: ['cash', 'card', 'ewallet', 'other'],
  cashier_discount_limit: 10,
  idle_timeout_minutes: 30,
  default_low_stock_level: 5,
  default_markup_percent: 25,
  receipt_width: '80mm',
  last_backup: null,
};

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  settings: Settings;
  loading: boolean;
  notice: string | null;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: (notice?: string) => Promise<void>;
  can: (...roles: Role[]) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setSessionReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;

  const profileQuery = useQuery({
    queryKey: ['profile', userId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').eq('id', userId!).maybeSingle();
      if (error) throw error;
      return data as Profile | null;
    },
    staleTime: 60_000,
  });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    enabled: !!profileQuery.data?.is_active,
    queryFn: async () => {
      const { data, error } = await supabase.from('settings').select('key, value');
      if (error) throw error;
      const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
      for (const row of data ?? []) s[row.key] = row.value;
      return s as unknown as Settings;
    },
    staleTime: 60_000,
  });

  const settings = settingsQuery.data ?? DEFAULT_SETTINGS;
  useEffect(() => {
    configureFormat({ currency: settings.currency_symbol, timezone: settings.timezone });
  }, [settings.currency_symbol, settings.timezone]);

  const signOut = useCallback(
    async (message?: string) => {
      await supabase.auth.signOut({ scope: 'local' });
      qc.clear();
      setNotice(message ?? null);
    },
    [qc],
  );

  // An inactive or missing profile means no access.
  const profile = profileQuery.data ?? null;
  useEffect(() => {
    if (userId && profileQuery.isSuccess && (!profile || !profile.is_active)) {
      void signOut('This account is not active. Ask an administrator for access.');
    }
  }, [userId, profileQuery.isSuccess, profile, signOut]);

  // Automatic sign-out after a period without activity.
  const lastActivity = useRef(Date.now());
  useEffect(() => {
    if (!profile?.is_active) return;
    const mark = () => {
      lastActivity.current = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
    events.forEach((ev) => window.addEventListener(ev, mark, { passive: true }));
    const timer = window.setInterval(() => {
      const limit = Math.max(1, Number(settings.idle_timeout_minutes) || 30) * 60_000;
      if (Date.now() - lastActivity.current > limit) {
        void signOut('You were signed out after a period without activity.');
      }
    }, 15_000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, mark));
      window.clearInterval(timer);
    };
  }, [profile?.is_active, settings.idle_timeout_minutes, signOut]);

  const signIn = useCallback(async (username: string, password: string) => {
    setNotice(null);
    lastActivity.current = Date.now();
    const { error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(username), password });
    if (error) {
      if (/invalid login credentials/i.test(error.message)) throw new Error('Wrong username or password.');
      if (/banned/i.test(error.message)) throw new Error('This account is not active. Ask an administrator for access.');
      throw error;
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      session,
      profile: profile?.is_active ? profile : null,
      settings,
      loading: !sessionReady || (!!userId && (profileQuery.isPending || (!!profile?.is_active && settingsQuery.isPending))),
      notice,
      signIn,
      signOut,
      can: (...roles: Role[]) => !!profile?.is_active && roles.includes(profile.role),
    }),
    [session, profile, settings, sessionReady, userId, profileQuery.isPending, settingsQuery.isPending, notice, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
