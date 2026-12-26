/**
 * IGDTUW Department Timetable PDF Parser (Coordinate-Based via PDF.js, Zero API Key)
 * Trained on IGDTUW IT, CSE, AI-ML, MCA, M.Tech, and First-Year B.Tech PDF layouts.
 */

(function (global) {
  const DAY_MAP = {
    mon: 'Monday', monday: 'Monday',
    tue: 'Tuesday', tues: 'Tuesday', tuesday: 'Tuesday',
    wed: 'Wednesday', wednesday: 'Wednesday',
    thu: 'Thursday', thur: 'Thursday', thurs: 'Thursday', thursday: 'Thursday',
    fri: 'Friday', friday: 'Friday',
    sat: 'Saturday', saturday: 'Saturday'
  };

  const TIME_SLOT_TO_24H = {
    '9-10': { start: '09:00', end: '10:00' },
    '10-11': { start: '10:00', end: '11:00' },
    '11-12': { start: '11:00', end: '12:00' },
    '12-1': { start: '12:00', end: '13:00' },
    '12-01': { start: '12:00', end: '13:00' },
    '1-2': { start: '13:00', end: '14:00' },
    '01-02': { start: '13:00', end: '14:00' },
    '2-3': { start: '14:00', end: '15:00' },
    '3-4': { start: '15:00', end: '16:00' },
    '4-5': { start: '16:00', end: '17:00' },
    '5-6': { start: '17:00', end: '18:00' },
    '6-7': { start: '18:00', end: '19:00' }
  };

  function normalizeFacultyKey(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/\((vf|jrf|srf|coordinator|theory|lab|gp\d*|gr\.?\s*[a-z0-9]+)\)/gi, ' ')
      .replace(/\b(prof|dr|mr|mrs|ms|km|gs|shri|smt)\.?\b/gi, ' ')
      .replace(/[^a-z\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanFacultyDisplayName(raw) {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,:-]+|[\s,:-]+$/g, '')
      .trim();
  }

  function parseTimeToken(str) {
    const s = String(str || '').toLowerCase().replace(/[:.]00/g, '').replace(/\s*(am|pm)/g, '').trim();
    if (TIME_SLOT_TO_24H[s]) return TIME_SLOT_TO_24H[s];
    const m = s.match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (!m) return null;
    const h1 = parseInt(m[1], 10);
    const h2 = parseInt(m[2], 10);
    const key = `${h1}-${h2}`;
    if (TIME_SLOT_TO_24H[key]) return TIME_SLOT_TO_24H[key];
    return null;
  }

  function isIgnoredWatermarkOrNoise(item) {
    const txt = (item.str || '').trim();
    if (!txt) return true;
    // Skip rotated watermark text like "FIRST VERSION"
    if (item.transform && (Math.abs(item.transform[1]) > 0.8 || Math.abs(item.transform[2]) > 0.8)) {
      return true;
    }
    if (/^first\s*version$/i.test(txt)) return true;
    return false;
  }

  function groupItemsIntoLines(items, yTol = 4.5) {
    const sorted = [...items].sort((a, b) => a.yTop - b.yTop || a.x - b.x);
    const lines = [];
    for (const it of sorted) {
      let line = lines.find(l => Math.abs(l.yTop - it.yTop) <= yTol);
      if (!line) {
        line = { yTop: it.yTop, items: [] };
        lines.push(line);
      }
      line.items.push(it);
    }
    lines.forEach(l => l.items.sort((a, b) => a.x - b.x));
    return lines;
  }

  function detectTimeColumns(items) {
    // Look for time header items like 9-10, 10-11, 11-12, 12-1, 1-2, 2-3, 3-4, 4-5
    const candidates = [];
    for (const it of items) {
      const parsed = parseTimeToken(it.str);
      if (parsed) {
        candidates.push({ ...it, parsed });
      }
    }
    if (candidates.length < 3) return null;

    // Cluster by yTop to find the main time header row
    const clusters = [];
    for (const c of candidates) {
      let cl = clusters.find(k => Math.abs(k.yTop - c.yTop) <= 18);
      if (!cl) {
        cl = { yTop: c.yTop, cols: [] };
        clusters.push(cl);
      }
      cl.cols.push(c);
    }
    clusters.sort((a, b) => b.cols.length - a.cols.length);
    const best = clusters[0];
    if (!best || best.cols.length < 3) return null;

    const sortedCols = best.cols.sort((a, b) => a.x - b.x);
    // Deduplicate same time slot
    const uniqueCols = [];
    for (const c of sortedCols) {
      if (!uniqueCols.some(u => u.parsed.start === c.parsed.start)) {
        uniqueCols.push(c);
      }
    }

    // Build column x-boundaries using midpoints
    const columns = uniqueCols.map((c, idx) => {
      const prev = uniqueCols[idx - 1];
      const next = uniqueCols[idx + 1];
      const xCenter = c.x + (c.width || 30) / 2;
      const prevCenter = prev ? prev.x + (prev.width || 30) / 2 : xCenter - 70;
      const nextCenter = next ? next.x + (next.width || 30) / 2 : xCenter + 70;
      return {
        start: c.parsed.start,
        end: c.parsed.end,
        xCenter,
        xMin: (prevCenter + xCenter) / 2,
        xMax: (xCenter + nextCenter) / 2
      };
    });

    return { headerY: best.yTop, columns };
  }

  function detectDayRows(items, headerY) {
    const leftXLimit = 140;
    const dayHits = [];
    for (const it of items) {
      if (it.yTop <= headerY + 5 || it.x > leftXLimit) continue;
      const clean = it.str.toLowerCase().replace(/[^a-z]/g, '');
      if (DAY_MAP[clean]) {
        dayHits.push({ day: DAY_MAP[clean], yTop: it.yTop, x: it.x });
      }
    }
    dayHits.sort((a, b) => a.yTop - b.yTop);
    const uniqueDays = [];
    for (const d of dayHits) {
      if (!uniqueDays.some(u => u.day === d.day)) uniqueDays.push(d);
    }
    if (uniqueDays.length === 0) return [];

    return uniqueDays.map((d, idx) => {
      const prevY = idx === 0 ? headerY + 10 : (uniqueDays[idx - 1].yTop + d.yTop) / 2;
      const nextY = idx < uniqueDays.length - 1
        ? (d.yTop + uniqueDays[idx + 1].yTop) / 2
        : d.yTop + 48;
      return { day: d.day, yCenter: d.yTop, yMin: prevY, yMax: nextY };
    });
  }

  function extractSubjectCodeAndLegend(items, minY) {
    // Legend rows sit below the weekly grid (yTop >= minY) and start with a subject code or subject name
    const legendItems = items.filter(it => it.yTop >= minY);
    const lines = groupItemsIntoLines(legendItems, 6);

    // Filter out footer HOD / Coordinator lines
    const filteredLines = lines.filter(l => {
      const full = l.items.map(i => i.str).join(' ');
      if (/hod|time\s*table\s*(coordinator|in-?charge)|prof\.\s*a\.?\s*k\.?\s*mohapatra|prof\.\s*dinesh\s*ganotra|prof\.\s*srn\s*reddy|prof\.\s*poonam\s*bansal|dr\.\s*ankita|dr\.\s*alongbar|dr\.\s*shweta\s*jindal|dr\.\s*shivani|dr\.\s*dipty|bhawna\s*jain/i.test(full) && !/^(bas|bcs|bit|bai|bam|bma|bec|hmc|gec|mca|mis|mcs|mas|roc|aec)/i.test(full.trim())) {
        return false;
      }
      if (/^(subject\s*code|sub\.?\s*code|course|subject\s*name|faculty|venue)/i.test(full.trim())) {
        return false;
      }
      return true;
    });

    // Group wrapped lines into legend entries based on x-position (left column items start a new row)
    const entries = [];
    const codeRegex = /^(\*?[A-Z]{2,4}[\s-]?\d{3}|[A-Z]{2,4}-?)$/i;
    for (const line of filteredLines) {
      const first = line.items[0];
      if (!first) continue;
      const firstText = first.str.trim();
      const startsNewRow = first.x < 185 && (codeRegex.test(firstText) || line.items.length >= 3);

      if (startsNewRow) {
        entries.push({ lines: [line] });
      } else if (entries.length > 0) {
        entries[entries.length - 1].lines.push(line);
      }
    }

    return entries.map(ent => {
      const allItems = ent.lines.flatMap(l => l.items);
      // Column buckets: code (x < 145), subject (145 <= x < 325), faculty (325 <= x < 565), venue (x >= 565)
      // Note: some 4-col tables have wider/narrower columns; adapt dynamically if items cluster around 380-550
      const code = allItems.filter(i => i.x < 140).map(i => i.str).join(' ').trim();
      const subject = allItems.filter(i => i.x >= 140 && i.x < 320).map(i => i.str).join(' ').trim();
      const facultyRaw = allItems.filter(i => i.x >= 320 && i.x < 575).map(i => i.str).join(' ').trim();
      const venue = allItems.filter(i => i.x >= 575).map(i => i.str).join(' ').trim();

      const abbrevs = [];
      const parenMatches = subject.match(/\(([^)]+)\)/g) || [];
      parenMatches.forEach(p => {
        const inner = p.replace(/[()]/g, '').trim();
        if (inner && !/^\d-\d-\d$/.test(inner) && !/^dept\s*elec/i.test(inner)) {
          abbrevs.push(inner.toLowerCase());
        }
      });
      // Also support "SW: Software Engineering" or "DAA: Design & Analysis"
      const colonMatch = subject.match(/^([A-Za-z0-9&-]{2,12})\s*:/);
      if (colonMatch) abbrevs.push(colonMatch[1].toLowerCase());

      // Generate initials from subject name (e.g. Operating Systems -> os, Machine Learning -> ml)
      const cleanSubj = subject.replace(/\([^)]*\)/g, '').replace(/^[A-Za-z0-9&-]+:/, '').trim();
      const words = cleanSubj.split(/\s+/).filter(w => w.length > 1 && !/^(and|of|in|for|the|with|to|using|lab|theory)$/i.test(w));
      if (words.length >= 2) {
        abbrevs.push(words.map(w => w[0]).join('').toLowerCase());
      }

      return {
        code,
        subject,
        cleanSubject: cleanSubj || subject,
        abbrevs: [...new Set(abbrevs)].filter(Boolean),
        facultyRaw,
        venue,
        isLabRow: /\blab\b/i.test(subject)
      };
    }).filter(e => e.subject && e.facultyRaw && !/^[-–]+$/.test(e.facultyRaw));
  }

  function splitFacultyNames(raw) {
    if (!raw) return [];
    // Ignore generic placeholders
    if (/^(vf|guest\s*faculty|it\s*dept|it\s*department|it)$/i.test(raw.trim())) return [];

    // Split by slash, comma, &, and, or group markers
    const cleaned = raw
      .replace(/\b(theory\s*(and|&)?\s*lab|theory|lab)\s*[-:]?/gi, ',')
      .replace(/\b(gr\.?|gp\.?|group)\s*[a-z0-9]+\s*[-:]/gi, ',')
      .replace(/\b(a1|b1|a2|b2|a3|b3|c1|c2|c3|c4|c5|c6|m1|m2|g1|g2)\s*[-:]/gi, ',')
      .replace(/\((vf|jrf|srf|coordinator|g1|g2|gp1|gp2|c1|c2|c3|c4|c5|c6|mldl|dbms|dic|networking\s*lab)[^)]*\)/gi, '')
      .replace(/\b(ml\s*dl\s*lab|mldl\s*lab|dbms\s*lab|dic\s*lab|networking\s*lab|e-?310|it-?\d+)\b/gi, ',');

    return cleaned
      .split(/[,/&]|\band\b/i)
      .map(cleanFacultyDisplayName)
      .filter(n => {
        if (!n || n.length < 3) return false;
        if (/^(vf|jrf|srf|guest\s*faculty|it\s*dept|lab|theory|faculty|coordinator)$/i.test(n)) return false;
        if (/^[a-z]\d$/i.test(n)) return false;
        return /[a-z]{3,}/i.test(n);
      });
  }

  function resolveFacultyForCell(cellText, legendEntries, isLabCell) {
    // 1. Check for inline faculty name in cell text, e.g. "(Dr. Shweta)" or "(Ms. Parul)"
    const inlineMatches = [];
    const inlineRegex = /\(((?:dr|prof|mr|mrs|ms|gs|km)\.?\s+[a-z][a-z.\s]{1,28})\)/gi;
    let m;
    while ((m = inlineRegex.exec(cellText)) !== null) {
      inlineMatches.push(cleanFacultyDisplayName(m[1]));
    }
    if (inlineMatches.length > 0) {
      return { facultyNames: inlineMatches, matchedSubject: cellText.replace(/\(.*?\)/g, '').trim() };
    }

    // 2. Match cell text against legend entries
    const lowerCell = cellText.toLowerCase();
    const candidates = legendEntries.filter(le => {
      if (le.abbrevs.some(ab => new RegExp(`\\b${ab.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lowerCell))) {
        return true;
      }
      const cleanL = le.cleanSubject.toLowerCase();
      if (cleanL.length >= 4 && lowerCell.includes(cleanL)) return true;
      // Word overlap check
      const cWords = cleanL.split(/\s+/).filter(w => w.length >= 4);
      if (cWords.length >= 2 && cWords.every(w => lowerCell.includes(w))) return true;
      return false;
    });

    if (candidates.length === 0) return { facultyNames: [], matchedSubject: cellText };

    // Prefer Lab row if isLabCell, else Theory row
    let best = candidates.find(c => isLabCell ? c.isLabRow : !c.isLabRow) || candidates[0];
    const fRaw = best.facultyRaw;

    // If single legend row has "Theory - X, Lab - Y", pick the right part
    if (/theory/i.test(fRaw) && /lab/i.test(fRaw)) {
      const parts = fRaw.split(/\blab\b\s*[-:]?/i);
      const chosenPart = isLabCell ? (parts[1] || fRaw) : (parts[0] || fRaw);
      const names = splitFacultyNames(chosenPart);
      if (names.length > 0) return { facultyNames: names, matchedSubject: best.cleanSubject };
    }

    return { facultyNames: splitFacultyNames(fRaw), matchedSubject: best.cleanSubject };
  }

  function extractRoomFromCell(cellText) {
    const m = cellText.match(/\b((?:IT|E|M|C)[-\s]?\d{3}[A-Z]?|room\s*no\.?\s*\d{3}|LH[-\s]?\d+|MLDL\s*Lab|DIC\s*Lab|DBMS\s*Lab|Networking\s*Lab)\b/i);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  }

  async function parsePdf(file) {
    if (!global.pdfjsLib) {
      throw new Error('PDF.js library failed to load. Please check your internet connection and reload.');
    }

    const arrayBuffer = await file.arrayBuffer();
    const pdf = await global.pdfjsLib.getDocument({ data: arrayBuffer }).promise;

    const pagesData = [];
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent();

      const items = textContent.items
        .filter(it => !isIgnoredWatermarkOrNoise(it))
        .map(it => ({
          str: it.str.trim(),
          x: it.transform[4],
          yTop: viewport.height - it.transform[5],
          width: it.width || 20,
          height: it.height || 10
        }));

      const timeGrid = detectTimeColumns(items);
      const dayRows = timeGrid ? detectDayRows(items, timeGrid.headerY) : [];
      const legendMinY = dayRows.length > 0 ? dayRows[dayRows.length - 1].yMax : 0;
      const legend = extractSubjectCodeAndLegend(items, legendMinY);

      pagesData.push({ pageNum, items, timeGrid, dayRows, legend });
    }

    // Merge cross-page legends (when page N+1 has legend rows but no weekly grid)
    for (let i = 0; i < pagesData.length - 1; i++) {
      if (pagesData[i].timeGrid && !pagesData[i + 1].timeGrid && pagesData[i + 1].legend.length > 0) {
        pagesData[i].legend = [...pagesData[i].legend, ...pagesData[i + 1].legend];
      }
    }

    // Extract per-professor timetable slots across all pages
    const facultyMap = new Map();

    for (const p of pagesData) {
      if (!p.timeGrid || p.dayRows.length === 0) continue;
      const { columns } = p.timeGrid;

      // Detect section title above headerY
      const titleLines = groupItemsIntoLines(
        p.items.filter(it => it.yTop < p.timeGrid.headerY - 12 && !/indira\s*gandhi|time\s*table|kashmere\s*gate|w\.e\.f|odd\s*sem|department/i.test(it.str)),
        6
      );
      const sectionName = titleLines.length > 0
        ? titleLines[titleLines.length - 1].items.map(i => i.str).join(' ').trim()
        : `Page ${p.pageNum}`;

      for (const row of p.dayRows) {
        const rowItems = p.items.filter(it =>
          it.yTop >= row.yMin && it.yTop <= row.yMax && it.x >= columns[0].xMin - 10
        );
        if (rowItems.length === 0) continue;

        // Bucket items by column index
        const colBuckets = columns.map(() => []);
        for (const it of rowItems) {
          const cx = it.x + (it.width || 10) / 2;
          let colIdx = columns.findIndex(c => cx >= c.xMin && cx < c.xMax);
          if (colIdx === -1) colIdx = cx < columns[0].xMin ? 0 : columns.length - 1;
          colBuckets[colIdx].push(it);
        }

        for (let cIdx = 0; cIdx < columns.length; cIdx++) {
          const bucket = colBuckets[cIdx];
          if (bucket.length === 0) continue;

          const rawCellText = groupItemsIntoLines(bucket, 5)
            .map(l => l.items.map(i => i.str).join(' '))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();

          if (!rawCellText || /^(lunch|break|l\s*m\s*u\s*n\s*c\s*h)$/i.test(rawCellText)) continue;

          // Detect merged 2-hour lab/project cells if next column is empty and text indicates a lab/project
          let endColIdx = cIdx;
          const isLabOrProject = /\b(lab|project|dissertation|bridge\s*course)\b/i.test(rawCellText);
          if (isLabOrProject && cIdx + 1 < columns.length && colBuckets[cIdx + 1].length === 0) {
            endColIdx = cIdx + 1;
          }

          const slotTime = `${columns[cIdx].start} - ${columns[endColIdx].end}`;
          const subSegments = rawCellText.split('/').map(s => s.trim()).filter(Boolean);

          for (const seg of subSegments) {
            const isLab = isLabOrProject || /\b(lab|gr\.?|gp\.?|group)\b/i.test(seg);
            const { facultyNames, matchedSubject } = resolveFacultyForCell(seg, p.legend, isLab);
            const room = extractRoomFromCell(seg) || extractRoomFromCell(rawCellText);

            for (const fName of facultyNames) {
              const key = normalizeFacultyKey(fName);
              if (!key) continue;
              if (!facultyMap.has(key)) {
                facultyMap.set(key, { facultyKey: key, facultyName: fName, slots: [] });
              }
              const entry = {
                day: row.day,
                time: slotTime,
                course: `${matchedSubject || seg} (${sectionName})`.slice(0, 80),
                room: room || 'Dept',
                type: isLab ? 'Lab' : 'Lecture'
              };

              const existingSlots = facultyMap.get(key).slots;
              const dup = existingSlots.some(s => s.day === entry.day && s.time === entry.time && s.course === entry.course);
              if (!dup) existingSlots.push(entry);
            }
          }
        }
      }
    }

    return Array.from(facultyMap.values()).sort((a, b) => a.facultyName.localeCompare(b.facultyName));
  }

  function matchExtractedFacultyToUsers(extractedList, registeredUsers) {
    const usersWithKeys = (registeredUsers || []).map(u => ({
      user: u,
      key: normalizeFacultyKey(u.name),
      tokens: normalizeFacultyKey(u.name).split(' ').filter(Boolean)
    }));

    return extractedList.map(item => {
      const fKey = item.facultyKey;
      const fTokens = fKey.split(' ').filter(Boolean);

      // 1. Exact normalized match
      const exact = usersWithKeys.filter(u => u.key && u.key === fKey);
      if (exact.length === 1) {
        return { ...item, status: 'matched', matchedUser: exact[0].user, candidates: [exact[0].user] };
      }

      // 2. Token-based / partial match (e.g. "Shweta" vs "Dr. Shweta Jindal" & "Dr. Shweta Singhal")
      const partial = usersWithKeys.filter(u => {
        if (!u.key || fTokens.length === 0) return false;
        const allFTokensInU = fTokens.every(t => u.tokens.some(ut => ut === t || ut.startsWith(t) || t.startsWith(ut)));
        const allUTokensInF = u.tokens.every(ut => fTokens.some(t => t === ut || t.startsWith(ut) || ut.startsWith(t)));
        return allFTokensInU || allUTokensInF;
      });

      if (partial.length === 1 && fTokens.length >= 2) {
        // Unambiguous multi-word match
        return { ...item, status: 'matched', matchedUser: partial[0].user, candidates: [partial[0].user] };
      }

      if (partial.length >= 1) {
        // Ambiguous (either multiple users matched, or single-word partial match -> confirm with admin!)
        return { ...item, status: 'ambiguous', matchedUser: null, candidates: partial.map(p => p.user) };
      }

      // 3. Not yet logged in
      return { ...item, status: 'unregistered', matchedUser: null, candidates: [] };
    });
  }

  global.IGDTUW_PDF_PARSER = {
    parsePdf,
    matchExtractedFacultyToUsers,
    normalizeFacultyKey
  };
})(window);
