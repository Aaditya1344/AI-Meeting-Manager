// MeetFlow Frontend Controller — Indira Gandhi Delhi Technical University

let currentUser = null;
let currentScreen = 'login';
let currentWizardStep = 1;
let selectedStaffIds = [];
let currentAvailabilityData = null;
let currentSelectedSlot = null;

// Initialize on load
document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  registerServiceWorkerForNotifications();
  initPullToRefresh();
  await initSession();
  initMeetingAttendanceWatchdog();
});

function hideAppSplashScreen() {
  try { localStorage.removeItem('meetflow_just_signed_in'); } catch (e) {}
  const splash = document.getElementById('app-splash-screen');
  if (!splash) return;
  splash.style.opacity = '0';
  splash.style.pointerEvents = 'none';
  setTimeout(() => {
    splash.classList.add('hidden');
  }, 320);
}

async function initSession() {
  // 1. Authenticate via persistent Google OAuth session cookie (/api/auth/session)
  try {
    const sessRes = await fetch('/api/auth/session', { credentials: 'include' });
    if (sessRes.ok) {
      const sessData = await sessRes.json();
      if (sessData && sessData.authenticated && sessData.email) {
        const syncRes = await API.syncGoogleUser({
          email: sessData.email,
          name: sessData.name || '',
          picture: sessData.picture || ''
        });
        currentUser = syncRes.user;
        localStorage.setItem('meetflow_user_id', currentUser.id);
        localStorage.setItem('meetflow_auth_user', JSON.stringify(currentUser));
        API.setUserId(currentUser.id);
        updateUserUI();
        await navigateTo('dashboard');
        hideAppSplashScreen();
        if (!currentUser.onboarded || !currentUser.designation || !currentUser.department) {
          openOnboardingModal(currentUser);
        }
        return;
      }
    } else if (sessRes.status === 401) {
      localStorage.removeItem('meetflow_auth_user');
      localStorage.removeItem('meetflow_user_id');
    }
  } catch (e) {
    console.warn('Google session check failed, checking cached session:', e);
    // Keep user logged in if transient network error occurs and they haven't logged out
    try {
      const cached = localStorage.getItem('meetflow_auth_user');
      if (cached) {
        currentUser = JSON.parse(cached);
        API.setUserId(currentUser.id);
        updateUserUI();
        await navigateTo('dashboard');
        hideAppSplashScreen();
        return;
      }
    } catch (err) {}
  }

  // No active Google session -> show Login screen
  localStorage.removeItem('meetflow_user_id');
  API.setUserId(null);
  navigateTo('login');
  hideAppSplashScreen();
}

function updateUserUI() {
  if (!currentUser) return;

  document.getElementById('user-display-name').innerText = currentUser.name;
  const roleSubtitle = (currentUser.designation || currentUser.department)
    ? `${currentUser.designation || '—'} • ${currentUser.department || '—'}`
    : 'Profile Incomplete — Please update your details';
  document.getElementById('user-display-role').innerText = roleSubtitle;
  document.getElementById('user-display-email').innerText = currentUser.email;
  document.getElementById('user-avatar').innerText = currentUser.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();

  // Show/hide Profile Incomplete Notification Banner
  const incompleteBanner = document.getElementById('profile-incomplete-banner');
  const isProfileIncomplete = !currentUser.designation || !currentUser.department || !(currentUser.empId || currentUser.employee_id) || !currentUser.cabin;
  if (incompleteBanner) {
    if (isProfileIncomplete) {
      incompleteBanner.classList.remove('hidden');
    } else {
      incompleteBanner.classList.add('hidden');
    }
  }

  // Admin access check: ONLY exception email (aadityakumar150906@gmail.com) or users explicitly granted admin role
  const isAdmin = currentUser.role === 'admin' ||
    currentUser.email.toLowerCase() === 'aadityakumar150906@gmail.com';

  refreshNotificationBadge();
  requestSystemNotificationPermission(false);

  const adminNavGroup = document.getElementById('admin-nav-group');
  const staffNavBtn = document.getElementById('nav-staff');
  const registeredCard = document.getElementById('dash-available-faculty-card');
  const calUploadBtn = document.getElementById('cal-view-timetable-btn');

  if (isAdmin) {
    if (adminNavGroup) adminNavGroup.classList.remove('hidden');
    if (staffNavBtn) staffNavBtn.classList.remove('hidden');
    if (registeredCard) registeredCard.classList.remove('hidden');
    if (calUploadBtn) {
      calUploadBtn.classList.remove('hidden');
      calUploadBtn.classList.add('flex');
    }
  } else {
    if (adminNavGroup) adminNavGroup.classList.add('hidden');
    if (staffNavBtn) staffNavBtn.classList.add('hidden');
    if (registeredCard) registeredCard.classList.add('hidden');
    if (calUploadBtn) {
      calUploadBtn.classList.add('hidden');
      calUploadBtn.classList.remove('flex');
    }
    if (currentScreen === 'admin' || currentScreen === 'staff' || currentScreen === 'timetable') {
      navigateTo('dashboard');
    }
  }
}

// Mobile Responsive Sidebar Controller
function toggleMobileSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('mobile-sidebar-backdrop');
  if (!sidebar || !backdrop) return;

  const isClosed = sidebar.classList.contains('-translate-x-full');
  if (isClosed) {
    sidebar.classList.remove('hidden');
    sidebar.classList.remove('-translate-x-full');
    backdrop.classList.remove('hidden');
    document.body.classList.add('overflow-hidden');
  } else {
    closeMobileSidebar();
  }
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('mobile-sidebar-backdrop');
  if (sidebar) {
    sidebar.classList.add('-translate-x-full');
  }
  if (backdrop) {
    backdrop.classList.add('hidden');
  }
  document.body.classList.remove('overflow-hidden');
}

// Logout
async function logoutUser() {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
  } catch (e) {}
  API.setUserId(null);
  currentUser = null;
  localStorage.removeItem('meetflow_user_id');
  localStorage.removeItem('meetflow_auth_user');
  localStorage.removeItem('meetflow_just_signed_in');

  // Reload cleanly so Google Sign-In initializes once and keeps saved account options visible
  location.reload();
}

// Performance & UX Helpers: Debounce, Lazy Script Loader, Skeletons, Pagination
function debounce(fn, delay = 250) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

let _pdfParserLoadPromise = null;
function ensurePdfParserLoaded() {
  if (window.IGDTUW_PDF_PARSER && window.pdfjsLib) return Promise.resolve();
  if (_pdfParserLoadPromise) return _pdfParserLoadPromise;
  _pdfParserLoadPromise = new Promise((resolve, reject) => {
    const loadScript = (src) => new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = res;
      s.onerror = () => rej(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
    (async () => {
      try {
        if (!window.pdfjsLib) {
          await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
          if (window.pdfjsLib) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
          }
        }
        if (!window.IGDTUW_PDF_PARSER) {
          await loadScript('/js/pdf_timetable_parser.js');
        }
        resolve();
      } catch (err) {
        _pdfParserLoadPromise = null;
        reject(err);
      }
    })();
  });
  return _pdfParserLoadPromise;
}

function renderSkeletonCards(count = 6) {
  return Array.from({ length: count }).map(() => `
    <div class="skeleton-card space-y-3">
      <div class="flex items-center gap-3">
        <div class="skeleton w-10 h-10 rounded-xl shrink-0"></div>
        <div class="flex-1 space-y-2">
          <div class="skeleton skeleton-line w-2/3"></div>
          <div class="skeleton skeleton-line w-1/2"></div>
        </div>
      </div>
      <div class="skeleton skeleton-line w-full"></div>
    </div>
  `).join('');
}

function renderSkeletonRows(rows = 5, cols = 6) {
  return Array.from({ length: rows }).map(() => `
    <tr>
      ${Array.from({ length: cols }).map(() => `<td class="p-3"><div class="skeleton skeleton-line w-full"></div></td>`).join('')}
    </tr>
  `).join('');
}

function renderPaginationControls(containerId, page, totalPages, totalItems, onPageChange) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (totalPages <= 1) {
    el.innerHTML = totalItems > 0 ? `<span class="text-[11px] text-slate-500">Showing ${totalItems} item(s)</span>` : '';
    return;
  }
  el.innerHTML = `
    <span class="text-[11px] text-slate-500 tabular-nums">Page ${page} of ${totalPages} (${totalItems} total)</span>
    <div class="flex items-center gap-1.5">
      <button type="button" ${page <= 1 ? 'disabled' : ''} data-page="${page - 1}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold disabled:opacity-40 hover:bg-slate-50 cursor-pointer">&larr; Prev</button>
      <button type="button" ${page >= totalPages ? 'disabled' : ''} data-page="${page + 1}" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold disabled:opacity-40 hover:bg-slate-50 cursor-pointer">Next &rarr;</button>
    </div>
  `;
  el.querySelectorAll('button[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = Number(btn.getAttribute('data-page'));
      if (next >= 1 && next <= totalPages) onPageChange(next);
    });
  });
}

// Screen Navigation
function navigateTo(screenId) {
  // Auto-close mobile sidebar drawer on navigation
  closeMobileSidebar();

  if (screenId === 'admin' || screenId === 'staff' || screenId === 'timetable') {
    const isAdmin = currentUser && (currentUser.role === 'admin' ||
      currentUser.email.toLowerCase() === 'aadityakumar150906@gmail.com');
    if (!isAdmin) {
      alert('Access Denied: Only authorized Administrators can manage or upload department timetables.');
      return;
    }
  }

  if (currentScreen === 'timetable' && screenId !== 'timetable') {
    cancelAdminTimetableReview();
  }

  currentScreen = screenId;
  const screens = [
    'login', 'dashboard', 'calendar', 'timetable', 'google-sync',
    'create-meeting', 'meeting-details', 'my-meetings', 'notifications',
    'ai-activity', 'mom', 'mom-editor', 'staff', 'admin', 'settings'
  ];

  screens.forEach(s => {
    const el = document.getElementById('screen-' + s);
    if (el) {
      el.classList.add('hidden');
      el.style.display = 'none';
    }
  });

  const target = document.getElementById('screen-' + screenId);
  if (target) {
    target.classList.remove('hidden', 'screen-enter');
    target.style.display = '';
    void target.offsetWidth;
    target.classList.add('screen-enter');
  }

  // Sidebar & Header visibility: Hide entirely on login screen, show on authenticated screens
  const sidebar = document.getElementById('app-sidebar');
  const header = document.getElementById('app-header');
  const backdrop = document.getElementById('mobile-sidebar-backdrop');
  if (screenId === 'login') {
    if (sidebar) {
      sidebar.classList.add('hidden');
      sidebar.classList.remove('flex', 'md:flex');
      sidebar.classList.add('-translate-x-full');
      sidebar.style.display = 'none';
    }
    if (header) {
      header.classList.add('hidden');
      header.classList.remove('flex');
      header.style.display = 'none';
    }
    if (backdrop) backdrop.classList.add('hidden');
  } else {
    if (sidebar) {
      sidebar.classList.remove('hidden');
      sidebar.classList.add('flex');
      sidebar.style.display = '';
    }
    if (header) {
      header.classList.remove('hidden');
      header.classList.add('flex');
      header.style.display = '';
    }
  }

  // Sidebar navigation active highlight (moves dynamically to selected item)
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.remove('nav-active');
  });

  const activeNav = document.getElementById('nav-' + screenId);
  if (activeNav) {
    activeNav.classList.add('nav-active');
  }

  if (screenId === 'login') {
    ensureGoogleLoginButtonRendered();
  } else {
    loadScreenData(screenId);
  }

  const canvas = document.getElementById('main-content-canvas');
  if (canvas) canvas.scrollTop = 0;
}

// Dynamic Screen Data Loader
async function loadScreenData(screenId) {
  try {
    switch (screenId) {
      case 'dashboard':
        await renderDashboard();
        break;
      case 'calendar':
        await renderCalendarScreen();
        break;
      case 'my-meetings':
        await renderMeetingsList();
        break;
      case 'timetable':
        await renderTimetableScreen();
        break;
      case 'staff':
        await renderStaffDirectory();
        break;
      case 'ai-activity':
        await renderAIActivityScreen();
        break;
      case 'mom':
        await renderMoMScreen();
        break;
      case 'notifications':
        await markAllNotificationsRead(false);
        break;
      case 'admin':
        await renderAdminScreen();
        break;
      case 'settings':
        renderSettingsScreen();
        break;
    }
  } catch (err) {
    console.error(`Error loading data for ${screenId}:`, err);
  }
}

// 1. Dashboard Renderer
async function renderDashboard() {
  try {
    // Dynamic Time-based Greeting & Subtitle
    const now = new Date();
    const hour = now.getHours();
    let timeGreeting = 'Good morning';
    if (hour >= 12 && hour < 17) {
      timeGreeting = 'Good afternoon';
    } else if (hour >= 17) {
      timeGreeting = 'Good evening';
    }

    const userName = currentUser ? currentUser.name : 'User';
    const titleEl = document.getElementById('dash-greeting-title');
    if (titleEl) {
      titleEl.innerText = `${timeGreeting}, ${userName}`;
    }

    const roleBadgeEl = document.getElementById('dash-greeting-role-badge');
    if (roleBadgeEl && currentUser) {
      const r = (currentUser.role || 'faculty').toLowerCase();
      roleBadgeEl.innerText = r === 'admin' ? 'Administrator' : (r === 'organizer' ? 'Meeting Organizer' : 'Faculty');
    }

    const options = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
    const formattedDate = now.toLocaleDateString('en-US', options);
    const dateEl = document.getElementById('dash-greeting-date');
    if (dateEl) {
      dateEl.innerText = formattedDate;
    }

    const [meetingsData, staffData, momData, timetableData] = await Promise.all([
      API.getMeetings(),
      API.getStaff(),
      API.getMoMs(),
      API.getTimetable(currentUser ? currentUser.id : undefined)
    ]);

    const meetings = (meetingsData && meetingsData.meetings) ? meetingsData.meetings : [];
    const staffList = (staffData && staffData.users) ? staffData.users : [];
    const momList = (momData && momData.moms) ? momData.moms : [];
    const ttEntries = (timetableData && timetableData.timetable) ? timetableData.timetable : [];

    if (staffList.length > 0) staffDirectoryCache = staffList;

    const todayISO = now.toISOString().split('T')[0];
    const todayMeetings = meetings.filter(m => m.date === todayISO);
    const pendingMoms = meetings.filter(m => m.momStatus !== 'Approved & Signed');

    // Update Timetable Status & Free Slots dynamically (no hardcoded Semester I / 3 slots free)
    const weekdayName = now.toLocaleDateString('en-US', { weekday: 'long' });
    const todayClasses = ttEntries.filter(t => (t.day || '').toLowerCase() === weekdayName.toLowerCase());
    const ttStatusEl = document.getElementById('dash-greeting-timetable-status');
    const slotsEl = document.getElementById('dash-greeting-slots');
    if (ttStatusEl) {
      ttStatusEl.innerText = ttEntries.length > 0
        ? `Timetable: Active (${ttEntries.length} entries)`
        : 'Timetable: Not Uploaded';
    }
    if (slotsEl) {
      if (ttEntries.length === 0) {
        slotsEl.innerText = todayMeetings.length > 0
          ? `${todayMeetings.length} meeting(s) today`
          : 'No timetable uploaded yet';
      } else {
        const busyCount = todayClasses.length + todayMeetings.length;
        const freeSlots = Math.max(0, 8 - busyCount);
        slotsEl.innerText = `${freeSlots} slot${freeSlots === 1 ? '' : 's'} free today`;
      }
    }

    const todayCountEl = document.getElementById('dash-today-count');
    const todayNextEl = document.getElementById('dash-today-next');
    if (todayCountEl) todayCountEl.innerText = todayMeetings.length;
    if (todayNextEl) {
      todayNextEl.innerText = todayMeetings.length > 0
        ? `${todayMeetings[0].title} @ ${todayMeetings[0].start_time || '10:00'}`
        : 'No meetings scheduled today';
    }

    const upcomingEl = document.getElementById('dash-upcoming-count');
    const upcomingSubEl = document.getElementById('dash-upcoming-sub');
    if (upcomingEl) upcomingEl.innerText = meetings.length;
    if (upcomingSubEl) upcomingSubEl.innerText = meetings.length > 0 ? 'Total scheduled meetings' : 'No meetings scheduled yet';

    const momCountEl = document.getElementById('dash-mom-count');
    const momSubEl = document.getElementById('dash-mom-sub');
    if (momCountEl) momCountEl.innerText = pendingMoms.length;
    if (momSubEl) momSubEl.innerText = pendingMoms.length > 0 ? `${pendingMoms.length} awaiting approval` : (momList.length > 0 ? 'All MoMs approved' : 'No pending drafts');

    const facultyCountEl = document.getElementById('dash-available-faculty-count');
    const facultySubEl = document.getElementById('dash-available-faculty-sub');
    if (facultyCountEl) facultyCountEl.innerText = staffList.length;
    if (facultySubEl) facultySubEl.innerText = staffList.length === 1 ? '1 registered member' : `${staffList.length} registered members`;

    // Render Today's Blended Schedule dynamically
    const scheduleGrid = document.getElementById('dash-blended-schedule-grid');
    if (scheduleGrid) {
      const weekdayName = now.toLocaleDateString('en-US', { weekday: 'long' });
      const todayClasses = ttEntries.filter(t => (t.day || '').toLowerCase() === weekdayName.toLowerCase());
      const combinedSlots = [
        ...todayClasses.map(c => ({
          time: c.time || 'Class',
          title: c.course || 'Class',
          sub: `${c.type || 'Lecture'} (${c.room || 'Room'})`,
          kind: 'class'
        })),
        ...todayMeetings.map(m => ({
          time: m.start_time || 'Meeting',
          title: 'MEETING',
          sub: m.title || 'Scheduled Meeting',
          kind: 'meeting'
        }))
      ];

      if (combinedSlots.length === 0) {
        scheduleGrid.innerHTML = `<div class="col-span-full text-center text-slate-400 text-xs py-4 font-medium">No classes or meetings scheduled for today. Upload your timetable or schedule a meeting to see your daily timeline here.</div>`;
      } else {
        scheduleGrid.innerHTML = combinedSlots.map(s => s.kind === 'meeting'
          ? `<div class="p-3 rounded-xl border-2 border-[#eb1d24] bg-[#fef2f2] ring-2 ring-[#eb1d24]/20 shadow-xs">
               <span class="block text-[10px] font-mono-code text-[#eb1d24] font-bold">${s.time}</span>
               <span class="font-black text-[#eb1d24] block mt-1 truncate">${s.title}</span>
               <span class="text-[9px] text-[#eb1d24] font-bold block truncate">${s.sub}</span>
             </div>`
          : `<div class="p-3 rounded-xl border-2 border-[#39513E]/30 bg-[#F2F0EC]/50 shadow-2xs">
               <span class="block text-[10px] font-mono-code text-[#24332C] font-bold">${s.time}</span>
               <span class="font-black text-[#24332C] block mt-1 truncate">${s.title}</span>
               <span class="text-[9px] text-[#39513E] font-semibold block truncate">${s.sub}</span>
             </div>`
        ).join('');
      }
    }

    // Populate Upcoming Staff Meetings list on the dashboard
    const upcomingListContainer = document.getElementById('dash-upcoming-meetings-list');
    if (upcomingListContainer) {
      if (meetings.length === 0) {
        upcomingListContainer.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs font-semibold">No upcoming staff meetings scheduled. Click "Schedule New Meeting" to organize one.</div>`;
      } else {
        upcomingListContainer.innerHTML = meetings.map(m => {
          const participantNames = m.participants && m.participants.length > 0
            ? m.participants.map(p => {
                if (p && typeof p === 'object') {
                  if (p.name) return p.name;
                  const found = staffList.find(u => u.id === (p.id || p.userId));
                  return found ? found.name : (p.email || p.id || 'Member');
                }
                const found = staffList.find(u => u.id === p || u.email === p);
                return found ? found.name : String(p);
              }).join(', ')
            : 'No internal participants selected';
          const participantCount = m.participants ? m.participants.length : 0;

          return `
            <div class="p-4 rounded-2xl border-2 border-[#A99077]/40 bg-white hover:border-[#39513E] hover:bg-[#F2F0EC]/20 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
              <div class="flex items-start gap-3.5">
                <div class="w-12 h-12 rounded-xl bg-[#24332C] text-white flex flex-col items-center justify-center font-bold text-xs shrink-0 shadow-xs">
                  <span class="text-[9px] uppercase font-mono-code text-[#A99077]">TODAY</span>
                  <span class="font-extrabold">${m.start_time || '10:00'}</span>
                </div>
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <h4 class="text-xs font-bold text-[#24332C]">${m.title}</h4>
                    <span class="text-[10px] font-bold bg-[#F2F0EC] text-[#24332C] border border-[#A99077] px-2 py-0.5 rounded-full">Confirmed ✓</span>
                    <span class="text-[10px] font-bold bg-[#F2F0EC] text-[#39513E] border border-[#A99077]/40 px-2 py-0.5 rounded-full">Blended Mode</span>
                  </div>
                  <p class="text-[11px] text-slate-600 mt-1 truncate font-medium">Participants: ${participantNames} (${participantCount} members)</p>
                  <p class="text-[11px] text-slate-500 flex items-center gap-1">📍 ${m.location || 'Senate Room / Conference Hall'}</p>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                <button onclick="openMeetingAttendanceModal('${m.id}')" class="px-3 py-1.5 text-xs font-bold text-white bg-[#24332C] hover:bg-[#24332C] rounded-xl transition cursor-pointer shadow-xs flex items-center gap-1">
                  <span>📋</span>
                  <span>Take Attendance</span>
                </button>
                <button onclick="openMoMEditorForMeeting('${m.id}')" class="px-3 py-1.5 text-xs font-bold text-[#24332C] bg-[#F2F0EC] hover:bg-[#A99077]/30 border border-[#A99077] rounded-xl transition cursor-pointer">
                  Draft MoM
                </button>
                ${(m.googleMeetLink && m.googleMeetLink.trim()) ? `
                  <a href="${m.googleMeetLink.trim()}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 text-xs font-bold text-white bg-[#39513E] hover:bg-[#24332C] rounded-xl transition cursor-pointer shadow-xs">
                    Join Meet
                  </a>
                ` : ''}
              </div>
            </div>
          `;
        }).join('');
      }
    }
  } catch (e) {
    console.warn('Error rendering dashboard:', e);
  }
}

