import { createClient } from "@supabase/supabase-js";
import { jwtVerify } from "jose";
import {
  cacheGet,
  cacheSet,
  cacheDel,
  checkRateLimit,
  sendJson,
  sanitizeText,
  parsePagination
} from "./_lib/security.js";

function getSupabase() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

async function verifySession(req) {
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(/(?:^|;\s*)session=([^;]+)/);
  if (!match) return null;
  try {
    const { payload } = await jwtVerify(
      match[1],
      new TextEncoder().encode(process.env.SESSION_SECRET)
    );
    return payload;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session || !session.email) {
    return res.status(401).json({ error: "Unauthorized: valid Google session required" });
  }

  const supabase = getSupabase();
  if (!supabase) {
    return res.status(503).json({ configured: false, error: "Supabase environment variables not configured" });
  }

  const authEmail = session.email.toLowerCase();
  const userId = "usr_" + authEmail.replace(/[^a-z0-9]/gi, "_");

  const allowed = await checkRateLimit(req, res, { scope: "db", userId, max: 90, windowSeconds: 60 });
  if (!allowed) return;

  const action = (req.query && req.query.action) || (req.body && req.body.action) || "";

  try {
    // 1. Sync authenticated Google user into Supabase (creates empty profile on first login)
    if (action === "sync_user") {
      const { data: existing, error: fetchErr } = await supabase
        .from("users")
        .select("*")
        .eq("email", authEmail)
        .maybeSingle();
      if (fetchErr) throw fetchErr;

      if (existing) {
        if (!existing.timetable_uploaded) {
          await claimPendingTimetableIfMatched(supabase, existing.id, existing.name);
          const { data: refreshed } = await supabase.from("users").select("*").eq("id", existing.id).maybeSingle();
          if (refreshed) return res.json({ success: true, user: mapDbUser(refreshed) });
        }
        return res.json({ success: true, user: mapDbUser(existing) });
      }

      const exceptionEmail = (process.env.EXCEPTION_EMAIL || "aadityakumar150906@gmail.com").toLowerCase();
      const isExceptionAdmin = authEmail === exceptionEmail;
      const namePart = authEmail.split("@")[0].replace(/[._]/g, " ");
      const displayName = session.name || namePart.replace(/\b\w/g, c => c.toUpperCase());

      const newUser = {
        id: userId,
        email: authEmail,
        name: displayName,
        avatar: session.picture || "",
        role: isExceptionAdmin ? "admin" : "faculty",
        designation: "",
        department: "",
        emp_id: "",
        cabin: "",
        onboarded: false,
        gcal_synced: true,
        timetable_uploaded: false,
        status_label: "Available"
      };

      const { data: inserted, error: insErr } = await supabase
        .from("users")
        .insert(newUser)
        .select()
        .single();
      if (insErr) throw insErr;

      await claimPendingTimetableIfMatched(supabase, inserted.id, inserted.name);
      await cacheDel("cache:staff");
      const { data: refreshed } = await supabase.from("users").select("*").eq("id", inserted.id).maybeSingle();
      return sendJson(req, res, 200, { success: true, user: mapDbUser(refreshed || inserted) });
    }

    // 2. Get Staff Directory (authenticated users only; public institutional fields only)
    if (action === "get_staff") {
      const { page, limit } = parsePagination(req, 200, 500);
      let allUsers = await cacheGet("cache:staff");
      if (!allUsers) {
        const { data, error } = await supabase
          .from("users")
          .select("id, email, name, avatar, role, designation, department, emp_id, cabin, status_label, gcal_synced, timetable_uploaded")
          .order("name", { ascending: true });
        if (error) throw error;
        allUsers = (data || []).map(mapDbUser);
        await cacheSet("cache:staff", allUsers, 60);
      }
      const total = allUsers.length;
      const start = (page - 1) * limit;
      const users = allUsers.slice(start, start + limit);
      return sendJson(req, res, 200, { users, total, page, limit, hasMore: start + users.length < total });
    }

    // 3. Update ONLY the logged-in user's own profile
    if (action === "update_profile") {
      const b = req.body || {};
      const updates = {
        updated_at: new Date().toISOString()
      };
      if (b.name !== undefined) updates.name = String(b.name).trim();
      if (b.designation !== undefined) updates.designation = String(b.designation).trim();
      if (b.department !== undefined) updates.department = String(b.department).trim();
      if (b.employee_id !== undefined || b.empId !== undefined) updates.emp_id = String(b.employee_id ?? b.empId).trim();
      if (b.cabin !== undefined) updates.cabin = String(b.cabin).trim();
      if (b.phone !== undefined) updates.phone = String(b.phone).trim();
      if (b.bio !== undefined) updates.bio = String(b.bio).trim();
      if (updates.designation && updates.department) updates.onboarded = true;

      const { data, error } = await supabase
        .from("users")
        .update(updates)
        .eq("email", authEmail)
        .select()
        .single();
      if (error) throw error;
      await cacheDel("cache:staff");
      return sendJson(req, res, 200, { success: true, user: mapDbUser(data) });
    }

    // 4. Admin-only: Update another user's system role
    if (action === "update_role") {
      const { data: caller } = await supabase.from("users").select("role, email").eq("email", authEmail).maybeSingle();
      const exceptionEmail = (process.env.EXCEPTION_EMAIL || "aadityakumar150906@gmail.com").toLowerCase();
      const isCallerAdmin = (caller && caller.role === "admin") || authEmail === exceptionEmail;
      if (!isCallerAdmin) return res.status(403).json({ error: "Admin privileges required" });

      const { targetUserId, role } = req.body || {};
      if (!["faculty", "organizer", "admin"].includes(role)) {
        return res.status(400).json({ error: "Invalid role" });
      }
      const { data, error } = await supabase
        .from("users")
        .update({ role, updated_at: new Date().toISOString() })
        .eq("id", targetUserId)
        .select()
        .single();
      if (error) throw error;
      await cacheDel("cache:staff");
      return sendJson(req, res, 200, { success: true, user: mapDbUser(data) });
    }

    // 5. Personal Timetable / Calendar (Strictly isolated to current userId)
    if (action === "get_timetable") {
      const cacheKey = `cache:tt:${userId}`;
      const cached = await cacheGet(cacheKey);
      if (cached !== null) {
        return sendJson(req, res, 200, { timetable: cached });
      }
      const { data, error } = await supabase
        .from("timetables")
        .select("entries")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      const entries = (data && data.entries) || [];
      await cacheSet(cacheKey, entries, 120);
      return sendJson(req, res, 200, { timetable: entries });
    }

    if (action === "save_timetable") {
      const entries = Array.isArray(req.body && req.body.entries) ? req.body.entries : [];
      const { error } = await supabase
        .from("timetables")
        .upsert({ user_id: userId, entries, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error) throw error;
      await supabase.from("users").update({ timetable_uploaded: entries.length > 0 }).eq("id", userId);
      await cacheDel(`cache:tt:${userId}`, "cache:staff");
      return sendJson(req, res, 200, { success: true, entries });
    }

    // 5b. Admin-only: Bulk assign parsed semester timetables (replaces previous semester)
    if (action === "admin_bulk_assign_timetables") {
      const { data: caller } = await supabase.from("users").select("role, email").eq("email", authEmail).maybeSingle();
      const exceptionEmail = (process.env.EXCEPTION_EMAIL || "aadityakumar150906@gmail.com").toLowerCase();
      const isCallerAdmin = (caller && caller.role === "admin") || authEmail === exceptionEmail;
      if (!isCallerAdmin) return res.status(403).json({ error: "Admin privileges required" });

      const { assignments = [], pendingAssignments = [], replaceSemester = true } = req.body || {};

      if (replaceSemester) {
        // Clear previous semester timetables across all users and pending_timetables
        await supabase.from("timetables").delete().neq("user_id", "");
        await supabase.from("pending_timetables").delete().neq("faculty_key", "");
        await supabase.from("users").update({ timetable_uploaded: false }).neq("id", "");
      }

      const nowIso = new Date().toISOString();
      const validAssignments = assignments.filter(item => item && item.userId);
      const ttRows = validAssignments.map(item => ({
        user_id: item.userId,
        entries: Array.isArray(item.entries) ? item.entries : [],
        updated_at: nowIso
      }));

      let updatedUsersCount = 0;
      if (ttRows.length > 0) {
        const { error: batchTtErr } = await supabase
          .from("timetables")
          .upsert(ttRows, { onConflict: "user_id" });
        if (batchTtErr) throw batchTtErr;

        const nonEmptyIds = ttRows.filter(r => r.entries.length > 0).map(r => r.user_id);
        const emptyIds = ttRows.filter(r => r.entries.length === 0).map(r => r.user_id);
        if (nonEmptyIds.length > 0) {
          await supabase.from("users").update({ timetable_uploaded: true }).in("id", nonEmptyIds);
        }
        if (emptyIds.length > 0) {
          await supabase.from("users").update({ timetable_uploaded: false }).in("id", emptyIds);
        }
        updatedUsersCount = ttRows.length;
        await cacheDel(...ttRows.map(r => `cache:tt:${r.user_id}`), "cache:staff");
      }

      const validPending = pendingAssignments.filter(p => p && p.facultyKey && p.facultyName);
      const pendingRows = validPending.map(p => ({
        faculty_key: sanitizeText(p.facultyKey, 120),
        faculty_name: sanitizeText(p.facultyName, 160),
        entries: Array.isArray(p.entries) ? p.entries : [],
        source_file: sanitizeText(p.sourceFile || "", 200),
        updated_at: nowIso
      }));

      let pendingStoredCount = 0;
      if (pendingRows.length > 0) {
        const { error: batchPendErr } = await supabase
          .from("pending_timetables")
          .upsert(pendingRows, { onConflict: "faculty_key" });
        if (batchPendErr) throw batchPendErr;
        pendingStoredCount = pendingRows.length;
      }

      return sendJson(req, res, 200, { success: true, updatedUsersCount, pendingStoredCount });
    }

    // 6. Meetings (Strictly isolated to owner_id = current userId)
    if (action === "get_meetings") {
      const { page, limit } = parsePagination(req, 100, 300);
      const cacheKey = `cache:meetings:${userId}`;
      let allMeetings = await cacheGet(cacheKey);
      if (!allMeetings) {
        const { data, error } = await supabase
          .from("meetings")
          .select("*")
          .eq("owner_id", userId)
          .order("date", { ascending: true });
        if (error) throw error;
        allMeetings = (data || []).map(mapDbMeeting);
        await cacheSet(cacheKey, allMeetings, 45);
      }
      const total = allMeetings.length;
      const start = (page - 1) * limit;
      const meetings = allMeetings.slice(start, start + limit);
      return sendJson(req, res, 200, { meetings, total, page, limit, hasMore: start + meetings.length < total });
    }

    if (action === "create_meeting") {
      const b = req.body || {};
      const mtgId = sanitizeText(b.id || ("mtg_" + Date.now()), 80);
      const row = {
        id: mtgId,
        owner_id: userId,
        owner_email: authEmail,
        title: sanitizeText(b.title || "Untitled Meeting", 200),
        description: sanitizeText(b.description || "", 2000),
        organizer_id: userId,
        organizer_name: sanitizeText(b.organizerName || session.name || authEmail, 160),
        participants: Array.isArray(b.participants || b.participantIds) ? (b.participants || b.participantIds) : [],
        external_participants: Array.isArray(b.externalParticipants) ? b.externalParticipants : [],
        agenda_items: Array.isArray(b.agendaItems) ? b.agendaItems : [],
        attendance: Array.isArray(b.attendance) ? b.attendance : [],
        date: sanitizeText(b.date || new Date().toISOString().split("T")[0], 20),
        start_time: sanitizeText(b.start_time || "10:00", 20),
        duration_minutes: Number(b.duration_minutes) || 60,
        time_range: sanitizeText(b.time || (b.start_time || "10:00"), 40),
        location: sanitizeText(b.location || "", 200),
        google_meet_link: sanitizeText((b.googleMeetLink || "").trim(), 300),
        status: "Scheduled",
        priority: sanitizeText(b.priority || "Medium", 30),
        type: sanitizeText(b.type || "Departmental", 60),
        mom_status: "Draft Ready"
      };
      const { data, error } = await supabase.from("meetings").insert(row).select().single();
      if (error) throw error;
      await cacheDel(`cache:meetings:${userId}`);
      return sendJson(req, res, 200, { success: true, meeting: mapDbMeeting(data) });
    }

    if (action === "update_meeting") {
      const b = req.body || {};
      const updates = { updated_at: new Date().toISOString() };
      if (b.attendance !== undefined) updates.attendance = b.attendance;
      if (b.momStatus !== undefined) updates.mom_status = sanitizeText(b.momStatus, 40);
      if (b.status !== undefined) updates.status = sanitizeText(b.status, 40);

      const { data, error } = await supabase
        .from("meetings")
        .update(updates)
        .eq("id", sanitizeText(b.meetingId, 80))
        .eq("owner_id", userId)
        .select()
        .single();
      if (error) throw error;
      await cacheDel(`cache:meetings:${userId}`);
      return sendJson(req, res, 200, { success: true, meeting: mapDbMeeting(data) });
    }

    // 7. MoMs (Strictly isolated to owner_id = current userId)
    if (action === "get_moms") {
      const { page, limit } = parsePagination(req, 100, 300);
      const cacheKey = `cache:moms:${userId}`;
      let allMoms = await cacheGet(cacheKey);
      if (!allMoms) {
        const { data, error } = await supabase
          .from("moms")
          .select("*")
          .eq("owner_id", userId)
          .order("created_at", { ascending: false });
        if (error) throw error;
        allMoms = (data || []).map(mapDbMoM);
        await cacheSet(cacheKey, allMoms, 60);
      }
      const total = allMoms.length;
      const start = (page - 1) * limit;
      const moms = allMoms.slice(start, start + limit);
      return sendJson(req, res, 200, { moms, total, page, limit, hasMore: start + moms.length < total });
    }

    if (action === "save_mom") {
      const b = req.body || {};
      const momId = sanitizeText(b.id || ("mom_" + Date.now()), 80);
      const row = {
        id: momId,
        owner_id: userId,
        meeting_id: b.meetingId ? sanitizeText(b.meetingId, 80) : null,
        reference_no: sanitizeText(b.reference_no || "", 120),
        meeting_number: sanitizeText(b.meetingNumber || "", 60),
        title: sanitizeText(b.title || "Minutes of Meeting", 200),
        date: sanitizeText(b.date || "", 30),
        time_range: sanitizeText(b.time || "", 40),
        status: sanitizeText(b.status || "Draft Ready", 40),
        author: sanitizeText(b.author || session.name || authEmail, 160),
        attendees: Array.isArray(b.attendees) ? b.attendees : [],
        decisions: Array.isArray(b.decisions) ? b.decisions : [],
        deliberations: Array.isArray(b.deliberations) ? b.deliberations : [],
        summary: sanitizeText(b.summary || "", 4000),
        action_items: Array.isArray(b.actionItems) ? b.actionItems : [],
        updated_at: new Date().toISOString()
      };
      const { data, error } = await supabase.from("moms").upsert(row, { onConflict: "id" }).select().single();
      if (error) throw error;
      await cacheDel(`cache:moms:${userId}`);
      return sendJson(req, res, 200, { success: true, mom: mapDbMoM(data) });
    }

    // 8. Notifications (Strictly isolated to user_id)
    if (action === "get_notifications") {
      const { page, limit } = parsePagination(req, 50, 200);
      const cacheKey = `cache:notifications:${userId}`;
      let allNotifications = await cacheGet(cacheKey);
      if (!allNotifications) {
        const { data, error } = await supabase
          .from("notifications")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: false });
        if (error) throw error;
        allNotifications = data || [];
        await cacheSet(cacheKey, allNotifications, 30);
      }
      const total = allNotifications.length;
      const start = (page - 1) * limit;
      const notifications = allNotifications.slice(start, start + limit);
      return sendJson(req, res, 200, { notifications, total, page, limit, hasMore: start + notifications.length < total });
    }

    if (action === "mark_notifications_read") {
      const { error } = await supabase
        .from("notifications")
        .update({ is_read: true })
        .eq("user_id", userId);
      if (error) throw error;
      await cacheDel(`cache:notifications:${userId}`);
      return sendJson(req, res, 200, { success: true });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Database error" });
  }
}

function mapDbUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    avatar: u.avatar || "",
    role: u.role || "faculty",
    designation: u.designation || "",
    department: u.department || "",
    empId: u.emp_id || "",
    employee_id: u.emp_id || "",
    cabin: u.cabin || "",
    phone: u.phone || "",
    bio: u.bio || "",
    onboarded: Boolean(u.onboarded),
    gcalSynced: Boolean(u.gcal_synced),
    timetableUploaded: Boolean(u.timetable_uploaded),
    status_label: u.status_label || "Available"
  };
}

function mapDbMeeting(m) {
  return {
    id: m.id,
    ownerId: m.owner_id,
    title: m.title,
    description: m.description,
    organizerId: m.organizer_id,
    organizerName: m.organizer_name,
    participants: m.participants || [],
    externalParticipants: m.external_participants || [],
    agendaItems: m.agenda_items || [],
    attendance: m.attendance || [],
    date: m.date,
    start_time: m.start_time,
    duration_minutes: m.duration_minutes,
    time: m.time_range,
    location: m.location,
    googleMeetLink: m.google_meet_link || "",
    status: m.status,
    priority: m.priority,
    type: m.type,
    momStatus: m.mom_status
  };
}

function mapDbMoM(m) {
  return {
    id: m.id,
    meetingId: m.meeting_id,
    reference_no: m.reference_no,
    meetingNumber: m.meeting_number,
    title: m.title,
    meetingTitle: m.title,
    date: m.date,
    time: m.time_range,
    status: m.status,
    author: m.author,
    attendees: m.attendees || [],
    decisions: m.decisions || [],
    deliberations: m.deliberations || [],
    summary: m.summary,
    actionItems: m.action_items || []
  };
}

function normalizeFacultyKey(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/\((vf|jrf|srf|coordinator|theory|lab|gp\d*|gr\.?\s*[a-z0-9]+)\)/gi, " ")
    .replace(/\b(prof|dr|mr|mrs|ms|km|gs|shri|smt)\.?\b/gi, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function claimPendingTimetableIfMatched(supabase, userId, userName) {
  try {
    const userKey = normalizeFacultyKey(userName);
    if (!userKey) return false;
    const { data: allPending } = await supabase.from("pending_timetables").select("*");
    if (!allPending || allPending.length === 0) return false;

    const exactMatches = allPending.filter(p => p.faculty_key === userKey);
    if (exactMatches.length === 1) {
      const matched = exactMatches[0];
      await supabase.from("timetables").upsert(
        { user_id: userId, entries: matched.entries || [], updated_at: new Date().toISOString() },
        { onConflict: "user_id" }
      );
      await supabase.from("users").update({ timetable_uploaded: (matched.entries || []).length > 0 }).eq("id", userId);
      await supabase.from("pending_timetables").delete().eq("faculty_key", matched.faculty_key);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
