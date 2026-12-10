-- Run this in Supabase Dashboard -> SQL Editor to clear all existing data cleanly
TRUNCATE TABLE
  public.notifications,
  public.moms,
  public.meetings,
  public.timetables,
  public.users
RESTART IDENTITY CASCADE;