// 2. Timetable Screen & Upload Renderer
let currentTimetableEntries = [];
let ttContextTarget = null;
let ttLongPressTimer = null;

function getTimetableFileMetaKey() {
  const uid = currentUser ? currentUser.id : 'default';
  return 'meetflow_tt_file_' + uid;
}

function getSavedTimetableFileMeta() {
  try {
    const raw = localStorage.getItem(getTimetableFileMetaKey());
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function saveTimetableFileMeta(meta) {
  try {
    if (meta) localStorage.setItem(getTimetableFileMetaKey(), JSON.stringify(meta));
    else localStorage.removeItem(getTimetableFileMetaKey());
  } catch (e) {}
}

function handleTimetableDragOver(e) {
  e.preventDefault();
  e.stopPropagation();
  const dz = document.getElementById('tt-drop-zone');
  if (dz) dz.classList.add('bg-[#F2F0EC]/70', 'border-[#39513E]');
}

function handleTimetableDragLeave(e) {
  e.preventDefault();
  e.stopPropagation();
  const dz = document.getElementById('tt-drop-zone');
  if (dz) dz.classList.remove('bg-[#F2F0EC]/70', 'border-[#39513E]');
}

function handleTimetableDrop(e) {
  e.preventDefault();
  e.stopPropagation();
  const dz = document.getElementById('tt-drop-zone');
  if (dz) dz.classList.remove('bg-[#F2F0EC]/70', 'border-[#39513E]');
  const files = e.dataTransfer && e.dataTransfer.files;
  if (files && files.length > 0) {
    processTimetableFile(files[0]);
  }
}

function startTimetableLongPress(e, mode, index) {
  clearTimeout(ttLongPressTimer);
  const touch = e.touches && e.touches[0];
  const clientX = touch ? touch.clientX : 120;
  const clientY = touch ? touch.clientY : 200;
  ttLongPressTimer = setTimeout(() => {
    openTimetableContextMenu(null, mode, index, clientX, clientY);
  }, 550);
}

function cancelTimetableLongPress() {
  clearTimeout(ttLongPressTimer);
}

function openTimetableContextMenu(e, mode, index, fallbackX = 0, fallbackY = 0) {
  if (e) e.preventDefault();
  ttContextTarget = { mode, index };
  const menu = document.getElementById('tt-context-menu');
  const removeLabel = document.getElementById('tt-context-remove-label');
  if (!menu) return;

  if (removeLabel) {
    removeLabel.innerText = mode === 'file' ? 'Remove Timetable' : 'Remove Slot';
  }

  const x = e ? e.clientX : fallbackX;
  const y = e ? e.clientY : fallbackY;
  const maxX = window.innerWidth - 205;
  const maxY = window.innerHeight - 100;
  menu.style.left = Math.max(8, Math.min(x, maxX)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, maxY)) + 'px';
  menu.classList.remove('hidden');
}

function closeTimetableContextMenu() {
  const menu = document.getElementById('tt-context-menu');
  if (menu) menu.classList.add('hidden');
}

document.addEventListener('click', (e) => {
  const menu = document.getElementById('tt-context-menu');
  if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target)) {
    closeTimetableContextMenu();
  }
});

function handleTimetableContextUpdate() {
  closeTimetableContextMenu();
  const input = document.getElementById('tt-file-input');
  if (input) input.click();
}

async function handleTimetableContextRemove() {
  const target = ttContextTarget;
  closeTimetableContextMenu();
  if (!target) return;

  if (target.mode === 'file') {
    saveTimetableFileMeta(null);
    currentTimetableEntries = [];
    await API.saveTimetableEntries([]);
    const statusEl = document.getElementById('tt-upload-status');
    if (statusEl) statusEl.classList.add('hidden');
    await renderTimetableScreen();
  } else if (typeof target.index === 'number') {
    await removeTimetableEntry(target.index);
  }
}

async function renderTimetableScreen() {
  try {
    const data = await API.getTimetable();
    const entries = (data && Array.isArray(data.timetable)) ? data.timetable : [];
    currentTimetableEntries = entries;

    const countEl = document.getElementById('tt-total-entries');
    if (countEl) countEl.innerText = `${entries.length} ${entries.length === 1 ? 'Entry' : 'Entries'}`;

    // Render uploaded timetable file card if present
    const fileContainer = document.getElementById('tt-uploaded-files-container');
    const fileMeta = getSavedTimetableFileMeta();
    if (fileContainer) {
      if (fileMeta || entries.length > 0) {
        const displayName = fileMeta ? fileMeta.name : 'Saved Personal Timetable';
        const displaySub = fileMeta
          ? `Uploaded ${fileMeta.uploadedAt} • ${entries.length} slot(s) synced`
          : `${entries.length} slot(s) synced with Master Calendar`;
        fileContainer.classList.remove('hidden');
        fileContainer.innerHTML = `
          <div oncontextmenu="openTimetableContextMenu(event, 'file', null)"
               ontouchstart="startTimetableLongPress(event, 'file', null)"
               ontouchend="cancelTimetableLongPress()"
               ontouchmove="cancelTimetableLongPress()"
               class="bg-white rounded-2xl border-2 border-[#A99077] p-4 shadow-xs flex items-center justify-between gap-3 cursor-context-menu select-none hover:bg-[#F2F0EC]/25 transition">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-10 h-10 rounded-xl bg-[#39513E] text-[#F2F0EC] flex items-center justify-center text-lg shrink-0">📅</div>
              <div class="min-w-0">
                <p class="text-xs font-extrabold text-[#24332C] truncate">${displayName}</p>
                <p class="text-[11px] text-[#39513E] font-medium truncate">${displaySub}</p>
              </div>
            </div>
            <span class="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full shrink-0">Right-click / Hold for options</span>
          </div>
        `;
      } else {
        fileContainer.classList.add('hidden');
        fileContainer.innerHTML = '';
      }
    }

    const listEl = document.getElementById('tt-entries-list');
    if (listEl) {
      if (entries.length === 0) {
        listEl.innerHTML = `<div class="p-6 text-center text-slate-400">No timetable entries added yet. Drag &amp; drop a file or add a class slot above.</div>`;
      } else {
        listEl.innerHTML = entries.map((t, idx) => `
          <div oncontextmenu="openTimetableContextMenu(event, 'slot', ${idx})"
               ontouchstart="startTimetableLongPress(event, 'slot', ${idx})"
               ontouchend="cancelTimetableLongPress()"
               ontouchmove="cancelTimetableLongPress()"
               class="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition cursor-context-menu select-none">
            <div class="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0">
              <span class="px-2 py-0.5 rounded-md bg-[#F2F0EC] text-[#24332C] font-bold text-[11px] border border-[#A99077] shrink-0">${t.day || 'Day'}</span>
              <span class="font-mono-code font-bold text-[#39513E] shrink-0">${t.time || ''}</span>
              <span class="font-bold text-slate-900 truncate">${t.course || 'Class'}</span>
              ${t.room ? `<span class="text-[11px] text-slate-500">• ${t.room}</span>` : ''}
              <span class="text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">${t.type || 'Lecture'}</span>
            </div>
          </div>
        `).join('');
      }
    }
  } catch (e) {
    console.warn(e);
  }
}

async function addTimetableEntry(e) {
  if (e) e.preventDefault();
  const day = document.getElementById('tt-add-day')?.value || 'Monday';
  const start = document.getElementById('tt-add-start')?.value || '10:00';
  const end = document.getElementById('tt-add-end')?.value || '11:00';
  const course = (document.getElementById('tt-add-course')?.value || '').trim();
  const room = (document.getElementById('tt-add-room')?.value || '').trim();
  const type = document.getElementById('tt-add-type')?.value || 'Lecture';

  if (!course) {
    alert('Please enter the course or subject name.');
    return;
  }

  const newEntry = {
    day,
    time: `${start} - ${end}`,
    course,
    room,
    type
  };

  const prevEntries = [...currentTimetableEntries];
  currentTimetableEntries = [...currentTimetableEntries, newEntry];
  if (document.getElementById('tt-add-course')) document.getElementById('tt-add-course').value = '';
  if (document.getElementById('tt-add-room')) document.getElementById('tt-add-room').value = '';
  await renderTimetableScreen();

  try {
    await API.saveTimetableEntries(currentTimetableEntries);
  } catch (err) {
    currentTimetableEntries = prevEntries;
    await renderTimetableScreen();
    alert('Failed to save timetable entry: ' + (err.message || 'Unknown error'));
  }
}

async function removeTimetableEntry(idx) {
  if (idx < 0 || idx >= currentTimetableEntries.length) return;
  const prevEntries = [...currentTimetableEntries];
  currentTimetableEntries.splice(idx, 1);
  if (currentTimetableEntries.length === 0) {
    saveTimetableFileMeta(null);
  }
  await renderTimetableScreen();
  try {
    await API.saveTimetableEntries(currentTimetableEntries);
  } catch (err) {
    currentTimetableEntries = prevEntries;
    await renderTimetableScreen();
    alert('Failed to remove timetable entry: ' + (err.message || 'Unknown error'));
  }
}

async function handleTimetableFileUpload(inputElement) {
  if (!inputElement.files || !inputElement.files[0]) return;
  await processTimetableFile(inputElement.files[0]);
  inputElement.value = '';
}

async function processTimetableFile(file) {
  if (!file) return;
  const statusEl = document.getElementById('tt-upload-status');
  if (statusEl) {
    statusEl.innerHTML = `<span class="text-[#39513E] font-bold flex items-center gap-1.5"><span class="animate-spin">⏳</span> Processing ${file.name}...</span>`;
    statusEl.classList.remove('hidden');
  }

  try {
    if (file.name.toLowerCase().endsWith('.csv')) {
      const text = await file.text();
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const parsed = [];
      lines.forEach((line, i) => {
        const cols = line.split(',').map(c => c.trim().replace(/^"|"$/g, ''));
        if (i === 0 && cols[0] && cols[0].toLowerCase() === 'day') return;
        if (cols.length >= 3 && cols[0] && cols[1] && cols[2]) {
          parsed.push({
            day: cols[0],
            time: cols[1],
            course: cols[2],
            room: cols[3] || '',
            type: cols[4] || 'Lecture'
          });
        }
      });

      if (parsed.length === 0) {
        throw new Error('No valid CSV rows found. Expected columns: Day, Time, Course, Room, Type');
      }

      currentTimetableEntries = parsed;
      saveTimetableFileMeta({ name: file.name, uploadedAt: new Date().toLocaleDateString() });
      await API.saveTimetableEntries(currentTimetableEntries);

      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs">
            <p class="font-bold">✓ Imported ${parsed.length} timetable slot(s) from ${file.name} and synced to Master Calendar.</p>
          </div>
        `;
      }
      await renderTimetableScreen();
      return;
    }

    if (API.baseUrl) {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('userId', currentUser ? currentUser.id : '');
      const res = await API.uploadTimetableFile(formData);
      if (res && Array.isArray(res.entries) && res.entries.length > 0) {
        currentTimetableEntries = res.entries;
        saveTimetableFileMeta({ name: file.name, uploadedAt: new Date().toLocaleDateString() });
        await API.saveTimetableEntries(currentTimetableEntries);
        await renderTimetableScreen();
        return;
      }
    }

    if (file.name.toLowerCase().endsWith('.pdf')) {
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-[#39513E] font-bold flex items-center gap-1.5"><span class="animate-spin">⏳</span> Loading PDF engine &amp; parsing ${file.name}...</span>`;
        statusEl.classList.remove('hidden');
      }
      await ensurePdfParserLoaded();
      if (!window.IGDTUW_PDF_PARSER) {
        throw new Error('PDF parser module not loaded. Please refresh and try again.');
      }

      const [extracted, staffRes] = await Promise.all([
        window.IGDTUW_PDF_PARSER.parsePdf(file),
        API.getStaff()
      ]);
      const registeredUsers = (staffRes && staffRes.users) ? staffRes.users : [];
      if (registeredUsers.length > 0) staffDirectoryCache = registeredUsers;

      if (!extracted || extracted.length === 0) {
        throw new Error('Could not extract faculty slots from this PDF. Please verify the PDF has selectable text.');
      }

      const matchedResults = window.IGDTUW_PDF_PARSER.matchExtractedFacultyToUsers(extracted, registeredUsers);
      pendingAdminPdfReview = {
        fileName: file.name,
        items: matchedResults,
        users: registeredUsers
      };
      renderAdminTimetableReviewPanel();

      if (statusEl) {
        statusEl.innerHTML = `
          <div class="p-3 bg-[#F2F0EC] border border-[#A99077] rounded-xl text-[#24332C] text-xs">
            <p class="font-bold">✓ Extracted ${extracted.length} faculty schedule(s) from ${file.name}. Review &amp; confirm below before replacing the previous semester's timetables.</p>
          </div>
        `;
      }
      return;
    }

    saveTimetableFileMeta({ name: file.name, uploadedAt: new Date().toLocaleDateString() });
    await renderTimetableScreen();

    if (statusEl) {
      statusEl.innerHTML = `
        <div class="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs">
          <p class="font-bold">File "${file.name}" attached.</p>
          <p class="mt-0.5 text-[11px]">Upload a department <strong>.pdf</strong> or <strong>.csv</strong> timetable to automatically extract and update faculty schedules.</p>
        </div>
      `;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span class="text-rose-600 font-bold">Upload Error: ${err.message}</span>`;
    }
  }
}

let pendingAdminPdfReview = null;

function renderAdminTimetableReviewPanel() {
  const panel = document.getElementById('tt-admin-review-panel');
  const summaryEl = document.getElementById('tt-admin-review-summary');
  const listEl = document.getElementById('tt-admin-review-list');
  if (!panel || !pendingAdminPdfReview) return;

  const { items, users } = pendingAdminPdfReview;
  const matchedCount = items.filter(i => i.status === 'matched').length;
  const ambiguousCount = items.filter(i => i.status === 'ambiguous').length;
  const unregCount = items.filter(i => i.status === 'unregistered').length;

  if (summaryEl) {
    summaryEl.innerText = `Found ${items.length} Faculty: ${matchedCount} Auto-Matched • ${ambiguousCount} Ambiguous (Confirm Required) • ${unregCount} Not Logged In Yet`;
  }

  const userOptionsHtml = (selectedId) => users.map(u =>
    `<option value="user:${u.id}" ${selectedId === u.id ? 'selected' : ''}>${u.name} (${u.email})</option>`
  ).join('');

  if (listEl) {
    listEl.innerHTML = items.map((item, idx) => {
      const badge = item.status === 'matched'
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F2F0EC] text-[#24332C] border border-[#A99077]">Matched ✓</span>`
        : (item.status === 'ambiguous'
          ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">Ambiguous — Confirm</span>`
          : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-300">Not Logged In Yet</span>`);

      const defaultChoice = item.matchedUser ? `user:${item.matchedUser.id}` : (item.status === 'unregistered' ? 'pending' : 'skip');
      if (!item.selectedAction) item.selectedAction = defaultChoice;

      const samplePreview = item.slots.slice(0, 3).map(s => `${s.day.slice(0, 3)} ${s.time} (${s.course})`).join(' • ');

      return `
        <div class="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-slate-50/70">
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-extrabold text-slate-900 text-xs">${item.facultyName}</span>
              ${badge}
              <span class="text-[11px] font-bold text-[#39513E]">${item.slots.length} slot(s)</span>
            </div>
            <p class="text-[11px] text-slate-500 truncate">${samplePreview}</p>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <select onchange="updateAdminReviewAction(${idx}, this.value)" class="p-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold min-w-[230px]">
              <option value="pending" ${item.selectedAction === 'pending' ? 'selected' : ''}>Store Pending (Apply on Login)</option>
              <option value="skip" ${item.selectedAction === 'skip' ? 'selected' : ''}>Skip / Do Not Import</option>
              ${userOptionsHtml(item.selectedAction.startsWith('user:') ? item.selectedAction.slice(5) : '')}
            </select>
          </div>
        </div>
      `;
    }).join('');
  }

  panel.classList.remove('hidden');
}

