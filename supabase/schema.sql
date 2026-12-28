-- MeetFlow (IGDTUW) Supabase Database Schema
-- Run this in your Supabase Dashboard -> SQL Editor

-- 1. Faculty & Staff Users Table
CREATE TABLE IF NOT EXISTS public.users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'faculty' CHECK (role IN ('faculty', 'organizer', 'admin')),
  designation TEXT DEFAULT '',
  department TEXT DEFAULT '',
  emp_id TEXT DEFAULT '',
  cabin TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  bio TEXT DEFAULT '',
  onboarded BOOLEAN DEFAULT false,
  gcal_synced BOOLEAN DEFAULT true,
  timetable_uploaded BOOLEAN DEFAULT false,
  status_label TEXT DEFAULT 'Available',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Personal Timetables Table (Isolated per user)
CREATE TABLE IF NOT EXISTS public.timetables (
  user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2b. Pending Timetables for Teachers Who Haven't Logged In Yet
CREATE TABLE IF NOT EXISTS public.pending_timetables (
  faculty_key TEXT PRIMARY KEY,
  faculty_name TEXT NOT NULL,
  entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_file TEXT DEFAULT '',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Meetings Table (Isolated per owner_id)
CREATE TABLE IF NOT EXISTS public.meetings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  owner_email TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  organizer_id TEXT,
  organizer_name TEXT DEFAULT '',
  participants JSONB NOT NULL DEFAULT '[]'::jsonb,
  external_participants JSONB NOT NULL DEFAULT '[]'::jsonb,
  agenda_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  attendance JSONB NOT NULL DEFAULT '[]'::jsonb,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  duration_minutes INTEGER DEFAULT 60,
  time_range TEXT DEFAULT '',
  location TEXT DEFAULT '',
  google_meet_link TEXT DEFAULT '',
  status TEXT DEFAULT 'Scheduled',
  priority TEXT DEFAULT 'Medium',
  type TEXT DEFAULT 'Departmental',
  mom_status TEXT DEFAULT 'Pending',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Past & Current Minutes of Meeting (MoM) Table (Isolated per owner_id)
CREATE TABLE IF NOT EXISTS public.moms (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  meeting_id TEXT REFERENCES public.meetings(id) ON DELETE CASCADE,
  reference_no TEXT DEFAULT '',
  meeting_number TEXT DEFAULT '',
  title TEXT NOT NULL,
  date TEXT DEFAULT '',
  time_range TEXT DEFAULT '',
  status TEXT DEFAULT 'Draft Ready',
  author TEXT DEFAULT '',
  attendees JSONB NOT NULL DEFAULT '[]'::jsonb,
  decisions JSONB NOT NULL DEFAULT '[]'::jsonb,
  deliberations JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary TEXT DEFAULT '',
  action_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. User Notifications Table (Isolated per user_id)
CREATE TABLE IF NOT EXISTS public.notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT DEFAULT '',
  type TEXT DEFAULT 'info',
  is_read BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. Web Push Subscriptions (For background browser notifications when site is closed)
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  subscription JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enable Row Level Security (RLS) on all tables
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meetings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Indexes for fast per-user queries
CREATE INDEX IF NOT EXISTS idx_meetings_owner_id ON public.meetings(owner_id);
CREATE INDEX IF NOT EXISTS idx_moms_owner_id ON public.moms(owner_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON public.notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_push_user_id ON public.push_subscriptions(user_id);
