'use client';

import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { supabase, isSupabaseConfigured } from './supabase';
import { Family, Feeding, NewFeeding } from './types';

const DEFAULT_FORMULA = 'BabySemp 1';

interface FeedingUpdate {
  amount_ml: number;
  time: Date;
  is_estimate: boolean;
  is_food: boolean;
  vitamin_d: boolean;
  probiotics: boolean;
  omega3: boolean;
}

type SettingsUpdate = Partial<Pick<Family,
  'default_amount_ml' | 'feeding_interval_minutes' | 'feeding_span_minutes' |
  'day_break_hour' | 'current_formula' | 'chart_rolling_days'
>>;

interface AppState {
  family: Family | null;
  feedings: Feeding[];
  /** Day keys (YYYY-MM-DD of the day start) whose feedings weren't fully logged */
  feedingExcludedDays: Set<string>;
  loading: boolean;
  error: string | null;
  configured: boolean;
  editingFeeding: Feeding | null;
  setEditingFeeding: (f: Feeding | null) => void;
  createFamily: () => Promise<string>;
  joinFamily: (code: string) => Promise<boolean>;
  addFeeding: (data: NewFeeding) => Promise<void>;
  updateFeeding: (id: string, data: FeedingUpdate) => Promise<void>;
  deleteFeeding: (id: string) => Promise<void>;
  setFeedingDayExcluded: (day: string, excluded: boolean) => Promise<void>;
  importFeedings: (entries: { amount_ml: number; time: Date }[]) => Promise<void>;
  updateSettings: (settings: SettingsUpdate) => Promise<void>;
  signOut: () => Promise<void>;
}

const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}

function saveFamilyCode(code: string) {
  localStorage.setItem('familyCode', code);
  document.cookie = `familyCode=${encodeURIComponent(code)}; max-age=${60 * 60 * 24 * 365}; path=/; SameSite=Lax`;
}

function clearFamilyCode() {
  localStorage.removeItem('familyCode');
  document.cookie = 'familyCode=; max-age=0; path=/; SameSite=Lax';
}

// Each device signs in anonymously; the database only serves a family's rows to devices
// that have joined it with its code (see migrations/2026-10-14-a-family-members.sql).
async function ensureSession(): Promise<void> {
  const { data, error: sessionError } = await supabase.auth.getSession();
  if (data.session) return;
  // A failed refresh (e.g. offline) is not "no session": signing in again would create
  // a new user and lose this device's memberships.
  if (sessionError) throw new Error(sessionError.message);
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw new Error(error.message);
}

async function hasSession(): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  return Boolean(data.session);
}

// Returns the family, or null when the code is wrong. Throws when joining is throttled.
async function joinByCode(code: string): Promise<Family | null> {
  await ensureSession();
  const { data, error } = await supabase.rpc('join_family', { join_code: code.toLowerCase().trim() });
  if (error) throw new Error(error.message);
  return data as Family | null;
}

// The family this device already joined, so it keeps access after the code changes.
async function memberFamily(): Promise<Family | null> {
  const { data } = await supabase
    .from('family_members').select('families(*)')
    .order('created_at', { ascending: false }).limit(1)
    .maybeSingle<{ families: Family | null }>();
  return data?.families ?? null;
}