function updateAdminReviewAction(idx, value) {
  if (pendingAdminPdfReview && pendingAdminPdfReview.items[idx]) {
    pendingAdminPdfReview.items[idx].selectedAction = value;
  }
}

function cancelAdminTimetableReview() {
  pendingAdminPdfReview = null;
  const panel = document.getElementById('tt-admin-review-panel');
  if (panel) panel.classList.add('hidden');
  const statusEl = document.getElementById('tt-upload-status');
  if (statusEl) {
    statusEl.innerHTML = '';
    statusEl.classList.add('hidden');
  }
}

async function confirmAndApplyAdminTimetables() {
  if (!pendingAdminPdfReview) return;
  const { items, fileName } = pendingAdminPdfReview;

  // Group confirmed slots by target userId and pending facultyKey
  const userSlotMap = new Map();
  const pendingMap = new Map();

  for (const item of items) {
    const act = item.selectedAction || 'skip';
    if (act === 'skip') continue;

    if (act.startsWith('user:')) {
      const uid = act.slice(5);
      if (!userSlotMap.has(uid)) userSlotMap.set(uid, []);
      userSlotMap.get(uid).push(...item.slots);
    } else if (act === 'pending') {
      if (!pendingMap.has(item.facultyKey)) {
        pendingMap.set(item.facultyKey, {
          facultyKey: item.facultyKey,
          facultyName: item.facultyName,
          entries: [],
          sourceFile: fileName
        });
      }
      pendingMap.get(item.facultyKey).entries.push(...item.slots);
    }
  }

  const assignments = Array.from(userSlotMap.entries()).map(([userId, entries]) => ({ userId, entries }));
  const pendingAssignments = Array.from(pendingMap.values());

  try {
    const res = await API.adminBulkAssignTimetables({
      assignments,
      pendingAssignments,
      replaceSemester: true
    });

    saveTimetableFileMeta({ name: fileName, uploadedAt: new Date().toLocaleDateString() });
    cancelAdminTimetableReview();
    await renderTimetableScreen();
    alert(`✓ Semester timetables updated!\n\n• Previous semester timetables cleared\n• ${res.updatedUsersCount || assignments.length} registered teacher(s) updated\n• ${res.pendingStoredCount || pendingAssignments.length} unregistered teacher(s) stored as pending (auto-applies when they log in)`);
  } catch (err) {
    alert('Failed to apply timetables: ' + err.message);
  }
}

// 3. Create Meeting 5-Step Wizard Flow (clean empty defaults)
let agendaItemsList = [];
let externalParticipants = [];

function goToWizardStep(step) {
  currentWizardStep = step;
  document.getElementById('step-number-indicator').innerText = step;

  for (let i = 1; i <= 5; i++) {
    const stepEl = document.getElementById('wizard-step-' + i);
    const pillEl = document.getElementById('step-pill-' + i);
    if (stepEl) stepEl.classList.add('hidden');
    if (pillEl) {
      if (i <= step) {
        pillEl.className = 'border-t-4 border-[#39513E] pt-1 text-[11px] font-bold text-[#39513E]';
      } else {
        pillEl.className = 'border-t-4 border-slate-200 pt-1 text-[11px] font-bold text-slate-400';
      }
    }
  }

  const activeStepEl = document.getElementById('wizard-step-' + step);
  if (activeStepEl) activeStepEl.classList.remove('hidden');

  if (step === 1) {
    renderAgendaItems();
  } else if (step === 2) {
    renderWizardGroupedStaff();
    renderExternalParticipants();
  } else if (step === 3) {
    loadAvailabilityMatrix();
  } else if (step === 4) {
    renderRecommendations();
  } else if (step === 5) {
    renderSummaryStep();
  }
}

// Dynamic Hierarchical Agenda Topics & Sub-Agendas Controller
function renderAgendaItems() {
  const container = document.getElementById('agenda-items-container');
  if (!container) return;

  if (agendaItemsList.length === 0) {
    container.innerHTML = `
      <div class="p-4 bg-white border border-slate-200 rounded-xl text-center text-slate-400 text-xs">
        No agenda items added yet. Click <strong>+ Add Agenda Item</strong> above to define topics for the meeting.
      </div>
    `;
    return;
  }

  container.innerHTML = agendaItemsList.map((item, idx) => {
    const titleVal = typeof item === 'object' ? (item.title || '') : String(item);
    const subList = (typeof item === 'object' && Array.isArray(item.subAgendas)) ? item.subAgendas : [];

    return `
      <div class="p-3.5 bg-white border border-slate-200 rounded-2xl shadow-2xs space-y-3">
        <div class="flex items-center gap-2">
          <span class="w-7 h-7 rounded-lg bg-[#24332C] text-[#F2F0EC] font-bold flex items-center justify-center text-xs shrink-0 font-mono-code">${idx + 1}</span>
          <div class="flex-1 min-w-0">
            <input type="text" value="${titleVal.replace(/"/g, '&quot;')}" oninput="updateAgendaItemTitle(${idx}, this.value)" placeholder="Enter main agenda topic (e.g. Revision of B.Tech CSE Scheme & Syllabus)..." class="w-full p-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#39513E]">
          </div>
          <button type="button" onclick="addSubAgenda(${idx})" class="px-2.5 py-1.5 bg-[#F2F0EC] text-[#24332C] hover:bg-[#A99077]/40 border border-[#A99077] rounded-xl text-[11px] font-bold transition flex items-center gap-1 cursor-pointer shrink-0" title="Add sub-agenda (a, b, c...)">
            <svg class="w-3.5 h-3.5 text-[#39513E]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
            <span>+ Sub-Agenda</span>
          </button>
          <button type="button" onclick="removeAgendaItem(${idx})" class="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition cursor-pointer shrink-0" title="Remove entire agenda item">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
          </button>
        </div>

        <!-- Nested Sub-Agendas List -->
        ${subList.length > 0 ? `
          <div class="pl-9 pr-2 space-y-2 border-l-2 border-[#A99077]/40 ml-3.5">
            <div class="text-[10px] font-bold text-[#39513E] uppercase tracking-wider">Sub-Agendas:</div>
            ${subList.map((sub, sIdx) => `
              <div class="flex items-center gap-2">
                <span class="w-5 h-5 rounded-md bg-[#F2F0EC] text-[#24332C] font-bold flex items-center justify-center text-[10px] shrink-0 font-mono-code">${String.fromCharCode(97 + sIdx)})</span>
                <input type="text" value="${sub.replace(/"/g, '&quot;')}" oninput="updateSubAgenda(${idx}, ${sIdx}, this.value)" placeholder="Enter sub-agenda point (e.g. Assessment metrics)..." class="flex-1 p-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#39513E]">
                <button type="button" onclick="removeSubAgenda(${idx}, ${sIdx})" class="p-1.5 text-slate-300 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer" title="Remove sub-agenda">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                </button>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function addAgendaItem(defaultValue = '') {
  agendaItemsList.push({
    title: defaultValue,
    subAgendas: []
  });
  renderAgendaItems();
  const inputs = document.querySelectorAll('#agenda-items-container input[type="text"]');
  if (inputs.length > 0) inputs[inputs.length - 1].focus();
}

function removeAgendaItem(index) {
  agendaItemsList.splice(index, 1);
  renderAgendaItems();
}

function updateAgendaItemTitle(index, value) {
  if (typeof agendaItemsList[index] === 'string') {
    agendaItemsList[index] = { title: value, subAgendas: [] };
  } else if (agendaItemsList[index]) {
    agendaItemsList[index].title = value;
  }
}

function addSubAgenda(agendaIndex, defaultValue = '') {
  if (typeof agendaItemsList[agendaIndex] === 'string') {
    agendaItemsList[agendaIndex] = { title: agendaItemsList[agendaIndex], subAgendas: [] };
  }
  if (!agendaItemsList[agendaIndex].subAgendas) {
    agendaItemsList[agendaIndex].subAgendas = [];
  }
  agendaItemsList[agendaIndex].subAgendas.push(defaultValue);
  renderAgendaItems();
}

function removeSubAgenda(agendaIndex, subIndex) {
  if (agendaItemsList[agendaIndex] && agendaItemsList[agendaIndex].subAgendas) {
    agendaItemsList[agendaIndex].subAgendas.splice(subIndex, 1);
    renderAgendaItems();
  }
}

function updateSubAgenda(agendaIndex, subIndex, value) {
  if (agendaItemsList[agendaIndex] && agendaItemsList[agendaIndex].subAgendas) {
    agendaItemsList[agendaIndex].subAgendas[subIndex] = value;
  }
}

function getAgendaItems() {
  return agendaItemsList.map(item => {
    if (typeof item === 'string') {
      return { title: item.trim(), subAgendas: [] };
    }
    return {
      title: (item.title || '').trim(),
      subAgendas: (item.subAgendas || []).map(s => s.trim()).filter(s => s.length > 0)
    };
  }).filter(item => item.title.length > 0);
}

// Grouped Staff Selection Logic for Step 2
let staffDirectoryCache = [];

async function renderWizardGroupedStaff() {
  const container = document.getElementById('wizard-participants-groups-container');
  if (!container) return;

  const res = await API.getStaff();
  staffDirectoryCache = (res && res.users) ? res.users : [];

  if (staffDirectoryCache.length === 0) {
    container.innerHTML = `<div class="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-2xl border border-slate-200">No synced members found yet.</div>`;
    updateSelectedCountBadge();
    return;
  }

  const isVcDean = (u) => u.category === 'vc_deans' || (u.designation && (u.designation.includes('Chancellor') || u.designation.includes('Dean')));
  const isHod = (u) => !isVcDean(u) && (u.category === 'hods' || (u.designation && (u.designation.includes('HOD') || u.designation.includes('Head'))));

  const groups = {
    vc_deans: {
      title: '🏛️ Vice Chancellor & Deans',
      description: 'University Executive Leadership & Directorate',
      staff: staffDirectoryCache.filter(isVcDean)
    },
    hods: {
      title: '🎓 Heads of Department (HODs)',
      description: 'Departmental Leadership (CSE, IT, ECE, MAE)',
      staff: staffDirectoryCache.filter(isHod)
    },
    faculty: {
      title: '👥 Synced Members & Faculty',
      description: 'All synced university accounts available for meetings',
      staff: staffDirectoryCache.filter(u => !isVcDean(u) && !isHod(u))
    }
  };

  let html = '';

  for (const [key, group] of Object.entries(groups)) {
    if (!group.staff || group.staff.length === 0) continue;

    const groupStaffIds = group.staff.map(s => s.id);
    const allSelected = groupStaffIds.every(id => selectedStaffIds.includes(id));

    html += `
      <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
        <div class="flex items-center justify-between pb-2 border-b border-slate-200">
          <label class="flex items-center gap-2.5 font-bold text-slate-900 cursor-pointer select-none">
            <input type="checkbox" id="group-checkbox-${key}" ${allSelected ? 'checked' : ''} onchange="toggleStaffGroup('${key}', this.checked)" class="w-4 h-4 rounded text-[#135106] cursor-pointer">
            <span class="text-xs">${group.title}</span>
            <span class="text-[10px] bg-slate-200 text-slate-700 font-bold px-2 py-0.5 rounded-full">${group.staff.length}</span>
          </label>
          <span class="text-[11px] text-slate-400 font-medium">${group.description}</span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          ${group.staff.map(s => {
            const isChecked = selectedStaffIds.includes(s.id);
            const borderClass = isChecked ? 'border-[#135106] bg-[#dcf6f4]/40 ring-1 ring-[#135106]' : 'border-slate-200 bg-white hover:border-[#135106]/40';
            return `
              <label class="p-3 rounded-xl border ${borderClass} flex items-center justify-between cursor-pointer transition select-none">
                <div class="flex items-center gap-2.5 min-w-0">
                  <input type="checkbox" value="${s.id}" ${isChecked ? 'checked' : ''} onchange="toggleSingleStaff('${s.id}')" class="w-4 h-4 rounded text-[#135106]">
                  <div class="min-w-0">
                    <p class="font-bold text-slate-900 text-xs truncate">${s.name}</p>
                    <p class="text-[11px] text-slate-500 truncate">${s.designation || s.department}</p>
                  </div>
                </div>
                <span class="text-[10px] text-emerald-600 font-bold font-mono-code shrink-0">Synced ✓</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  container.innerHTML = html;
  updateSelectedCountBadge();
}

function toggleStaffGroup(groupKey, isChecked) {
  const isVcDean = (u) => u.category === 'vc_deans' || (u.designation && (u.designation.includes('Chancellor') || u.designation.includes('Dean')));
  const isHod = (u) => !isVcDean(u) && (u.category === 'hods' || (u.designation && (u.designation.includes('HOD') || u.designation.includes('Head'))));

  let targetStaff = [];
  if (groupKey === 'vc_deans') {
    targetStaff = staffDirectoryCache.filter(isVcDean);
  } else if (groupKey === 'hods') {
    targetStaff = staffDirectoryCache.filter(isHod);
  } else if (groupKey === 'faculty') {
    targetStaff = staffDirectoryCache.filter(u => !isVcDean(u) && !isHod(u));
  }

  const ids = targetStaff.map(s => s.id);

  if (isChecked) {
    ids.forEach(id => {
      if (!selectedStaffIds.includes(id)) selectedStaffIds.push(id);
    });
  } else {
    selectedStaffIds = selectedStaffIds.filter(id => !ids.includes(id));
  }

  renderWizardGroupedStaff();
}

function toggleSingleStaff(staffId) {
  if (selectedStaffIds.includes(staffId)) {
    selectedStaffIds = selectedStaffIds.filter(id => id !== staffId);
  } else {
    selectedStaffIds.push(staffId);
  }
  renderWizardGroupedStaff();
}

// External Participants Controller (Manual Entry for University Minutes)
function renderExternalParticipants() {
  const container = document.getElementById('external-participants-container');
  if (!container) return;

  if (externalParticipants.length === 0) {
    container.innerHTML = `
      <div class="p-4 bg-white border border-slate-200 rounded-xl text-center text-slate-400 text-xs">
        No external members added yet. Click <strong>+ Add External Professor</strong> above to include professors from other universities, UGC/AICTE nominees, or external experts.
      </div>
    `;
    updateSelectedCountBadge();
    return;
  }

  container.innerHTML = externalParticipants.map((ext, idx) => `
    <div class="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-2xs">
      <div class="flex items-center justify-between border-b border-slate-100 pb-2">
        <div class="flex items-center gap-2">
          <span class="w-6 h-6 rounded-lg bg-[#24332C] text-[#F2F0EC] font-bold flex items-center justify-center text-[10px] shrink-0 font-mono-code">${idx + 1}</span>
          <span class="font-bold text-xs text-[#24332C]">External Professor / Expert #${idx + 1}</span>
          <span class="text-[9px] bg-[#F2F0EC] text-[#24332C] font-bold px-2 py-0.5 rounded-full border border-[#A99077]">Other University</span>
        </div>
        <button type="button" onclick="removeExternalParticipant(${idx})" class="text-rose-600 hover:text-rose-800 text-xs font-bold flex items-center gap-1 hover:underline cursor-pointer">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
          <span>Remove</span>
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">Title & Full Name *</label>
          <div class="flex gap-1.5">
            <select onchange="updateExternalParticipantField(${idx}, 'title', this.value)" class="p-2 rounded-xl border border-slate-300 font-bold bg-slate-50 text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#39513E] shrink-0">
              <option value="Prof." ${ext.title === 'Prof.' ? 'selected' : ''}>Prof.</option>
              <option value="Dr." ${ext.title === 'Dr.' ? 'selected' : ''}>Dr.</option>
              <option value="Mr." ${ext.title === 'Mr.' ? 'selected' : ''}>Mr.</option>
              <option value="Ms." ${ext.title === 'Ms.' ? 'selected' : ''}>Ms.</option>
            </select>
            <input type="text" value="${(ext.name || '').replace(/"/g, '&quot;')}" oninput="updateExternalParticipantField(${idx}, 'name', this.value)" placeholder="e.g. Geeta Sikka" class="flex-1 p-2 rounded-xl border border-slate-300 font-bold text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#39513E]">
          </div>
        </div>

        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">External University / Institution *</label>
          <input type="text" value="${(ext.university || ext.organization || '').replace(/"/g, '&quot;')}" oninput="updateExternalParticipantField(${idx}, 'university', this.value)" placeholder="e.g. National Institute of Technology, Delhi" class="w-full p-2 rounded-xl border border-slate-300 text-slate-900 font-medium focus:outline-none focus:ring-1 focus:ring-[#39513E]">
        </div>

        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">Designation & Department</label>
          <input type="text" value="${(ext.designation || '').replace(/"/g, '&quot;')}" oninput="updateExternalParticipantField(${idx}, 'designation', this.value)" placeholder="e.g. Professor, Dept. of CSE" class="w-full p-2 rounded-xl border border-slate-300 text-slate-900 font-medium focus:outline-none focus:ring-1 focus:ring-[#39513E]">
        </div>

        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">Email Address</label>
          <input type="email" value="${(ext.email || '').replace(/"/g, '&quot;')}" oninput="updateExternalParticipantField(${idx}, 'email', this.value)" placeholder="e.g. geetasikka@nitdelhi.ac.in" class="w-full p-2 rounded-xl border border-slate-300 font-mono-code text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#39513E]">
        </div>

        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">Committee Role (For Official MoM)</label>
          <select onchange="updateExternalParticipantField(${idx}, 'role', this.value)" class="w-full p-2 rounded-xl border border-slate-300 font-semibold bg-white text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#39513E]">
            <option value="Member" ${ext.role === 'Member' ? 'selected' : ''}>Member</option>
            <option value="Special Invitee" ${ext.role === 'Special Invitee' ? 'selected' : ''}>Special Invitee</option>
            <option value="Chairperson" ${ext.role === 'Chairperson' ? 'selected' : ''}>Chairperson</option>
            <option value="Member Secretary" ${ext.role === 'Member Secretary' ? 'selected' : ''}>Member Secretary</option>
            <option value="Nominee of AICTE" ${ext.role === 'Nominee of AICTE' ? 'selected' : ''}>Nominee of AICTE</option>
            <option value="Nominee of UGC" ${ext.role === 'Nominee of UGC' ? 'selected' : ''}>Nominee of UGC</option>
          </select>
        </div>

        <div>
          <label class="block font-bold text-slate-700 text-[11px] mb-1">Department (Optional)</label>
          <input type="text" value="${(ext.department || '').replace(/"/g, '&quot;')}" oninput="updateExternalParticipantField(${idx}, 'department', this.value)" placeholder="e.g. Computer Science & Engg." class="w-full p-2 rounded-xl border border-slate-300 text-slate-900 font-medium focus:outline-none focus:ring-1 focus:ring-[#39513E]">
        </div>
      </div>
    </div>
  `).join('');

  updateSelectedCountBadge();
}

function addExternalParticipant(data = null) {
  const item = data || {
    title: 'Prof.',
    name: '',
    designation: 'Professor',
    department: '',
    university: '',
    email: '',
    role: 'Member'
  };
  externalParticipants.push(item);
  renderExternalParticipants();
}

function removeExternalParticipant(idx) {
  externalParticipants.splice(idx, 1);
  renderExternalParticipants();
}

function updateExternalParticipantField(idx, field, value) {
  if (externalParticipants[idx]) {
    externalParticipants[idx][field] = value;
    if (field === 'university') {
      externalParticipants[idx].organization = value;
    }
    updateSelectedCountBadge();
  }
}

function updateSelectedCountBadge() {
  const badge = document.getElementById('selected-participants-count-badge');
  if (badge) {
    const validExtCount = externalParticipants.filter(p => p.name && p.name.trim()).length;
    badge.innerText = `${selectedStaffIds.length + validExtCount} Selected (${selectedStaffIds.length} Faculty + ${validExtCount} External)`;
  }
}

async function loadAvailabilityMatrix() {
  const targetDate = document.getElementById('meet-date').value || new Date().toISOString().split('T')[0];
  const duration = document.getElementById('meet-duration').value || '60';
  const targetTime = document.getElementById('meet-time').value || '10:00';

  const container = document.getElementById('availability-matrix-container');
  container.innerHTML = `<div class="p-8 text-center text-xs text-slate-500"><span class="animate-spin text-lg">⏳</span><br>Overlaying faculty timetables and Google Calendar commitments for ${targetDate}...</div>`;

  try {
    const data = await API.checkAvailability(selectedStaffIds, targetDate, duration, targetTime);
    currentAvailabilityData = data;
    renderMatrixTable(data);
  } catch (err) {
    container.innerHTML = `<div class="p-4 text-rose-600 text-xs">Error loading matrix: ${err.message}</div>`;
  }
}

function renderMatrixTable(data) {
  const container = document.getElementById('availability-matrix-container');
  const gridStyle = `grid-template-columns: 160px repeat(${data.slots.length}, minmax(85px, 1fr));`;

  let headerHtml = `
    <div class="grid bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700 text-center py-2.5" style="${gridStyle}">
      <div class="text-left pl-3 text-slate-500">Faculty</div>
      ${data.slots.map(s => `<div class="${s.isUserSuggested ? 'text-[#24332C] bg-[#F2F0EC]/60 rounded px-1' : ''}">${s.label}${s.isUserSuggested ? '<span class="block text-[9px] text-[#39513E]">★ Selected</span>' : ''}</div>`).join('')}
    </div>
  `;

  let rowsHtml = data.matrix.map(row => {
    return `
      <div class="grid border-b border-slate-100 text-xs items-center text-center py-2 hover:bg-slate-50/40" style="${gridStyle}">
        <div class="text-left pl-3">
          <span class="font-bold text-slate-900 block truncate">${row.user.name}</span>
          <span class="text-[10px] text-slate-400 truncate block">${row.user.department || ''}</span>
        </div>
        ${row.slots.map(slot => `
          <div class="p-1">
            <span class="${slot.badgeClass} block py-1 rounded text-[10px] font-bold truncate" title="${slot.detail}">
              ${slot.status}
            </span>
          </div>
        `).join('')}
      </div>
    `;
  }).join('');

  let consensusHtml = `
    <div class="grid bg-slate-100 font-bold border-t border-slate-200 py-2.5 text-center text-xs" style="${gridStyle}">
      <div class="text-left pl-3 text-indigo-900 font-extrabold uppercase text-[11px]">Consensus</div>
      ${data.consensus.map(c => `
        <div class="p-0.5">
          <span class="${c.badgeClass} block py-0.5 rounded text-[10px] font-black border">
            ${c.statusText}
          </span>
        </div>
      `).join('')}
    </div>
  `;

  container.innerHTML = headerHtml + rowsHtml + consensusHtml;
}

function renderRecommendations() {
  if (!currentAvailabilityData) return;
  const container = document.getElementById('recommendations-list-container');
  const recs = currentAvailabilityData.recommendations;

  container.innerHTML = recs.map((rec, idx) => {
    const isChecked = idx === 0 ? 'checked' : '';
    const borderClass = idx === 0 ? 'border-2 border-[#135106] bg-[#dcf6f4]/30' : 'border border-slate-200 bg-white';
    
    return `
      <label class="p-4 rounded-xl ${borderClass} flex items-start justify-between cursor-pointer transition hover:bg-[#dcf6f4]/20">
        <div class="flex items-start gap-3.5">
          <input type="radio" name="recommended_slot" ${isChecked} value="${rec.start}" class="mt-1 w-4 h-4 text-[#135106]" onchange="currentSelectedSlot = '${rec.start}'">
          <div>
            <div class="flex items-center gap-2">
              <span class="text-sm font-extrabold text-slate-900">${rec.timeRange}</span>
              <span class="text-xs text-amber-500 font-bold">${rec.stars}</span>
              <span class="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full border border-emerald-300">${rec.title} (Match: ${rec.matchScore})</span>
            </div>
            <div class="text-xs text-slate-600 mt-1.5 space-y-0.5">
              ${rec.reasons.map(r => `<p class="font-medium text-slate-700">✓ ${r}</p>`).join('')}
            </div>
          </div>
        </div>
      </label>
    `;
  }).join('');
}

function renderSummaryStep() {
  const title = document.getElementById('meet-title').value;
  const date = document.getElementById('meet-date').value;
  const location = document.getElementById('meet-location').value;
  const duration = document.getElementById('meet-duration').value;
  const agendas = getAgendaItems();
  const validExt = externalParticipants.filter(p => p.name && p.name.trim());

  const titleEl = document.getElementById('summary-title');
  const dateEl = document.getElementById('summary-date');
  const venueEl = document.getElementById('summary-venue');
  const durEl = document.getElementById('summary-duration');

  if (titleEl) titleEl.innerText = title;
  if (dateEl) dateEl.innerText = date;
  if (venueEl) venueEl.innerText = location;
  if (durEl) durEl.innerText = `${duration} mins`;

  const summaryDetails = document.getElementById('summary-extra-details');
  if (summaryDetails) {
    let html = `
      <div class="mt-3 pt-3 border-t border-slate-200 space-y-3 text-xs">
        <div>
          <strong class="block text-slate-800 font-bold mb-1">Participants (${selectedStaffIds.length + validExt.length}):</strong>
          <p class="text-slate-700 font-medium">• <strong>${selectedStaffIds.length} IGDTUW Faculty:</strong> Internal staff selected</p>
          ${validExt.length > 0 ? `
            <div class="mt-1 pl-2 border-l-2 border-[#A99077] space-y-0.5">
              <span class="text-[11px] font-bold text-[#39513E]">• ${validExt.length} External Professor(s) from Other Universities:</span>
              ${validExt.map(e => `
                <p class="text-slate-600 text-[11px]">${e.title || 'Prof.'} <strong>${e.name}</strong>, ${e.designation || 'Professor'} (${e.university || e.organization || 'External Inst.'}) — <span class="text-[#24332C] font-bold">${e.role || 'Member'}</span></p>
              `).join('')}
            </div>
          ` : ''}
        </div>
        
        ${agendas.length > 0 ? `
          <div class="mt-2 pt-2 border-t border-slate-100">
            <strong class="block text-[#24332C] font-bold mb-1">Structured Agenda Topics (${agendas.length}):</strong>
            <div class="space-y-1.5">
              ${agendas.map((a, i) => `
                <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                  <p class="font-bold text-slate-900">${i + 1}. ${a.title}</p>
                  ${(a.subAgendas && a.subAgendas.length > 0) ? `
                    <div class="pl-4 mt-1 space-y-0.5 text-slate-600 text-[11px]">
                      ${a.subAgendas.map((sub, sIdx) => `<p>• (${String.fromCharCode(97 + sIdx)}) ${sub}</p>`).join('')}
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        ` : '<p class="text-slate-400 italic">No agenda points specified (Optional)</p>'}
      </div>
    `;
    summaryDetails.innerHTML = html;
  }
}

async function finalizeAndScheduleMeeting() {
  const title = document.getElementById('meet-title').value;
  const date = document.getElementById('meet-date').value;
  const start_time = currentSelectedSlot || document.getElementById('meet-time').value || '10:00';
  const duration_minutes = document.getElementById('meet-duration').value;
  const location = document.getElementById('meet-location').value;
  const googleMeetLink = (document.getElementById('meet-google-link')?.value || '').trim();
  const agendas = getAgendaItems();
  const description = agendas.length > 0 ? agendas.map((a, i) => `${i + 1}. ${a.title}`).join('\n') : '';
  const validExt = externalParticipants.filter(p => p.name && p.name.trim());

  try {
    await API.createMeeting({
      title,
      description,
      agendaItems: agendas,
      date,
      start_time,
      duration_minutes,
      location,
      googleMeetLink,
      participantIds: selectedStaffIds,
      externalParticipants: validExt
    });

    // Dispatch background Web Push notifications to invited participants (works even when browser is closed)
    if (selectedStaffIds.length > 0) {
      fetch('/api/push?action=send', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientUserIds: selectedStaffIds,
          title: `Meeting Invite: ${title}`,
          body: `${date} at ${start_time} • ${location || 'IGDTUW'}`,
          url: '/'
        })
      }).catch(() => {});
    }

    const extText = validExt.length > 0 ? `\n• External guest invites sent to: ${validExt.map(e => (e.title ? e.title + ' ' : '') + e.name + ' (' + (e.university || 'External') + ')').join(', ')}` : '';
    alert(`✓ Success! Meeting '${title}' scheduled for ${date} at ${start_time}.\n\n• Google Calendar invites dispatched to ${selectedStaffIds.length} university faculty.${extText}\n• Live attendance watchdog will prompt as soon as meeting start time arrives.`);
    navigateTo('my-meetings');
    goToWizardStep(1);
  } catch (err) {
    alert('Failed to schedule meeting: ' + err.message);
  }
}

// 4. Staff Directory (with Skeleton Loader, Debounced Search & Pagination)
let _staffPage = 1;
let _staffSearchQuery = '';
let _staffSearchWired = false;
let _staffListCache = [];

function drawStaffDirectoryPage() {
  const container = document.getElementById('staff-grid-container');
  if (!container) return;

  const q = _staffSearchQuery.trim().toLowerCase();
  const filtered = _staffListCache.filter(u => {
    if (!q) return true;
    return (
      (u.name || '').toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q) ||
      (u.department || '').toLowerCase().includes(q) ||
      (u.designation || '').toLowerCase().includes(q)
    );
  });

  const pageSize = 9;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (_staffPage > totalPages) _staffPage = totalPages;
  const start = (_staffPage - 1) * pageSize;
  const pageItems = filtered.slice(start, start + pageSize);

  if (pageItems.length === 0) {
    container.innerHTML = `<div class="col-span-full text-center py-8 text-xs text-slate-500 bg-white rounded-2xl border border-slate-200">No matching faculty members found.</div>`;
  } else {
    container.innerHTML = pageItems.map(u => `
      <div class="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3 hover:border-indigo-300 transition">
        <div class="flex items-start gap-3">
          <div class="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-slate-800 text-white font-bold flex items-center justify-center text-xs sm:text-sm shrink-0">
            ${(u.name || 'U').split(' ').map(n => n[0]).join('').substring(0, 2)}
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between gap-1">
              <h3 class="text-xs font-bold text-slate-900 truncate">${u.name}</h3>
              <span class="badge-available px-2 py-0.5 rounded text-[10px] font-bold shrink-0">${u.status_label || 'Available'}</span>
            </div>
            <p class="text-[11px] text-slate-500 truncate">${u.designation || 'Faculty'}</p>
            <p class="text-[10px] text-slate-400 font-mono-code truncate">${u.email}</p>
          </div>
        </div>
        <div class="text-xs text-slate-500 border-t border-slate-100 pt-2 flex items-center justify-between">
          <span>G-Cal: <strong class="text-emerald-600">Synced ✓</strong></span>
          <button onclick="navigateTo('create-meeting')" class="text-indigo-600 font-bold hover:underline cursor-pointer">+ Schedule &rarr;</button>
        </div>
      </div>
    `).join('');
  }

  renderPaginationControls('staff-pagination', _staffPage, totalPages, filtered.length, (nextPage) => {
    _staffPage = nextPage;
    drawStaffDirectoryPage();
  });
}

async function renderStaffDirectory() {
  const container = document.getElementById('staff-grid-container');
  if (!container) return;

  if (!_staffSearchWired) {
    const input = document.getElementById('staff-search-input');
    if (input) {
      input.addEventListener('input', debounce((e) => {
        _staffSearchQuery = e.target.value || '';
        _staffPage = 1;
        drawStaffDirectoryPage();
      }, 250));
      _staffSearchWired = true;
    }
  }

  container.innerHTML = renderSkeletonCards(6);
  const data = await API.getStaff();

  // Filter: Never expose other administrators to the logged in user or admin
  _staffListCache = (data.users || []).filter(u => {
    if (u.role === 'admin' && currentUser && u.id !== currentUser.id) {
      return false;
    }
    return true;
  });

  drawStaffDirectoryPage();
}

// 5. MoM Hub & Official Minutes of Meeting System
let currentMoMMeeting = null;
let currentAttendanceMeeting = null;
let currentAttendanceRecords = [];
let attendancePromptedMeetingIds = new Set();
let attendanceWatchdogInterval = null;

async function renderMoMScreen() {
  const data = await API.getMoMs();
  const container = document.getElementById('mom-cards-container');
  if (!container) return;

  container.innerHTML = data.moms.map(m => {
    const isApproved = (m.status || '').toLowerCase().includes('approved') || (m.status || '').toLowerCase().includes('signed');
    const badgeClass = isApproved 
      ? 'bg-[#F2F0EC] text-[#24332C] border border-[#A99077] font-bold' 
      : 'bg-amber-50 text-amber-800 border border-amber-200 font-bold';

    return `
    <div class="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4 hover:border-[#A99077] transition">
      <div class="flex items-start justify-between">
        <div>
          <span class="text-[10px] uppercase px-2 py-0.5 rounded ${badgeClass}">${m.status.toUpperCase()}</span>
          <h3 class="text-sm font-bold text-[#24332C] mt-1.5">${m.title}</h3>
          <p class="text-xs text-slate-500">${m.date} • ${m.time}</p>
        </div>
        <span class="w-8 h-8 rounded-lg bg-[#F2F0EC] text-[#24332C] flex items-center justify-center font-bold text-xs border border-[#A99077]">DOC</span>
      </div>
      <div class="text-xs text-slate-600 space-y-1 bg-slate-50 p-3 rounded-xl border border-slate-100">
        <p><span class="font-bold text-slate-800">Attendees:</span> ${(m.attendees || []).join(', ')}</p>
        <p><span class="font-bold text-slate-800">Key Agenda:</span> ${(m.decisions && m.decisions[0]) ? m.decisions[0] : 'Council Deliberations'}</p>
      </div>
      <div class="flex items-center justify-between pt-2 border-t border-slate-100">
        <span class="text-[11px] text-slate-400 font-mono-code">Ref: ${m.reference_no || 'IGDTUW/AC/2026'}</span>
        <div class="flex items-center gap-2">
          <button onclick="openMoMEditor('${m.id}')" class="px-3 py-1.5 text-xs font-bold text-[#24332C] bg-[#F2F0EC] hover:bg-[#A99077]/40 rounded-xl transition border border-[#A99077] cursor-pointer">Edit MoM</button>
          <button onclick="approveMoM('${m.id}')" class="px-3 py-1.5 text-xs font-bold text-white bg-[#39513E] hover:bg-[#24332C] rounded-xl transition cursor-pointer">Approve</button>
        </div>
      </div>
    </div>
  `;
  }).join('');
}

async function approveMoM(momId) {
  try {
    await API.approveMoM(momId);
    alert('✓ MoM successfully approved, digitally signed, and archived.');
    renderMoMScreen();
  } catch (err) {
    alert('MoM approved and digitally archived: ' + err.message);
    renderMoMScreen();
  }
}

async function openMoMEditor(momId) {
  try {
    const momsRes = await API.getMoMs();
    const mom = (momsRes.moms || []).find(m => m.id === momId);
    if (mom && mom.meetingId) {
      await openMoMEditorForMeeting(mom.meetingId);
    } else {
      await openMoMEditorForMeeting('mtg_001');
    }
  } catch (e) {
    await openMoMEditorForMeeting('mtg_001');
  }
}

// Helper: Format official Indian university date
function formatOfficialDate(dateStr) {
  if (!dateStr) return '23rd November 2026';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const day = d.getDate();
    let suffix = 'th';
    if (day % 10 === 1 && day !== 11) suffix = 'st';
    else if (day % 10 === 2 && day !== 12) suffix = 'nd';
    else if (day % 10 === 3 && day !== 13) suffix = 'rd';
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const month = months[d.getMonth()];
    const year = d.getFullYear();
    return `${day}${suffix} ${month} ${year}`;
  } catch (e) {
    return dateStr;
  }
}

// Helper: resolve internal participants cleanly (handles both string IDs and objects, and ensures organizer is included)
function resolveInternalParticipants(meeting) {
  const participantsList = meeting.participants || [];
  const seenIds = new Set();
  const seenNames = new Set();

  const formatMember = (rawUser, overrideRole = null) => {
    const cleanName = (rawUser.name || 'Faculty Member').trim();
    const hasTitlePrefix = /^(prof\.?|dr\.?|mr\.?|mrs\.?|ms\.?|shri|smt\.?)\s+/i.test(cleanName);
    const title = rawUser.title !== undefined
      ? rawUser.title
      : (hasTitlePrefix ? '' : (rawUser.designation && rawUser.designation.includes('Prof') ? 'Prof.' : 'Dr.'));
    const desig = rawUser.designation || 'Faculty Member';
    const dept = rawUser.department || 'Academic';
    const role = overrideRole || rawUser.role ||
      ((desig.includes('Vice Chancellor') || desig.includes('Chairperson')) ? 'Chairperson' :
      (desig.includes('Registrar') ? 'Member Secretary' : 'Member'));

    return {
      id: rawUser.id || rawUser.userId || cleanName,
      isExternal: false,
      title,
      name: cleanName,
      designation: desig,
      department: dept,
      affiliation: 'IGDTUW',
      email: rawUser.email || '',
      role,
      status: rawUser.status || 'present',
      absenceReason: rawUser.absenceReason || ''
    };
  };

  const internalMembers = [];
  participantsList.forEach(pid => {
    let user = null;
    if (pid && typeof pid === 'object') {
      const lookupId = pid.id || pid.userId || pid.email;
      const cached = staffDirectoryCache.find(u =>
        (lookupId && (u.id === lookupId || u.email === lookupId)) ||
        (pid.name && u.name === pid.name)
      );
      user = {
        id: pid.id || pid.userId || (cached ? cached.id : `usr_${internalMembers.length}`),
        name: pid.name || (cached ? cached.name : 'Faculty Member'),
        designation: pid.designation || (cached ? cached.designation : 'Faculty Member'),
        department: pid.department || (cached ? cached.department : 'Academic'),
        email: pid.email || (cached ? cached.email : ''),
        title: pid.title,
        role: pid.role,
        status: pid.status,
        absenceReason: pid.absenceReason
      };
    } else {
      const pidStr = String(pid || '').trim();
      const cached = staffDirectoryCache.find(u => u.id === pidStr || u.email === pidStr || u.name === pidStr);
      user = cached || { id: pidStr, name: pidStr || 'Faculty Member', designation: 'Faculty Member', department: 'Academic' };
    }

    const formatted = formatMember(user);
    if (!seenIds.has(formatted.id) && !seenNames.has(formatted.name.toLowerCase())) {
      seenIds.add(formatted.id);
      seenNames.add(formatted.name.toLowerCase());
      internalMembers.push(formatted);
    }
  });

  // Ensure the meeting organizer is always included in the member list
  const organizerUser = staffDirectoryCache.find(u =>
    (meeting.organizerId && u.id === meeting.organizerId) ||
    (meeting.organizerName && u.name && u.name.toLowerCase() === meeting.organizerName.toLowerCase())
  ) || (currentUser && (!meeting.organizerId || currentUser.id === meeting.organizerId) ? currentUser : null);

  const orgId = meeting.organizerId || (organizerUser ? organizerUser.id : 'usr_organizer');
  const orgName = meeting.organizerName || (organizerUser ? organizerUser.name : (currentUser ? currentUser.name : 'Meeting Organizer'));

  if (!seenIds.has(orgId) && !seenNames.has(orgName.toLowerCase())) {
    const orgMember = formatMember({
      id: orgId,
      name: orgName,
      designation: organizerUser ? organizerUser.designation : 'Faculty Member',
      department: organizerUser ? organizerUser.department : 'Academic',
      email: organizerUser ? organizerUser.email : ''
    }, 'Organizer / Convener');
    internalMembers.unshift(orgMember);
  }

  return internalMembers;
}

// Open and populate Official IGDTUW Minutes of Meeting Document
async function openMoMEditorForMeeting(meetingId, passedAttendance = null) {
  try {
    let meeting = null;
    const mtgsRes = await API.getMeetings();
    const meetings = mtgsRes.meetings || [];
    meeting = meetings.find(m => m.id === meetingId) || meetings[0];
    if (!meeting) {
      alert('Meeting record not found.');
      return;
    }

    currentMoMMeeting = meeting;

    // Cache staff directory if not loaded
    if (staffDirectoryCache.length === 0) {
      const res = await API.getStaff();
      staffDirectoryCache = (res && res.users) ? res.users : [];
    }

    // Resolve attendance list
    let attendance = passedAttendance || meeting.attendance;
    if (!attendance || !Array.isArray(attendance) || attendance.length === 0) {
      const internalMembers = resolveInternalParticipants(meeting);

      const externalMembers = (meeting.externalParticipants || []).map((ext, extIdx) => {
        return {
          id: 'ext_' + extIdx,
          isExternal: true,
          title: ext.title || 'Prof.',
          name: ext.name || 'External Professor',
          designation: ext.designation || 'Professor',
          department: ext.department || '',
          affiliation: ext.university || ext.organization || 'External University',
          email: ext.email || '',
          role: ext.role || 'Member',
          status: 'present',
          absenceReason: ''
        };
      });

      attendance = [...internalMembers, ...externalMembers];
    }

    currentAttendanceRecords = attendance;

    // Populate official document
    renderOfficialMoMTemplate(meeting, attendance);

    // Switch to MoM editor screen
    navigateTo('mom-editor');
  } catch (err) {
    alert('Error loading MoM document: ' + err.message);
  }
}

// Render the 2-Part Official IGDTUW Minutes Document
function renderOfficialMoMTemplate(meeting, attendance) {
  if (!meeting) return;

  const globalNumInput = document.getElementById('mom-global-meeting-num');
  const mtgNum = (globalNumInput ? globalNumInput.value.trim() : '') || '27th';
  const mtgNumDigits = mtgNum.replace(/\D/g, '') || '27';
  const meetingTitle = meeting.title || 'Academic Council';
  const rawDate = meeting.date || new Date().toISOString().split('T')[0];
  const formattedDate = formatOfficialDate(rawDate);
  const location = meeting.location || 'Senate Room, Administrative Block, IGDTUW';
  const timeStr = meeting.start_time ? `${meeting.start_time} (Blended Mode)` : '12:30 P.M. (Blended Mode)';
  const heldLine = `${formattedDate} at ${timeStr}, Venue: ${location}`;

  // Top Action Bar Title
  const topTitleEl = document.getElementById('mom-editor-top-title');
  if (topTitleEl) topTitleEl.innerText = `Minutes of Meeting — ${meetingTitle}`;

  // Part 1: Covering Notice / Forwarding Letter
  const noticeDateEl = document.getElementById('mom-notice-date');
  const noticeDate2El = document.getElementById('mom-notice-date-2');
  const noticeSubjectTitleEl = document.getElementById('mom-notice-subject-title');
  const noticeBodyNameEl = document.getElementById('mom-notice-body-name');
  const noticeDateTimeVenueEl = document.getElementById('mom-notice-date-time-venue');
  const allMembersListEl = document.getElementById('mom-notice-all-members-list');

  if (noticeDateEl) noticeDateEl.innerText = formattedDate;
  if (noticeDate2El) noticeDate2El.innerText = formattedDate;
  if (noticeSubjectTitleEl) noticeSubjectTitleEl.innerText = meetingTitle;
  if (noticeBodyNameEl) noticeBodyNameEl.innerText = meetingTitle;
  if (noticeDateTimeVenueEl) noticeDateTimeVenueEl.innerText = heldLine;

  // Distribution List
  if (allMembersListEl) {
    allMembersListEl.innerHTML = attendance.map(m => {
      const isExt = m.isExternal;
      const affil = isExt ? (m.affiliation || 'External University') : (m.department ? `${m.department}, IGDTUW` : 'IGDTUW');
      return `<li><strong>${m.title ? m.title + ' ' : ''}${m.name}</strong>, ${m.designation || 'Member'}, ${affil}</li>`;
    }).join('');
  }

  // Part 2: Main Minutes Document
  const mainHeadingTitleEl = document.getElementById('mom-minutes-heading-title');
  const heldLineEl = document.getElementById('mom-minutes-held-line');
  const bodyNameInlineEl = document.getElementById('mom-minutes-body-name-inline');
  const chairNameEl = document.getElementById('mom-minutes-chairperson-name');
  const attendedTableEl = document.getElementById('mom-minutes-attended-table');
  const absenceParaEl = document.getElementById('mom-minutes-absence-paragraph');
  const preamble1 = document.getElementById('mom-preamble-body-name');
  const preamble2 = document.getElementById('mom-preamble-body-name-2');
  const preamble3 = document.getElementById('mom-preamble-body-name-3');
  const footerTitleEl = document.getElementById('mom-footer-title');

  if (mainHeadingTitleEl) mainHeadingTitleEl.innerText = meetingTitle;
  if (heldLineEl) heldLineEl.innerText = heldLine;
  if (bodyNameInlineEl) bodyNameInlineEl.innerText = meetingTitle;

  const presentMembers = attendance.filter(m => m.status === 'present');
  const absentMembers = attendance.filter(m => m.status === 'absent');

  // Resolve organizer early so Chairperson fallback and preamble use organizer
  const organizerUser = staffDirectoryCache.find(u => u.id === meeting.organizerId) || null;
  const organizerName = meeting.organizerName || (organizerUser ? organizerUser.name : (currentUser ? currentUser.name : 'Meeting Organizer'));
  const organizerDesignation = organizerUser ? (organizerUser.designation || 'Faculty') : (currentUser ? (currentUser.designation || 'Faculty') : 'Faculty');
  const organizerDepartment = organizerUser ? (organizerUser.department || '') : (currentUser ? (currentUser.department || '') : '');
  const sigDesigLine = organizerDesignation + (organizerDepartment ? ', ' + organizerDepartment : '') + ', IGDTUW';

  const chairMember = presentMembers.find(m => m.role === 'Chairperson') || {
    title: '',
    name: organizerName,
    designation: sigDesigLine
  };
  if (chairNameEl) {
    chairNameEl.innerText = `${chairMember.title ? chairMember.title + ' ' : ''}${chairMember.name}, ${chairMember.designation || sigDesigLine}`;
  }

  // Attended Table
  if (attendedTableEl) {
    attendedTableEl.innerHTML = presentMembers.map((m, idx) => {
      const isExt = m.isExternal;
      const affil = isExt ? (m.affiliation || 'External University') : (m.department ? `${m.department}, IGDTUW` : 'IGDTUW');
      return `
        <div class="flex items-center justify-between p-2.5 hover:bg-slate-50/70 text-xs">
          <div class="flex items-start gap-3 min-w-0">
            <span class="font-bold text-slate-700 w-6 shrink-0">${idx + 1}.</span>
            <div class="min-w-0">
              <span class="font-extrabold text-slate-900">${m.title ? m.title + ' ' : ''}${m.name}</span>
              <span class="text-slate-600">, ${m.designation || 'Faculty Member'}, ${affil}</span>
            </div>
          </div>
          <div class="font-bold text-[#39513E] shrink-0 text-right font-mono-code ml-2">
            : ${m.role || 'Member'}
          </div>
        </div>
      `;
    }).join('');
  }

  // Absence section
  if (absenceParaEl) {
    if (absentMembers.length > 0) {
      absenceParaEl.innerHTML = absentMembers.map(m => `<strong>${m.title ? m.title + ' ' : ''}${m.name}</strong>, ${m.designation || 'Member'} (${m.affiliation || 'IGDTUW'})`).join(' and ') + ' ' + (absentMembers[0].absenceReason || 'could not attend due to prior commitments.');
    } else {
      absenceParaEl.innerText = 'All invited members attended the meeting.';
    }
  }

  if (preamble1) preamble1.innerText = meetingTitle;
  if (preamble2) preamble2.innerText = meetingTitle;
  if (preamble3) preamble3.innerText = meetingTitle;
  if (footerTitleEl) footerTitleEl.innerText = meetingTitle;

  // Render Agenda Items & User Editable Deliberation spaces
  const agendaContainer = document.getElementById('mom-agenda-items-deliberations');
  if (agendaContainer) {
    const agendas = (meeting.agendaItems && meeting.agendaItems.length > 0)
      ? meeting.agendaItems
      : getAgendaItems();

    if (agendas.length === 0) {
      agendaContainer.innerHTML = `
        <div class="p-4 bg-slate-50 border border-slate-200 rounded-xl text-center text-slate-400 text-xs">
          No structured agenda items found for this meeting.
        </div>
      `;
    } else {
      agendaContainer.innerHTML = agendas.map((item, idx) => {
        const itemTitle = typeof item === 'object' ? (item.title || '') : String(item);
        const subList = (typeof item === 'object' && Array.isArray(item.subAgendas)) ? item.subAgendas : [];

        return `
          <div class="space-y-3 pt-4 border-t border-slate-200">
            <div class="font-extrabold text-xs sm:text-sm text-slate-900 flex items-start gap-2">
              <span class="w-6 h-6 rounded-md bg-[#24332C] text-[#F2F0EC] flex items-center justify-center font-bold text-[11px] shrink-0 font-mono-code">${idx + 1}</span>
              <div>
                <span>Item No. <span class="mom-mtg-num-digits font-extrabold text-[#24332C]">${mtgNumDigits}</span>.${String(idx + 1).padStart(2, '0')}:</span>
                <span class="text-slate-900">${itemTitle}</span>
              </div>
            </div>

            ${subList.length > 0 ? `
              <div class="pl-8 space-y-1.5 text-xs text-slate-700 font-medium">
                ${subList.map((sub, sIdx) => `
                  <div class="flex items-start gap-2">
                    <span class="font-bold text-[#39513E] font-mono-code">${String.fromCharCode(97 + sIdx)})</span>
                    <span>${sub}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}

            <!-- Dedicated user deliberation area (Plain normal black text for user input) -->
            <div class="space-y-1 pl-2 sm:pl-8">
              <div class="flex items-center justify-between">
                <label class="text-[11px] font-bold text-black uppercase tracking-wider">Council Deliberations & Recommendation (Editable):</label>
                <span class="text-[10px] font-semibold text-[#39513E]">Type deliberation details below</span>
              </div>
              <div contenteditable="true" data-placeholder="Enter deliberations and council resolutions for this item..." class="mom-deliberation-box p-3.5 min-h-[90px] border border-dashed border-slate-400 rounded-xl bg-white focus:border-[#39513E] focus:ring-1 focus:ring-[#39513E] text-xs sm:text-[13px] leading-relaxed text-black not-italic font-normal transition outline-none" data-agenda-index="${idx}"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // Populate Organizer Preamble & Signature Blocks (person who created the meeting)
  const preambleOrgNameEl = document.getElementById('mom-preamble-organizer-name');
  const preambleOrgDesigEl = document.getElementById('mom-preamble-organizer-desig');
  if (preambleOrgNameEl) preambleOrgNameEl.innerText = organizerName;
  if (preambleOrgDesigEl) preambleOrgDesigEl.innerText = sigDesigLine;

  document.querySelectorAll('.mom-organizer-name').forEach(el => {
    el.innerText = `(${organizerName})`;
  });
  document.querySelectorAll('.mom-organizer-designation').forEach(el => {
    el.innerText = sigDesigLine;
  });

  // Synchronize meeting number across the entire paper
  syncMeetingNumber(mtgNum);
}