function getFamilyCode(): string | null {
  // Try localStorage first, fall back to cookie
  const fromStorage = localStorage.getItem('familyCode');
  if (fromStorage) return fromStorage;
  const match = document.cookie.match(/(?:^|; )familyCode=([^;]*)/);
  const fromCookie = match ? decodeURIComponent(match[1]) : null;
  // Restore to localStorage if found in cookie
  if (fromCookie) localStorage.setItem('familyCode', fromCookie);
  return fromCookie;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [family, setFamily] = useState<Family | null>(null);
  const [feedings, setFeedings] = useState<Feeding[]>([]);
  const [feedingExcludedDays, setFeedingExcludedDays] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingFeeding, setEditingFeeding] = useState<Feeding | null>(null);
  const configured = isSupabaseConfigured();

  useEffect(() => {
    if (!configured) { setLoading(false); return; }

    const params = new URLSearchParams(window.location.search);
    const codeFromUrl = params.get('family');
    const codeFromStorage = getFamilyCode();

    if (codeFromUrl) {
      window.history.replaceState({}, '', window.location.pathname);
    }

    loadFamily(codeFromUrl, codeFromStorage);
  }, [configured]);

  // A code from a shared link wins; otherwise use the family this device already joined,
  // and only then the saved code (it may be stale if the family's code was changed).
  async function loadFamily(codeFromUrl: string | null, savedCode: string | null) {
    setLoading(true);
    setError(null);
    try {
      let data: Family | null = null;
      if (codeFromUrl) data = await joinByCode(codeFromUrl);
      if (!data && await hasSession()) data = await memberFamily();
      if (!data && savedCode && savedCode !== codeFromUrl) data = await joinByCode(savedCode);

      if (data) {
        setFamily(data);
        saveFamilyCode(data.code);
      } else {
        clearFamilyCode();
        if (codeFromUrl || savedCode) setError('Family not found');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load family');
    }
    setLoading(false);
  }

  useEffect(() => {
    if (!family) return;

    // Supabase caps a single request at 1000 rows, so page through until a short page.
    async function fetchFeedings() {
      const PAGE = 1000;
      const all: Feeding[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
          .from('feedings').select('*')
          .eq('family_id', family!.id)
          .order('time', { ascending: false })
          .range(from, from + PAGE - 1);
        if (error || !data) return;
        all.push(...data);
        if (data.length < PAGE) break;
      }
      setFeedings(all);

      const { data: days } = await supabase
        .from('feeding_excluded_days').select('day')
        .eq('family_id', family!.id);
      if (days) setFeedingExcludedDays(new Set(days.map(d => d.day as string)));
    }
    fetchFeedings();

    // Re-fetch when app returns from background (WebSocket may have been suspended)
    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        fetchFeedings();
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const channel = supabase
      .channel(`feedings-${family.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'feedings', filter: `family_id=eq.${family.id}` }, (payload) => {
        setFeedings(prev => {
          const n = payload.new as Feeding;
          if (prev.some(f => f.id === n.id)) return prev;
          return [n, ...prev].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
        });
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'feedings', filter: `family_id=eq.${family.id}` }, (payload) => {
        setFeedings(prev =>
          prev.map(f => f.id === (payload.new as Feeding).id ? payload.new as Feeding : f)
            .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
        );
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'feedings', filter: `family_id=eq.${family.id}` }, (payload) => {
        setFeedings(prev => prev.filter(f => f.id !== (payload.old as Feeding).id));
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'feeding_excluded_days', filter: `family_id=eq.${family.id}` }, (payload) => {
        setFeedingExcludedDays(prev => new Set(prev).add((payload.new as { day: string }).day));
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'feeding_excluded_days', filter: `family_id=eq.${family.id}` }, (payload) => {
        setFeedingExcludedDays(prev => {
          const next = new Set(prev);
          next.delete((payload.old as { day: string }).day);
          return next;
        });
      })
      .subscribe();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      supabase.removeChannel(channel);
    };
  }, [family?.id]);

  const createFamily = useCallback(async (): Promise<string> => {
    await ensureSession();
    const { data, error: err } = await supabase
      .rpc('create_family', { formula: DEFAULT_FORMULA }).maybeSingle<Family>();
    if (err || !data) throw new Error('Failed to create family');
    setFamily(data);
    saveFamilyCode(data.code);
    return data.code;
  }, []);

  // Throws when joining is throttled after too many wrong codes.
  const joinFamily = useCallback(async (code: string): Promise<boolean> => {
    const data = await joinByCode(code);
    if (!data) return false;
    setFamily(data);
    saveFamilyCode(data.code);
    return true;
  }, []);

  const addFeeding = useCallback(async (data: NewFeeding) => {
    if (!family) return;
    const { data: inserted } = await supabase
      .from('feedings')
      .insert({
        family_id: family.id,
        amount_ml: data.amount_ml,
        time: data.time.toISOString(),
        is_estimate: data.is_estimate,
        is_food: data.is_food,
        vitamin_d: data.vitamin_d,
        probiotics: data.probiotics,
        omega3: data.omega3,
        formula: family.current_formula || DEFAULT_FORMULA,
      })
      .select().single();
    if (inserted) {
      setFeedings(prev => {
        if (prev.some(f => f.id === inserted.id)) return prev;
        return [inserted, ...prev].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
      });
    }
  }, [family]);

  const updateFeeding = useCallback(async (id: string, data: FeedingUpdate) => {
    const { data: updated } = await supabase
      .from('feedings')
      .update({
        amount_ml: data.amount_ml,
        time: data.time.toISOString(),
        is_estimate: data.is_estimate,
        is_food: data.is_food,
        vitamin_d: data.vitamin_d,
        probiotics: data.probiotics,
        omega3: data.omega3,
      })
      .eq('id', id).select().single();
    if (updated) {
      setFeedings(prev =>
        prev.map(f => f.id === id ? updated : f)
          .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
      );
    }
  }, []);

  const deleteFeeding = useCallback(async (id: string) => {
    setFeedings(prev => prev.filter(f => f.id !== id));
    await supabase.from('feedings').delete().eq('id', id);
  }, []);

  const setFeedingDayExcluded = useCallback(async (day: string, excluded: boolean) => {
    if (!family) return;
    // Optimistic: the toggle should respond immediately
    setFeedingExcludedDays(prev => {
      const next = new Set(prev);
      if (excluded) next.add(day); else next.delete(day);
      return next;
    });
    if (excluded) {
      await supabase.from('feeding_excluded_days').upsert({ family_id: family.id, day });
    } else {
      await supabase.from('feeding_excluded_days').delete().eq('family_id', family.id).eq('day', day);
    }
  }, [family]);

  const importFeedings = useCallback(async (entries: { amount_ml: number; time: Date }[]) => {
    if (!family) return;
    const rows = entries.map(e => ({
      family_id: family.id,
      amount_ml: e.amount_ml,
      time: e.time.toISOString(),
      is_estimate: false, is_food: false, vitamin_d: false, probiotics: false, omega3: false,
      formula: family.current_formula || DEFAULT_FORMULA,
    }));
    const { data } = await supabase.from('feedings').insert(rows).select();
    if (data) {
      setFeedings(prev =>
        [...data, ...prev].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
      );
    }
  }, [family]);

  const updateSettings = useCallback(async (settings: SettingsUpdate) => {
    if (!family) return;
    const { data } = await supabase
      .from('families').update(settings).eq('id', family.id).select().single();
    if (data) setFamily(data);
  }, [family]);

  const signOut = useCallback(async () => {
    clearFamilyCode();
    await supabase.auth.signOut();
    setFamily(null);
    setFeedings([]);
    setFeedingExcludedDays(new Set());
  }, []);

  return (
    <AppContext.Provider value={{
      family, feedings, feedingExcludedDays, loading, error, configured,
      editingFeeding, setEditingFeeding,
      createFamily, joinFamily, addFeeding, updateFeeding, deleteFeeding, setFeedingDayExcluded,
      importFeedings, updateSettings, signOut,
    }}>
      {children}
    </AppContext.Provider>
  );
}