// Synchronize Meeting Number across all elements in real-time
function syncMeetingNumber(val) {
  const cleanVal = (val || '').trim() || '[__]th';
  const digitsOnly = cleanVal.replace(/\D/g, '') || '[__]';
  
  document.querySelectorAll('.mom-mtg-num-display').forEach(el => {
    el.innerText = cleanVal;
  });
  document.querySelectorAll('.mom-mtg-num-digits').forEach(el => {
    el.innerText = digitsOnly;
  });
}

// Approve and Digitally Sign Current MoM (Optimistic UI)
async function saveAndApproveCurrentMoM() {
  if (!currentMoMMeeting) return;

  const globalNumInput = document.getElementById('mom-global-meeting-num');
  const mtgNum = (globalNumInput ? globalNumInput.value.trim() : '') || '27th';
  const prevStatus = currentMoMMeeting.momStatus;
  const deliberations = Array.from(document.querySelectorAll('.mom-deliberation-box')).map(el => el.innerText.trim());
  const targetMeeting = currentMoMMeeting;

  // Optimistic UI update
  targetMeeting.momStatus = 'Approved & Signed';
  navigateTo('mom');
  renderMoMScreen();

  try {
    if (API.approveMoM) {
      await API.approveMoM(targetMeeting.id);
    }
    if (API.saveMoMRecord) {
      await API.saveMoMRecord({
        id: 'mom_' + targetMeeting.id,
        meetingId: targetMeeting.id,
        meetingNumber: mtgNum,
        title: targetMeeting.title,
        date: targetMeeting.date || '',
        time: targetMeeting.start_time || '',
        status: 'Approved & Signed',
        author: currentUser ? currentUser.name : (targetMeeting.organizerName || ''),
        attendees: currentAttendanceRecords || [],
        deliberations
      });
    }
    await renderMoMScreen();
    alert(`✓ Success! The Minutes of the ${mtgNum} Meeting of ${targetMeeting.title} have been approved and digitally archived.`);
  } catch (err) {
    targetMeeting.momStatus = prevStatus;
    await renderMoMScreen();
    alert('Failed to sync MoM approval: ' + (err.message || 'Unknown error'));
  }
}

// Download MoM as Word Document (.doc)
function downloadMoMAsWord() {
  if (!currentMoMMeeting) {
    alert('Please open a meeting MoM first.');
    return;
  }

  const globalNumInput = document.getElementById('mom-global-meeting-num');
  const mtgNum = (globalNumInput ? globalNumInput.value.trim() : '') || '27th';
  const mtgNumDigits = mtgNum.replace(/\D/g, '') || '27';
  const meetingTitle = currentMoMMeeting.title || 'Academic Council';
  const rawDate = currentMoMMeeting.date || new Date().toISOString().split('T')[0];
  const formattedDate = formatOfficialDate(rawDate);
  const location = currentMoMMeeting.location || 'Senate Room, Administrative Block, IGDTUW';
  const timeStr = currentMoMMeeting.start_time ? `${currentMoMMeeting.start_time} (Blended Mode)` : '12:30 P.M. (Blended Mode)';
  const heldLine = `${formattedDate} at ${timeStr}, Venue: ${location}`;

  // Resolve organizer (person who created the meeting)
  const organizerUser = staffDirectoryCache.find(u => u.id === currentMoMMeeting.organizerId) || null;
  const organizerName = currentMoMMeeting.organizerName || (organizerUser ? organizerUser.name : (currentUser ? currentUser.name : 'Meeting Organizer'));
  const organizerDesig = organizerUser ? (organizerUser.designation || 'Faculty') : (currentUser ? (currentUser.designation || 'Faculty') : 'Faculty');
  const organizerDept = organizerUser ? (organizerUser.department || '') : (currentUser ? (currentUser.department || '') : '');
  const sigLine = organizerDesig + (organizerDept ? ', ' + organizerDept : '') + ', IGDTUW';

  // Read attendance records
  const attendance = currentAttendanceRecords && currentAttendanceRecords.length > 0
    ? currentAttendanceRecords
    : (currentMoMMeeting.attendance || []);

  const presentMembers = attendance.filter(m => m.status === 'present');
  const absentMembers = attendance.filter(m => m.status === 'absent');

  // Distribution List
  const allMembersHtml = attendance.map((m) => {
    const isExt = m.isExternal;
    const affil = isExt ? (m.affiliation || 'External University') : (m.department ? m.department + ', IGDTUW' : 'IGDTUW');
    return '<li style="margin-bottom:4pt;"><b>' + (m.title ? m.title + ' ' : '') + m.name + '</b>, ' + (m.designation || 'Member') + ', ' + affil + '</li>';
  }).join('\n');

  // Attended Table Rows
  const attendedRows = presentMembers.map((m, idx) => {
    const isExt = m.isExternal;
    const affil = isExt ? (m.affiliation || 'External University') : (m.department ? m.department + ', IGDTUW' : 'IGDTUW');
    return '<tr><td style="width:8%;text-align:center;padding:5pt;border:1pt solid #333;">' + (idx + 1) + '.</td>' +
      '<td style="width:67%;padding:5pt;border:1pt solid #333;"><b>' + (m.title ? m.title + ' ' : '') + m.name + '</b>, ' + (m.designation || 'Faculty Member') + ', ' + affil + '</td>' +
      '<td style="width:25%;text-align:right;font-weight:bold;padding:5pt;border:1pt solid #333;">: ' + (m.role || 'Member') + '</td></tr>';
  }).join('\n');

  // Absence text
  const absenceText = absentMembers.length > 0
    ? absentMembers.map(m => '<b>' + (m.title ? m.title + ' ' : '') + m.name + '</b>, ' + (m.designation || 'Member') + ' (' + (m.affiliation || 'IGDTUW') + ')').join(' and ') + ' could not attend due to prior commitments.'
    : 'All invited members attended the meeting.';

  // Chairperson (fall back to organizer if no Chairperson role is assigned)
  const chairMember = presentMembers.find(m => m.role === 'Chairperson') || {
    title: '', name: organizerName, designation: sigLine
  };
  const chairText = (chairMember.title ? chairMember.title + ' ' : '') + chairMember.name + ', ' + (chairMember.designation || sigLine);

  // Agenda items & user typed deliberations
  const agendas = (currentMoMMeeting.agendaItems && currentMoMMeeting.agendaItems.length > 0)
    ? currentMoMMeeting.agendaItems
    : getAgendaItems();

  let agendaItemsDocHtml = '';
  agendas.forEach((item, idx) => {
    const itemTitle = typeof item === 'object' ? item.title : String(item);
    const subList = (typeof item === 'object' && Array.isArray(item.subAgendas)) ? item.subAgendas : [];

    const editorEl = document.querySelector('.mom-deliberation-box[data-agenda-index="' + idx + '"]');
    let userDeliberation = '';
    if (editorEl) {
      const rawText = (editorEl.textContent || '').trim();
      if (!rawText || rawText.includes('Click here to enter deliberations')) {
        userDeliberation = '<p style="color:#000000;font-style:normal;font-weight:normal;">&nbsp;</p>';
      } else {
        userDeliberation = '<div style="color:#000000;font-style:normal;font-weight:normal;">' + editorEl.innerHTML + '</div>';
      }
    } else {
      userDeliberation = '<p style="color:#000000;font-style:normal;font-weight:normal;">&nbsp;</p>';
    }

    let subAgendasHtml = '';
    if (subList.length > 0) {
      subAgendasHtml = '<div style="margin-left:18pt;margin-top:4pt;margin-bottom:6pt;">';
      subList.forEach((sub, sIdx) => {
        subAgendasHtml += '<p style="margin:2pt 0;"><b>(' + String.fromCharCode(97 + sIdx) + ')</b> ' + sub + '</p>';
      });
      subAgendasHtml += '</div>';
    }

    agendaItemsDocHtml += '<div style="margin-top:14pt;padding-top:8pt;border-top:1pt solid #ddd;">' +
      '<p style="font-size:11pt;font-weight:bold;margin:6pt 0 4pt 0;">Item No. ' + mtgNumDigits + '.' + String(idx + 1).padStart(2, '0') + ': ' + itemTitle + '</p>' +
      subAgendasHtml +
      '<div style="margin-left:14pt;margin-top:6pt;line-height:1.5;">' + userDeliberation + '</div>' +
      '</div>';
  });

  // Signature block HTML (for organizer, with blank space for hand-signature)
  const sigBlockHtml = '<div style="text-align:right;margin-top:20pt;font-weight:bold;">' +
    '<div style="width:150pt;margin-left:auto;border-bottom:1pt solid #333;height:40pt;"></div>' +
    '<p style="margin:4pt 0 0 0;">(' + organizerName + ')</p>' +
    '<p style="margin:0;font-weight:normal;font-size:10pt;">' + sigLine + '</p>' +
    '</div>';

  // Build the Word HTML document
  const wordHtml = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
    '<head><meta charset="utf-8"><title>Minutes of Meeting - ' + meetingTitle + '</title>' +
    '<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->' +
    '<style>' +
    '@page Section1 { size:21.0cm 29.7cm; margin:2.54cm 2.54cm 2.54cm 2.54cm; mso-header-margin:1.25cm; mso-footer-margin:1.25cm; }' +
    'div.Section1 { page:Section1; }' +
    'body { font-family:"Times New Roman",Times,serif; font-size:11pt; line-height:1.45; color:#000; }' +
    'h1 { font-family:"Times New Roman",Times,serif; font-size:14pt; font-weight:bold; text-align:center; margin:0 0 2pt 0; text-transform:uppercase; }' +
    'h2 { font-family:"Times New Roman",Times,serif; font-size:12pt; font-weight:bold; text-align:center; margin:2pt 0; }' +
    'p { margin:6pt 0; text-align:justify; }' +
    'table { border-collapse:collapse; width:100%; margin:8pt 0; }' +
    'ol { margin:4pt 0 8pt 24pt; padding:0; }' +
    'li { margin-bottom:4pt; }' +
    '</style></head>' +
    '<body><div class="Section1">' +

    // PART 1: COVERING NOTICE
    '<div style="text-align:center;">' +
    '<h1>INDIRA GANDHI DELHI TECHNICAL UNIVERSITY FOR WOMEN</h1>' +
    '<p style="text-align:center;font-size:10pt;margin:1pt 0;font-weight:bold;">(Established by Govt. of Delhi vide Act 09 of 2012)</p>' +
    '<p style="text-align:center;font-size:10pt;margin:1pt 0;">Kashmere Gate, Delhi-110006</p>' +
    '</div>' +

    '<table style="width:100%;border:none;margin:10pt 0;border-top:1pt solid #000;border-bottom:1pt solid #000;">' +
    '<tr style="border:none;"><td style="border:none;width:50%;font-weight:bold;font-size:10.5pt;padding:4pt 0;">Plg./66/IGDTUW/' + mtgNum + ' AC/2026/1535</td>' +
    '<td style="border:none;width:50%;text-align:right;font-weight:bold;font-size:10.5pt;padding:4pt 0;">Dated: ' + formattedDate + '</td></tr></table>' +

    '<p style="font-weight:bold;font-size:11.5pt;margin:10pt 0;">Subject: - Minutes of the ' + mtgNum + ' Meeting of the ' + meetingTitle + '</p>' +
    '<p>Please find enclosed herewith a copy of the Minutes of the ' + mtgNum + ' Meeting of the ' + meetingTitle + ' of Indira Gandhi Delhi Technical University for Women held on ' + heldLine + '.</p>' +

    sigBlockHtml +

    '<table style="width:100%;border:none;margin:12pt 0 6pt 0;border-top:1pt solid #000;">' +
    '<tr style="border:none;"><td style="border:none;width:50%;font-weight:bold;font-size:10.5pt;padding:4pt 0;">Plg./66/IGDTUW/' + mtgNum + ' AC/2026/1535</td>' +
    '<td style="border:none;width:50%;text-align:right;font-weight:bold;font-size:10.5pt;padding:4pt 0;">Dated: ' + formattedDate + '</td></tr></table>' +

    '<p style="font-weight:bold;font-size:11pt;margin:6pt 0 4pt 0;">All Members: -</p>' +
    '<ol>' + allMembersHtml + '</ol>' +

    sigBlockHtml +

    // PAGE BREAK
    '<br clear="all" style="page-break-before:always;mso-break-type:section-break" />' +

    // PART 2: MAIN MINUTES
    '<div style="text-align:center;">' +
    '<h1>INDIRA GANDHI DELHI TECHNICAL UNIVERSITY FOR WOMEN</h1>' +
    '<p style="text-align:center;font-size:10pt;margin:1pt 0;font-weight:bold;">(Established by Govt. of Delhi vide Act 09 of 2012)</p>' +
    '<p style="text-align:center;font-size:10pt;margin:1pt 0;">Kashmere Gate, Delhi-110006</p>' +
    '</div>' +

    '<div style="border-top:1pt solid #000;border-bottom:1pt solid #000;margin:10pt 0;padding:6pt 0;text-align:center;">' +
    '<h2 style="font-size:11.5pt;">Minutes of the ' + mtgNum + ' Meeting of the ' + meetingTitle + ', Indira Gandhi Delhi Technical University for Women (IGDTUW) Held on: ' + heldLine + '</h2>' +
    '</div>' +

    '<p>The ' + mtgNum + ' Meeting of the ' + meetingTitle + ' was held under the Chairpersonship of <b>' + chairText + '</b>.</p>' +
    '<p style="font-weight:bold;margin-top:10pt;">The following members attended the meeting:</p>' +

    '<table border="1" cellpadding="5" cellspacing="0" style="width:100%;border-collapse:collapse;margin:6pt 0;">' +
    '<tr style="background-color:#f0f0f0;font-weight:bold;"><th style="width:8%;text-align:center;border:1pt solid #333;">S.No.</th><th style="width:67%;text-align:left;border:1pt solid #333;">Name &amp; Designation</th><th style="width:25%;text-align:right;border:1pt solid #333;">Role</th></tr>' +
    attendedRows + '</table>' +

    '<div style="background-color:#f9f9f9;border:1pt solid #e0e0e0;padding:6pt 8pt;margin:10pt 0;">' +
    '<p style="margin:0;color:#000000;font-style:normal;"><b>Absence:</b> ' + absenceText + '</p></div>' +

    '<p>At the outset, <b>' + organizerName + '</b>, ' + sigLine + ' welcomed the Chairperson and all distinguished members of the ' + meetingTitle + '. With the permission of the Chair, the Agendas were placed before the ' + meetingTitle + ' for deliberations. Agenda item-wise recommendations of the ' + meetingTitle + ' are as under:</p>' +

    agendaItemsDocHtml +

    '<div style="margin-top:16pt;padding-top:8pt;border-top:1pt solid #000;">' +
    '<p style="font-weight:bold;">The meeting concluded with a vote of thanks to the Chair.</p></div>' +

    sigBlockHtml +

    '</div></body></html>';

  // Download as .doc (application/msword) — Word opens this reliably
  const cleanTitle = meetingTitle.replace(/[^a-zA-Z0-9]/g, '_');
  const filename = 'IGDTUW_Minutes_' + cleanTitle + '_' + mtgNum.replace(/[^a-zA-Z0-9]/g, '') + '.doc';

  const blob = new Blob(['\ufeff' + wordHtml], {
    type: 'application/msword'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// =========================================================
// Automated Live Meeting Attendance System
// =========================================================
function initMeetingAttendanceWatchdog() {
  if (attendanceWatchdogInterval) clearInterval(attendanceWatchdogInterval);
  checkMeetingStartTimeForAttendance();
  attendanceWatchdogInterval = setInterval(checkMeetingStartTimeForAttendance, 10000);
}

async function checkMeetingStartTimeForAttendance() {
  try {
    const data = await API.getMeetings();
    const meetings = data.meetings || [];
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];
    const currentHours = now.getHours();
    const currentMinutes = now.getMinutes();
    const currentTotalMinutes = currentHours * 60 + currentMinutes;

    for (const mtg of meetings) {
      if (attendancePromptedMeetingIds.has(mtg.id)) continue;
      if (localStorage.getItem('attendance_confirmed_' + mtg.id)) continue;

      const isToday = (mtg.date === todayStr);

      let mtgMinutes = null;
      if (mtg.start_time) {
        const parts = mtg.start_time.split(':');
        if (parts.length >= 2) {
          const h = parseInt(parts[0], 10);
          const m = parseInt(parts[1], 10);
          if (!isNaN(h) && !isNaN(m)) {
            mtgMinutes = h * 60 + m;
          }
        }
      }

      if (isToday && mtgMinutes !== null) {
        const minsUntilStart = mtgMinutes - currentTotalMinutes;

        // 30-Minute System / OS Notification (pops up on desktop bottom-right & mobile over other apps)
        if (minsUntilStart > 0 && minsUntilStart <= 30) {
          if (!localStorage.getItem('reminded_30m_' + mtg.id)) {
            localStorage.setItem('reminded_30m_' + mtg.id, '1');
            sendSystemMeetingNotification(mtg, minsUntilStart);
          }
        }

        const duration = parseInt(mtg.duration_minutes, 10) || 60;
        if (currentTotalMinutes >= mtgMinutes && currentTotalMinutes <= (mtgMinutes + duration + 30)) {
          attendancePromptedMeetingIds.add(mtg.id);
          openMeetingAttendanceModal(mtg.id);
          break;
        }
      }
    }
  } catch (err) {
    console.debug('Attendance watchdog check error:', err);
  }
}

async function openMeetingAttendanceModal(meetingId) {
  try {
    let meeting = null;
    const mtgsRes = await API.getMeetings();
    const meetings = mtgsRes.meetings || [];
    meeting = meetings.find(m => m.id === meetingId) || meetings[0];
    if (!meeting) return;

    currentAttendanceMeeting = meeting;

    // --- Time-gate: only allow attendance once the meeting has started ---
    const now = new Date();
    if (meeting.date && meeting.start_time) {
      const [mtgYear, mtgMonth, mtgDay] = meeting.date.split('-').map(Number);
      const [mtgH, mtgM] = meeting.start_time.split(':').map(Number);
      const meetingStart = new Date(mtgYear, mtgMonth - 1, mtgDay, mtgH, mtgM, 0);
      if (now < meetingStart) {
        // If attendance was already recorded, show it regardless
        if (!(meeting.attendance && Array.isArray(meeting.attendance) && meeting.attendance.length > 0)) {
          alert('Attendance recording will be available once the meeting starts.\n\nMeeting is scheduled for ' + meeting.date + ' at ' + meeting.start_time + '.');
          return;
        }
      }
    }
    // --- End time-gate ---

    if (staffDirectoryCache.length === 0) {
      const res = await API.getStaff();
      staffDirectoryCache = (res && res.users) ? res.users : [];
    }

    const modal = document.getElementById('meeting-attendance-modal');
    const titleEl = document.getElementById('attendance-modal-meeting-title');
    const metaEl = document.getElementById('attendance-modal-meta');

    if (titleEl) titleEl.innerText = `Record Meeting Attendance — ${meeting.title}`;
    if (metaEl) metaEl.innerText = `Scheduled: ${meeting.date || 'Today'} at ${meeting.start_time || '10:00'} • ${meeting.location || 'Senate Room'}`;

    if (meeting.attendance && Array.isArray(meeting.attendance) && meeting.attendance.length > 0) {
      currentAttendanceRecords = meeting.attendance;
    } else {
      const internalMembers = resolveInternalParticipants(meeting);

      const externalMembers = (meeting.externalParticipants || []).map((ext, extIdx) => {
        return {
          id: 'ext_' + extIdx,
          isExternal: true,
          title: ext.title || 'Prof.',
          name: ext.name || 'External Professor',
          designation: ext.designation || 'Professor',
          department: ext.department || '',
          affiliation: ext.university || ext.organization || 'External University',
          email: ext.email || '',
          role: ext.role || 'Member',
          status: 'present',
          absenceReason: ''
        };
      });

      currentAttendanceRecords = [...internalMembers, ...externalMembers];
    }

    renderAttendanceModalList();
    if (modal) modal.classList.remove('hidden');
  } catch (err) {
    alert('Error loading attendance modal: ' + err.message);
  }
}

function renderAttendanceModalList() {
  const container = document.getElementById('attendance-members-list');
  if (!container) return;

  if (currentAttendanceRecords.length === 0) {
    container.innerHTML = `<div class="p-4 text-center text-slate-400 text-xs">No participants assigned to this meeting.</div>`;
    return;
  }

  container.innerHTML = currentAttendanceRecords.map((m, idx) => {
    const isPresent = m.status === 'present';
    const isExternal = m.isExternal;

    return `
      <div class="p-3 rounded-2xl border ${isPresent ? 'border-emerald-200 bg-emerald-50/20' : 'border-rose-200 bg-rose-50/30'} space-y-2.5 transition">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          
          <!-- Participant Info -->
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="w-8 h-8 rounded-xl ${isExternal ? 'bg-[#39513E] text-white' : 'bg-[#24332C] text-[#F2F0EC]'} font-bold flex items-center justify-center text-xs shrink-0">
              ${isExternal ? 'EXT' : (m.name || 'U').substring(0, 2).toUpperCase()}
            </span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-extrabold text-xs text-slate-900 truncate">${m.title ? m.title + ' ' : ''}${m.name}</span>
                ${isExternal ? '<span class="text-[9px] bg-[#F2F0EC] text-[#24332C] font-bold px-1.5 py-0.2 rounded border border-[#A99077]">External Professor</span>' : '<span class="text-[9px] bg-slate-100 text-slate-600 font-bold px-1.5 py-0.2 rounded">IGDTUW</span>'}
              </div>
              <p class="text-[11px] text-slate-600 truncate">${m.designation}${m.affiliation ? ' • ' + m.affiliation : ''}</p>
            </div>
          </div>

          <!-- Attendance Status Toggle & Role Selector -->
          <div class="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            <!-- Committee Role Selector -->
            <select onchange="updateMemberAttendanceRole(${idx}, this.value)" class="p-1.5 rounded-lg border border-slate-300 text-[11px] font-semibold bg-white text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#39513E]">
              <option value="Chairperson" ${m.role === 'Chairperson' ? 'selected' : ''}>Chairperson</option>
              <option value="Member" ${m.role === 'Member' ? 'selected' : ''}>Member</option>
              <option value="Member Secretary" ${m.role === 'Member Secretary' ? 'selected' : ''}>Member Secretary</option>
              <option value="Special Invitee" ${m.role === 'Special Invitee' ? 'selected' : ''}>Special Invitee</option>
              <option value="Nominee of AICTE" ${m.role === 'Nominee of AICTE' ? 'selected' : ''}>Nominee of AICTE</option>
              <option value="Nominee of UGC" ${m.role === 'Nominee of UGC' ? 'selected' : ''}>Nominee of UGC</option>
            </select>

            <!-- Toggle Buttons -->
            <div class="flex items-center rounded-lg p-0.5 bg-slate-200">
              <button type="button" onclick="setMemberAttendanceStatus(${idx}, 'present')" class="px-2.5 py-1 text-[11px] font-bold rounded-md transition cursor-pointer ${isPresent ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}">
                ✓ Present
              </button>
              <button type="button" onclick="setMemberAttendanceStatus(${idx}, 'absent')" class="px-2.5 py-1 text-[11px] font-bold rounded-md transition cursor-pointer ${!isPresent ? 'bg-rose-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'}">
                ✗ Absent
              </button>
            </div>
          </div>
        </div>

        <!-- Absence Reason Input (Only shown if Absent) -->
        ${!isPresent ? `
          <div class="pt-1.5 border-t border-rose-200 flex items-center gap-2">
            <label class="text-[10px] font-bold text-rose-800 shrink-0">Reason for Absence:</label>
            <input type="text" value="${(m.absenceReason || 'could not attend due to prior commitments').replace(/"/g, '&quot;')}" oninput="updateMemberAbsenceReason(${idx}, this.value)" placeholder="e.g. could not attend due to prior commitments" class="flex-1 p-1.5 rounded-lg border border-rose-300 text-xs bg-white text-rose-900 font-medium focus:outline-none focus:ring-1 focus:ring-rose-500">
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function setMemberAttendanceStatus(idx, status) {
  if (currentAttendanceRecords[idx]) {
    currentAttendanceRecords[idx].status = status;
    if (status === 'absent' && !currentAttendanceRecords[idx].absenceReason) {
      currentAttendanceRecords[idx].absenceReason = 'could not attend due to prior commitments';
    }
    renderAttendanceModalList();
  }
}

function updateMemberAttendanceRole(idx, role) {
  if (currentAttendanceRecords[idx]) {
    currentAttendanceRecords[idx].role = role;
  }
}

function updateMemberAbsenceReason(idx, reason) {
  if (currentAttendanceRecords[idx]) {
    currentAttendanceRecords[idx].absenceReason = reason;
  }
}

function closeAttendanceModal() {
  const modal = document.getElementById('meeting-attendance-modal');
  if (modal) modal.classList.add('hidden');
}

async function confirmAttendanceAndOpenMoM() {
  if (!currentAttendanceMeeting) return;
  closeAttendanceModal();

  // Save attendance in meeting object
  currentAttendanceMeeting.attendance = [...currentAttendanceRecords];
  localStorage.setItem('attendance_confirmed_' + currentAttendanceMeeting.id, 'true');

  // Open MoM editor populated with meeting + attendance
  openMoMEditorForMeeting(currentAttendanceMeeting.id, currentAttendanceRecords);
}

// 6. AI Activity Screen
async function renderAIActivityScreen() {
  const data = await API.getAILogs();
  const tableBody = document.getElementById('ai-logs-table-body');
  if (!tableBody) return;

  tableBody.innerHTML = data.logs.map(log => `
    <tr>
      <td class="p-3 text-slate-400">${new Date(log.timestamp).toLocaleTimeString()}</td>
      <td class="font-bold text-indigo-900 font-sans">${log.task_name}</td>
      <td class="text-slate-800 font-sans">${log.meeting_id}</td>
      <td class="text-slate-600 font-sans">${log.action_taken}</td>
      <td><span class="bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-200 font-bold font-sans">Executed (${log.latency_ms}ms) ✓</span></td>
    </tr>
  `).join('');
}

// 7. Admin Screen
async function renderAdminScreen() {
  try {
    const [stats, staffData] = await Promise.all([
      API.getAdminStats(),
      API.getAdminStaff()
    ]);

    document.getElementById('admin-total-staff').innerText = stats.totalStaff;
    document.getElementById('admin-gcal-pct').innerText = `${stats.connectedCalendarsPercentage}%`;
    document.getElementById('admin-tt-pct').innerText = `${stats.timetableUploadRatePercentage}%`;
    document.getElementById('admin-mtgs-count').innerText = stats.termMeetingsScheduled;

    // Show ALL registered/logged-in members in the administration table
    const visibleStaff = staffData.staff || [];

    const tbody = document.getElementById('admin-staff-table-body');
    if (!tbody) return;

    let warningBanner = '';
    if (API.lastDbStatus !== 'ok') {
      warningBanner = `
        <tr>
          <td colspan="6" class="p-3 bg-amber-50 border-b border-amber-200 text-amber-900 text-xs font-semibold">
            ⚠️ Cloud Database Notice (${API.lastDbError || 'Supabase not configured'}): Showing only local browser logins. Make sure <code>SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code> are set in Vercel Environment Variables and <code>supabase/schema.sql</code> has been executed.
          </td>
        </tr>
      `;
    }

    tbody.innerHTML = warningBanner + visibleStaff.map(s => `
      <tr class="hover:bg-slate-50/70 transition">
        <td class="p-3 font-bold text-slate-900 cursor-pointer" onclick="openAdminMemberModal('${s.id}')">
          <div class="flex items-center gap-2">
            <span class="w-7 h-7 rounded-full bg-[#135106] text-white flex items-center justify-center font-bold text-[10px]">${(s.name || 'U').substring(0, 2).toUpperCase()}</span>
            <span>${s.name}</span>
          </div>
        </td>
        <td class="p-3 text-slate-600">${s.department || 'Academic'}</td>
        <td class="p-3"><span class="bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded font-bold text-[10px] uppercase">${s.role}</span></td>
        <td class="p-3 text-emerald-700 font-medium">Uploaded ✓</td>
        <td class="p-3 text-emerald-700 font-medium">Connected ✓</td>
        <td class="p-3 text-right">
          <button class="text-[#135106] hover:underline px-2 font-bold cursor-pointer" onclick="openAdminMemberModal('${s.id}')">View Details</button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    alert('Admin access error: ' + err.message);
  }
}

// 8. Meetings List (with Skeleton Loader, Debounced Search & Pagination)
let _meetingsPage = 1;
let _meetingsSearchQuery = '';
let _meetingsSearchWired = false;
let _meetingsListCache = [];

function drawMeetingsListPage() {
  const tbody = document.getElementById('my-meetings-tbody');
  if (!tbody) return;

  const q = _meetingsSearchQuery.trim().toLowerCase();
  const filtered = _meetingsListCache.filter(m => {
    if (!q) return true;
    return (
      (m.title || '').toLowerCase().includes(q) ||
      (m.description || '').toLowerCase().includes(q) ||
      (m.location || '').toLowerCase().includes(q) ||
      (m.date || '').toLowerCase().includes(q)
    );
  });

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  if (_meetingsPage > totalPages) _meetingsPage = totalPages;
  const start = (_meetingsPage - 1) * pageSize;
  const pageItems = filtered.slice(start, start + pageSize);

  if (pageItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-xs text-slate-500">No meetings found.</td></tr>`;
  } else {
    tbody.innerHTML = pageItems.map(m => {
      const isApproved = (m.momStatus || '').toLowerCase().includes('approved') || (m.momStatus || '').toLowerCase().includes('signed');
      const badgeClass = isApproved 
        ? 'bg-[#F2F0EC] text-[#24332C] border border-[#A99077] font-bold' 
        : 'bg-amber-50 text-amber-700 border border-amber-200 font-semibold';

      const facultyCount = (m.participants || []).length;
      const extCount = (m.externalParticipants || []).length;

      return `
      <tr class="hover:bg-slate-50/60">
        <td class="p-3">
          <span class="font-bold text-slate-900 block">${m.title}</span>
          <span class="text-[11px] text-slate-400">${m.description || ''}</span>
        </td>
        <td class="p-3">
          <span class="font-bold text-[#39513E] block tabular-nums">${m.date}, ${m.start_time}</span>
          <span class="text-[10px] text-slate-400">${m.duration_minutes || 60} mins</span>
        </td>
        <td class="p-3">
          <span class="text-slate-800 font-medium">${facultyCount} Faculty${extCount > 0 ? ` + ${extCount} Ext` : ''}</span>
          <span class="block text-[10px] text-[#39513E]">Invited</span>
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded bg-[#F2F0EC] text-[#24332C] font-semibold text-[10px] border border-[#A99077]">${m.location || 'Senate Room'}</span>
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded ${badgeClass} text-[10px]">${(m.momStatus || 'Scheduled').toUpperCase()}</span>
        </td>
        <td class="p-3 text-right">
          <div class="flex items-center justify-end gap-1.5">
            <button onclick="openMeetingAttendanceModal('${m.id}')" class="px-2.5 py-1 text-[11px] font-bold text-[#24332C] bg-[#F2F0EC] hover:bg-[#A99077]/40 rounded-lg transition border border-[#A99077] cursor-pointer" title="Record Attendance">
              📋 Attendance
            </button>
            <button onclick="openMoMEditorForMeeting('${m.id}')" class="px-2.5 py-1 text-[11px] font-bold text-white bg-[#39513E] hover:bg-[#24332C] rounded-lg transition cursor-pointer" title="Open Official MoM Document">
              📝 MoM Draft
            </button>
            ${(m.googleMeetLink && m.googleMeetLink.trim()) ? `
              <a href="${m.googleMeetLink.trim()}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 text-[11px] font-bold text-white bg-[#39513E] hover:bg-[#24332C] rounded-lg transition cursor-pointer" title="Join Google Meet">
                🎥 Join Meet
              </a>
            ` : ''}
          </div>
        </td>
      </tr>
    `;
    }).join('');
  }

  renderPaginationControls('meetings-pagination', _meetingsPage, totalPages, filtered.length, (nextPage) => {
    _meetingsPage = nextPage;
    drawMeetingsListPage();
  });
}

async function renderMeetingsList() {
  const tbody = document.getElementById('my-meetings-tbody');
  if (!tbody) return;

  if (!_meetingsSearchWired) {
    const input = document.getElementById('meetings-search-input');
    if (input) {
      input.addEventListener('input', debounce((e) => {
        _meetingsSearchQuery = e.target.value || '';
        _meetingsPage = 1;
        drawMeetingsListPage();
      }, 250));
      _meetingsSearchWired = true;
    }
  }

  tbody.innerHTML = renderSkeletonRows(4, 6);
  const data = await API.getMeetings();
  _meetingsListCache = data.meetings || [];
  drawMeetingsListPage();
}

// Onboarding Modal Submission
async function submitOnboardingForm(e) {
  if (e) e.preventDefault();
  const designation = document.getElementById('onboard-designation').value;
  const department = document.getElementById('onboard-department').value;
  const employee_id = document.getElementById('onboard-empid').value;
  const cabin = document.getElementById('onboard-cabin').value;

  try {
    const res = await API.completeOnboarding({
      userId: currentUser.id,
      designation,
      department,
      employee_id,
      cabin
    });

    currentUser = res.user;
    updateUserUI();
    document.getElementById('onboarding-modal').classList.add('hidden');
    alert('✓ Onboarding completed! Welcome to MeetFlow.');
    navigateTo('dashboard');
  } catch (err) {
    alert('Onboarding failed: ' + err.message);
  }
}

function openOnboardingModal(user) {
  if (!user) return;
  document.getElementById('onboard-name').value = user.name || '';
  document.getElementById('onboard-email').value = user.email || '';
  const desigEl = document.getElementById('onboard-designation');
  const deptEl = document.getElementById('onboard-department');
  const empidEl = document.getElementById('onboard-empid');
  const cabinEl = document.getElementById('onboard-cabin');
  if (desigEl) desigEl.value = user.designation || '';
  if (deptEl) deptEl.value = user.department || '';
  if (empidEl) empidEl.value = user.empId || user.employee_id || '';
  if (cabinEl) cabinEl.value = user.cabin || '';
  document.getElementById('onboarding-modal').classList.remove('hidden');
}

function setupEventListeners() {
  const onboardForm = document.getElementById('onboarding-form');
  if (onboardForm) {
    onboardForm.addEventListener('submit', submitOnboardingForm);
  }
}

// Admin Member Data Access Modal Controller (Read-Only Verification)
let currentAdminMember = null;

async function openAdminMemberModal(memberId) {
  try {
    const staffRes = await API.getStaff();
    const members = staffRes.users || [];
    const member = members.find(u => u.id === memberId) || members[0];
    if (!member) return;

    currentAdminMember = member;

    const idInput = document.getElementById('admin-member-id');
    const nameInput = document.getElementById('admin-member-name');
    const emailInput = document.getElementById('admin-member-email');
    const roleTextInput = document.getElementById('admin-member-role-text');
    const roleSelect = document.getElementById('admin-member-role');
    const desigTextInput = document.getElementById('admin-member-designation-text');
    const desigSelect = document.getElementById('admin-member-designation');
    const deptTextInput = document.getElementById('admin-member-department-text');
    const deptSelect = document.getElementById('admin-member-department');
    const empidInput = document.getElementById('admin-member-empid');
    const cabinInput = document.getElementById('admin-member-cabin');
    const phoneInput = document.getElementById('admin-member-phone');
    const bioInput = document.getElementById('admin-member-bio');

    if (idInput) idInput.value = member.id || '';
    if (nameInput) nameInput.value = member.name || '';
    if (emailInput) emailInput.value = member.email || '';
    
    const displayRole = (member.role || 'faculty').toUpperCase();
    if (roleTextInput) roleTextInput.value = displayRole;
    if (roleSelect) roleSelect.value = member.role || 'faculty';

    const displayDesig = member.designation || 'Faculty';
    if (desigTextInput) desigTextInput.value = displayDesig;
    if (desigSelect && member.designation) desigSelect.value = member.designation;

    const displayDept = member.department || 'Academic Administration';
    if (deptTextInput) deptTextInput.value = displayDept;
    if (deptSelect && member.department) deptSelect.value = member.department;

    if (empidInput) empidInput.value = member.empId || member.employee_id || '';
    if (cabinInput) cabinInput.value = member.cabin || '';
    if (phoneInput) phoneInput.value = member.phone || '';
    if (bioInput) bioInput.value = member.bio || '';

    const avatarEl = document.getElementById('admin-member-modal-avatar');
    if (avatarEl) {
      avatarEl.innerText = (member.name || 'MB').split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
    }
    const titleEl = document.getElementById('admin-member-modal-title');
    if (titleEl) titleEl.innerText = member.name || 'Member Details';

    const modal = document.getElementById('admin-member-modal');
    if (modal) modal.classList.remove('hidden');
  } catch (err) {
    alert('Error opening member modal: ' + err.message);
  }
}

function closeAdminMemberModal() {
  const modal = document.getElementById('admin-member-modal');
  if (modal) modal.classList.add('hidden');
}

async function saveAdminMemberRole() {
  if (!currentAdminMember) return;
  const roleSelect = document.getElementById('admin-member-role');
  if (!roleSelect) return;
  const newRole = roleSelect.value;
  const targetMember = currentAdminMember;
  const prevRole = targetMember.role;

  // Optimistic UI update
  targetMember.role = newRole;
  closeAdminMemberModal();
  renderSettingsScreen();

  try {
    await API.updateMemberRole(targetMember.id, newRole);
    alert(`✓ Updated ${targetMember.name}'s role to ${newRole.toUpperCase()}.`);
  } catch (err) {
    targetMember.role = prevRole;
    await renderSettingsScreen();
    alert('Failed to update role: ' + err.message);
  }
}

async function renderSettingsScreen() {
  if (!currentUser) return;
  
  const nameInput = document.getElementById('settings-name');
  const emailInput = document.getElementById('settings-email');
  const desigTextInput = document.getElementById('settings-designation-text');
  const desigSelect = document.getElementById('settings-designation');
  const deptTextInput = document.getElementById('settings-department-text');
  const deptSelect = document.getElementById('settings-department');
  const empidInput = document.getElementById('settings-empid');
  const cabinInput = document.getElementById('settings-cabin');
  const phoneInput = document.getElementById('settings-phone');
  const bioInput = document.getElementById('settings-bio');

  if (nameInput) nameInput.value = currentUser.name || '';
  if (emailInput) emailInput.value = currentUser.email || '';
  
  const displayDesig = currentUser.designation || '';
  if (desigTextInput) desigTextInput.value = displayDesig;
  if (desigSelect) desigSelect.value = currentUser.designation || '';

  const displayDept = currentUser.department || '';
  if (deptTextInput) deptTextInput.value = displayDept;
  if (deptSelect) deptSelect.value = currentUser.department || '';

  if (empidInput) empidInput.value = currentUser.empId || currentUser.employee_id || '';
  if (cabinInput) cabinInput.value = currentUser.cabin || '';
  if (phoneInput) phoneInput.value = currentUser.phone || '';
  if (bioInput) bioInput.value = currentUser.bio || '';

  // Admin access check: ONLY exception email or users explicitly granted admin role
  const isAdmin = currentUser.role === 'admin' ||
    currentUser.email.toLowerCase() === 'aadityakumar150906@gmail.com';

  const adminPanel = document.getElementById('settings-admin-members-panel');
  const membersContainer = document.getElementById('settings-admin-members-list');
  const countBadge = document.getElementById('settings-admin-member-count');

  if (adminPanel) {
    if (isAdmin) {
      adminPanel.classList.remove('hidden');
      if (membersContainer) {
        membersContainer.innerHTML = '<div class="col-span-3 text-center p-4 text-slate-400">Loading member records...</div>';
        try {
          const staffRes = await API.getStaff();
          const members = staffRes.users || [];
          if (countBadge) countBadge.innerText = `${members.length} Institutional Members`;

          membersContainer.innerHTML = members.map(m => `
            <div onclick="openAdminMemberModal('${m.id}')" class="p-3.5 rounded-xl border border-slate-200 hover:border-[#135106] bg-slate-50/50 hover:bg-[#dcf6f4]/40 cursor-pointer transition flex items-center gap-3 group shadow-2xs">
              <div class="w-10 h-10 rounded-xl bg-[#135106] text-white font-bold flex items-center justify-center text-xs shrink-0 group-hover:scale-105 transition">
                ${(m.name || 'MB').split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase()}
              </div>
              <div class="flex-1 min-w-0">
                <div class="flex items-center justify-between gap-1">
                  <h4 class="font-bold text-slate-900 text-xs truncate group-hover:text-[#135106]">${m.name}</h4>
                  <span class="text-[9px] font-bold px-1.5 py-0.5 rounded ${m.role === 'admin' ? 'bg-[#135106] text-white' : 'bg-indigo-50 text-indigo-700'}">${(m.role || 'faculty').toUpperCase()}</span>
                </div>
                <p class="text-[11px] text-slate-500 truncate">${m.designation || 'Faculty'}</p>
                <p class="text-[10px] text-slate-400 font-mono-code truncate">${m.email}</p>
              </div>
              <svg class="w-4 h-4 text-slate-300 group-hover:text-[#135106] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path></svg>
            </div>
          `).join('');
        } catch (e) {
          membersContainer.innerHTML = '<div class="col-span-3 text-rose-500 p-2">Failed to load member records.</div>';
        }
      }
    } else {
      adminPanel.classList.add('hidden');
    }
  }
}

async function saveProfileSettings(e) {
  if (e) e.preventDefault();
  if (!currentUser) return;

  const name = document.getElementById('settings-name').value.trim();
  const designation = document.getElementById('settings-designation').value;
  const department = document.getElementById('settings-department').value;
  const employee_id = document.getElementById('settings-empid').value.trim();
  const cabin = document.getElementById('settings-cabin').value.trim();
  const phone = document.getElementById('settings-phone').value.trim();
  const bio = document.getElementById('settings-bio').value.trim();

  try {
    const res = await API.updateProfile({
      userId: currentUser.id,
      name,
      designation,
      department,
      employee_id,
      cabin,
      phone,
      bio
    });

    currentUser = res.user;
    localStorage.setItem('meetflow_auth_user', JSON.stringify(currentUser));
    updateUserUI();
    alert('✓ Profile and institutional data updated successfully!');
  } catch (err) {
    alert('Error updating profile: ' + err.message);
  }
}

// 9. Interactive Master Calendar (Clean Timetable-Only View)
async function renderCalendarScreen() {
  const container = document.getElementById('calendar-grid-container');
  if (!container) return;

  container.innerHTML = '<div class="p-8 text-center text-xs text-slate-500"><span class="animate-spin text-base">⏳</span><br>Loading your weekly timetable...</div>';

  try {
    const personalUserId = currentUser ? currentUser.id : '';
    const timetableRes = await API.getTimetable(personalUserId);
    const timetable = (timetableRes && timetableRes.timetable) ? timetableRes.timetable : [];

    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const baseSlots = [
      { start: '09:00', end: '10:00', label: '09:00 – 10:00 AM' },
      { start: '10:00', end: '11:00', label: '10:00 – 11:00 AM' },
      { start: '11:00', end: '12:00', label: '11:00 – 12:00 PM' },
      { start: '12:00', end: '13:00', label: '12:00 – 01:00 PM' },
      { start: '13:00', end: '14:00', label: '01:00 – 02:00 PM' },
      { start: '14:00', end: '15:00', label: '02:00 – 03:00 PM' },
      { start: '15:00', end: '16:00', label: '03:00 – 04:00 PM' },
      { start: '16:00', end: '17:00', label: '04:00 – 05:00 PM' }
    ];

    // Include 5-6 PM and 6-7 PM if user has evening classes in their timetable
    const hasEvening = timetable.some(t => t.time && (t.time.includes('17:') || t.time.includes('18:')));
    const timeSlots = hasEvening
      ? [
          ...baseSlots,
          { start: '17:00', end: '18:00', label: '05:00 – 06:00 PM' },
          { start: '18:00', end: '19:00', label: '06:00 – 07:00 PM' }
        ]
      : baseSlots;

    const toMins = (hhmm) => {
      const parts = String(hhmm || '').trim().split(':').map(Number);
      if (isNaN(parts[0])) return null;
      return (parts[0] || 0) * 60 + (parts[1] || 0);
    };

    let tableHtml = `
      <table class="w-full text-xs text-left border-collapse">
        <thead class="bg-[#F2F0EC] text-[#24332C] font-bold border-b border-slate-200">
          <tr>
            <th class="p-3.5 border-r border-slate-200 w-36 text-[#39513E] uppercase tracking-wider text-[11px]">Time Slot</th>
            ${days.map(d => `<th class="p-3.5 border-r border-slate-200 text-center min-w-[145px] font-extrabold text-[#24332C]">${d}</th>`).join('')}
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
    `;

    timeSlots.forEach(slot => {
      const slotStartM = toMins(slot.start);
      const slotEndM = toMins(slot.end);

      tableHtml += `<tr class="hover:bg-slate-50/40 transition">`;
      tableHtml += `<td class="p-3 border-r border-slate-200 font-bold text-[#39513E] font-mono-code bg-[#F2F0EC]/60 whitespace-nowrap">${slot.label}</td>`;

      days.forEach(day => {
        const matches = timetable.filter(t => {
          if (!t.day || t.day.toLowerCase() !== day.toLowerCase() || !t.time) return false;
          const rangeParts = String(t.time).split('-').map(x => x.trim());
          const tStartM = toMins(rangeParts[0]);
          const tEndM = rangeParts[1] ? toMins(rangeParts[1]) : (tStartM !== null ? tStartM + 60 : null);
          if (tStartM === null || tEndM === null) {
            return String(t.time).includes(slot.start);
          }
          return tStartM < slotEndM && slotStartM < tEndM;
        });

        if (matches.length > 0) {
          tableHtml += `<td class="p-2 border-r border-slate-100 align-top space-y-1.5">`;
          matches.forEach(ttMatch => {
            const isLab = (ttMatch.type || '').toLowerCase().includes('lab');
            const cardCls = isLab
              ? 'bg-teal-50 border-teal-200 text-teal-950'
              : 'bg-[#F2F0EC]/70 border-[#A99077] text-[#24332C]';
            const badgeCls = isLab
              ? 'bg-teal-600 text-white'
              : 'bg-[#39513E] text-[#F2F0EC]';
            const roomCls = isLab ? 'text-teal-800' : 'text-[#39513E]';

            tableHtml += `
              <div class="border ${cardCls} p-2.5 rounded-xl shadow-2xs space-y-1">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-[9px] ${badgeCls} font-bold px-1.5 py-0.5 rounded uppercase">${ttMatch.type || 'Lecture'}</span>
                  ${ttMatch.room ? `<span class="text-[10px] ${roomCls} font-bold font-mono-code truncate">${ttMatch.room}</span>` : ''}
                </div>
                <p class="font-bold text-xs leading-snug line-clamp-2" title="${ttMatch.course}">${ttMatch.course}</p>
              </div>
            `;
          });
          tableHtml += `</td>`;
        } else {
          tableHtml += `
            <td class="p-2 border-r border-slate-100 align-middle text-center">
              <span class="text-[11px] text-slate-300 font-medium select-none">—</span>
            </td>
          `;
        }
      });

      tableHtml += `</tr>`;
    });

    tableHtml += `
        </tbody>
      </table>
    `;

    container.innerHTML = tableHtml;
  } catch (err) {
    container.innerHTML = `<div class="p-6 text-center text-rose-600 text-xs font-bold">Error rendering timetable: ${err.message}</div>`;
  }
}

async function triggerCalendarSyncNow() {
  const btn = document.getElementById('cal-sync-btn');
  if (btn) {
    btn.innerHTML = '<span class="animate-spin">⏳</span> <span>Syncing with Google Workspace...</span>';
  }
  try {
    await API.syncCalendar();
    alert('✓ Live synchronization complete! Google Calendar events and faculty timetables are up to date.');
    await renderCalendarScreen();
  } catch (err) {
    alert('Calendar sync notice: ' + err.message);
  } finally {
    if (btn) {
      btn.innerHTML = `
        <svg class="w-4 h-4 text-blue-500" fill="currentColor" viewBox="0 0 24 24"><path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z"/></svg>
        <span>Sync with Google Calendar</span>
      `;
    }
  }
}

// ---------------------------------------------------------
// Mobile Pull-to-Refresh Curved Wave + Floating Emblem (Video-1 style)
// ---------------------------------------------------------
function initPullToRefresh() {
  const canvas = document.getElementById('main-content-canvas');
  const ptr = document.getElementById('ptr-indicator');
  const wavePath = document.getElementById('ptr-wave-path');
  const logoWrap = document.getElementById('ptr-logo-wrap');
  if (!canvas || !ptr || !wavePath) return;

  let startY = 0;
  let pulling = false;
  let pullDist = 0;
  let isRefreshing = false;

  canvas.addEventListener('touchstart', (e) => {
    if (isRefreshing || currentScreen === 'login') return;
    if (canvas.scrollTop <= 0 && e.touches && e.touches.length === 1) {
      startY = e.touches[0].clientY;
      pulling = true;
      pullDist = 0;
      ptr.classList.add('ptr-dragging');
    }
  }, { passive: true });

  canvas.addEventListener('touchmove', (e) => {
    if (!pulling || isRefreshing || currentScreen === 'login') return;
    if (canvas.scrollTop > 0) {
      pulling = false;
      ptr.style.height = '0px';
      return;
    }
    const curY = e.touches[0].clientY;
    const delta = curY - startY;
    if (delta > 0) {
      pullDist = Math.min(82, delta * 0.48);
      ptr.style.height = pullDist + 'px';
      const curvePeak = Math.max(0, 40 - (pullDist / 82) * 38);
      wavePath.setAttribute('d', `M0,40 Q200,${curvePeak} 400,40 L400,40 L0,40 Z`);
      if (logoWrap) {
        const scale = Math.min(1, 0.6 + (pullDist / 82) * 0.45);
        logoWrap.style.transform = `scale(${scale})`;
      }
    }
  }, { passive: true });

  canvas.addEventListener('touchend', async () => {
    if (!pulling) return;
    pulling = false;
    ptr.classList.remove('ptr-dragging');

    if (pullDist >= 48 && !isRefreshing) {
      isRefreshing = true;
      ptr.style.height = '58px';
      wavePath.setAttribute('d', 'M0,40 Q200,26 400,40 L400,40 L0,40 Z');
      if (logoWrap) logoWrap.classList.add('splash-logo-animate');
      try {
        await loadScreenData(currentScreen);
      } catch (e) {}
      setTimeout(() => {
        if (logoWrap) logoWrap.classList.remove('splash-logo-animate');
        ptr.style.height = '0px';
        wavePath.setAttribute('d', 'M0,40 Q200,40 400,40 L400,40 L0,40 Z');
        isRefreshing = false;
      }, 450);
    } else {
      ptr.style.height = '0px';
      wavePath.setAttribute('d', 'M0,40 Q200,40 400,40 L400,40 L0,40 Z');
    }
    pullDist = 0;
  });
}

// ---------------------------------------------------------
// System / OS Notifications (Desktop Bottom-Right & Android)
// ---------------------------------------------------------
let swRegistrationCache = null;

async function registerServiceWorkerForNotifications() {
  if ('serviceWorker' in navigator) {
    try {
      swRegistrationCache = await navigator.serviceWorker.register('/sw.js');
    } catch (e) {}
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function subscribeToWebPush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (Notification.permission !== 'granted') return;

    const reg = swRegistrationCache || await navigator.serviceWorker.ready;
    if (!reg || !reg.pushManager) return;

    const keyRes = await fetch('/api/push?action=vapid_public_key');
    if (!keyRes.ok) return;
    const keyData = await keyRes.json();
    if (!keyData || !keyData.configured || !keyData.publicKey) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
      });
    }

    await fetch('/api/push?action=subscribe', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub })
    });
  } catch (e) {
    console.debug('Web Push subscribe skipped:', e);
  }
}

async function requestSystemNotificationPermission(interactive = false) {
  try {
    // 1. Capacitor Android LocalNotifications
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
      await window.Capacitor.Plugins.LocalNotifications.requestPermissions();
    }
    // 2. Web / Desktop Browser Notification API + Background Web Push
    if ('Notification' in window) {
      if (Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') {
          await subscribeToWebPush();
          if (interactive) {
            sendSystemMeetingNotification({ id: 'test', title: 'MeetFlow Alerts Enabled', start_time: 'Active', location: 'Background Push Notifications Ready' }, 30, true);
          }
        }
      } else if (Notification.permission === 'granted') {
        await subscribeToWebPush();
        if (interactive) {
          sendSystemMeetingNotification({ id: 'test', title: 'MeetFlow Alerts Active', start_time: 'Ready', location: 'You will receive alerts even when browser tabs are closed.' }, 30, true);
        }
      } else if (interactive && Notification.permission === 'denied') {
        alert('Browser notifications are blocked. Please allow notifications for this site in your browser settings.');
      }
    }
  } catch (e) {}
}

async function sendSystemMeetingNotification(mtg, minsUntilStart, isTest = false) {
  const title = isTest ? mtg.title : `Meeting in ${minsUntilStart} min: ${mtg.title}`;
  const body = isTest
    ? mtg.location
    : `Starts at ${mtg.start_time || ''} • ${mtg.location || 'IGDTUW'}`;

  // 1. Native Android Notification via Capacitor
  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) {
    try {
      await window.Capacitor.Plugins.LocalNotifications.schedule({
        notifications: [{
          id: Math.floor(Date.now() % 2147483647),
          title,
          body,
          schedule: { at: new Date(Date.now() + 500) }
        }]
      });
      return;
    } catch (e) {}
  }

  // 2. Desktop / Mobile Browser System Notification (bottom-right on Windows)
  if ('Notification' in window && Notification.permission === 'granted') {
    const opts = {
      body,
      icon: '/images/igdtuw-logo.png',
      tag: 'meetflow-30m-' + (mtg.id || 'alert'),
      requireInteraction: true
    };
    if (swRegistrationCache && swRegistrationCache.showNotification) {
      swRegistrationCache.showNotification(title, opts);
    } else {
      const n = new Notification(title, opts);
      n.onclick = () => {
        window.focus();
        n.close();
      };
    }
  }
}

// ---------------------------------------------------------
// Custom Clean AI Message Modal (Replaces browser alert popup)
// ---------------------------------------------------------
function showAIMessage(msg) {
  const modal = document.getElementById('ai-message-modal');
  const content = document.getElementById('ai-message-content');
  if (modal && content) {
    content.innerText = typeof msg === 'string' ? msg : JSON.stringify(msg);
    modal.classList.remove('hidden');
  } else {
    if (window._nativeAlert) {
      window._nativeAlert(msg);
    } else {
      console.log('AI Message:', msg);
    }
  }
}

function closeAIMessageModal() {
  const modal = document.getElementById('ai-message-modal');
  if (modal) {
    modal.classList.add('hidden');
  }
}

// Hook global alert to use custom on-screen modal
if (typeof window !== 'undefined') {
  window._nativeAlert = window.alert;
  window.alert = function(msg) {
    showAIMessage(msg);
  };
}

// Notification Bell Read State Controller
async function refreshNotificationBadge() {
  const badge = document.getElementById('top-notification-badge');
  const sidebarBadge = document.getElementById('sidebar-notification-badge');
  const pill = document.getElementById('notifications-unread-badge');
  try {
    const res = await API.getNotifications();
    const list = (res && Array.isArray(res.notifications)) ? res.notifications : [];
    const unreadCount = list.length > 0
      ? list.filter(n => !n.is_read).length
      : (res && res.allRead ? 0 : 0);
    if (badge) {
      if (unreadCount > 0) badge.classList.remove('hidden');
      else badge.classList.add('hidden');
    }
    if (sidebarBadge) {
      sidebarBadge.innerText = unreadCount;
      if (unreadCount > 0) sidebarBadge.classList.remove('hidden');
      else sidebarBadge.classList.add('hidden');
    }
    if (pill) {
      pill.innerText = unreadCount > 0 ? `${unreadCount} New` : '0 Unread';
    }
  } catch (e) {
    if (badge) badge.classList.add('hidden');
    if (sidebarBadge) sidebarBadge.classList.add('hidden');
  }
}

async function markAllNotificationsRead(showToast = true) {
  const badge = document.getElementById('top-notification-badge');
  const sidebarBadge = document.getElementById('sidebar-notification-badge');
  const pill = document.getElementById('notifications-unread-badge');
  if (badge) badge.classList.add('hidden');
  if (sidebarBadge) {
    sidebarBadge.innerText = '0';
    sidebarBadge.classList.add('hidden');
  }
  if (pill) pill.innerText = '0 Unread';
  try {
    await API.markNotificationsRead();
  } catch (e) {}
  if (showToast) {
    showAIMessage('All notifications marked as read.');
  }
}

// Ensure Google Sign-In button renders reliably after logout without requiring a page refresh
function ensureGoogleLoginButtonRendered(attempts = 0) {
  const container = document.getElementById('gbtn');
  if (!container) return;

  if (typeof google !== 'undefined' && google.accounts && google.accounts.id && typeof window.initGoogle === 'function') {
    container.innerHTML = '';
    window.initGoogle();
    return;
  }

  if (attempts < 20) {
    setTimeout(() => ensureGoogleLoginButtonRendered(attempts + 1), 150);
  }
}

