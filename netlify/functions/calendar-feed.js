// Live calendar subscription feed (.ics). Subscribe in Google/Apple/Outlook with:
//   webcal://YOURSITE/.netlify/functions/calendar-feed?c=<clientId>     (a client's booked sessions)
//   webcal://YOURSITE/.netlify/functions/calendar-feed?coach=<coaches.id>&token=<secret>  (a coach's schedule)
// Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE. The client id acts as a secret (random UUID), like
// WellnessLiving/Google private iCal links.
// SECURITY (audit 2026-11-28, SEC2): coach feeds list client names, so they now REQUIRE ?coach=<coaches.id>
// plus that coach's secret ?token= from public.rb_coach_calendar_tokens (service-role only). The token
// is compared in constant time. The old ?coachName=<name> links get 401. Staff get the new URLs from
// public.rb_coach_calendar_urls(); a coach gets their own from rb_coach_calendar_url().
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;

async function sb(path){
  const r = await fetch(`${SB}/rest/v1/${path}`, { headers:{ apikey:KEY, Authorization:`Bearer ${KEY}` }});
  if(!r.ok) return [];
  try { return await r.json(); } catch { return []; }
}
const pad = n => String(n).padStart(2,'0');
function dt(dateStr, hhmm){
  const [Y,M,D] = String(dateStr).split('-').map(Number);
  const [h,m] = String(hhmm||'00:00').slice(0,5).split(':').map(Number);
  return `${Y}${pad(M)}${pad(D)}T${pad(h||0)}${pad(m||0)}00`;
}
function esc(s){ return String(s||'').replace(/([,;\\])/g,'\\$1').replace(/\n/g,'\\n'); }
function vevent({uid,start,end,summary,location,rrule}){
  return ['BEGIN:VEVENT',`UID:${uid}`,`DTSTAMP:${start}`,`DTSTART:${start}`,`DTEND:${end||start}`,
    rrule?`RRULE:${rrule}`:null,`SUMMARY:${esc(summary)}`,location?`LOCATION:${esc(location)}`:null,
    'END:VEVENT'].filter(Boolean).join('\r\n');
}
const DOW=['SU','MO','TU','WE','TH','FR','SA'];
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const COACH_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DENY = { statusCode:401, headers:{ 'Content-Type':'text/plain', 'Cache-Control':'no-store' },
  body:'This calendar link is missing its token or is no longer valid. Ask Refine staff for a new link.' };
// Constant-time compare: hash both sides so neither length nor content leaks through timing.
function tokenMatches(given, stored){
  const crypto = require('crypto');
  if (typeof given !== 'string' || typeof stored !== 'string' || !stored) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(stored).digest();
  return crypto.timingSafeEqual(a, b);
}

exports.handler = async (event) => {
  if(!SB||!KEY) return { statusCode:200, headers:{'Content-Type':'text/calendar'}, body:'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR' };
  const q = event.queryStringParameters || {};
  // The id in the link is treated as a secret. Require a well-formed UUID so it can't be used to
  // inject extra PostgREST operators into the service-role query (which bypasses RLS).
  const UUID = /^[0-9a-fA-F-]{20,40}$/;
  if (q.c && !UUID.test(q.c)) return { statusCode:400, body:'bad id' };
  if (q.coach && !UUID.test(q.coach)) return { statusCode:400, body:'bad id' };
  const events = [];
  let calName = 'Refine Soccer';
  try {
    const classes = await sb('classes?select=id,name,start_time,end_time,coach,location,day_of_week');
    const classById = {}; classes.forEach(c => classById['dbc'+c.id] = c);

    if (q.c) {
      calName = 'My Refine Sessions';
      const bks = await sb(`bookings?client_id=eq.${q.c}&status=neq.Cancelled&select=id,class_id,class_date,class_name`);
      bks.forEach(b => { const c = classById[b.class_id] || {};
        events.push(vevent({ uid:'bk'+b.id, start:dt(b.class_date, c.start_time), end:dt(b.class_date, c.end_time||c.start_time),
          summary:b.class_name||c.name||'Class', location:c.location })); });
      const aps = await sb(`appointments?client_id=eq.${q.c}&status=neq.Cancelled&select=id,date,start_time,end_time,lesson_type,coach,location`);
      aps.forEach(a => events.push(vevent({ uid:'ap'+a.id, start:dt(a.date,a.start_time), end:dt(a.date,a.end_time||a.start_time),
        summary:(a.lesson_type==='private_gk'?'Goalkeeper':'Private')+' Lesson'+(a.coach?' — '+a.coach:''), location:a.location })));
    } else if (q.coach || q.coachName) {
      // Token + coaches.id first: refuse before any calendar data is read. ?coachName= alone is retired.
      if (!q.coach || !COACH_ID_RE.test(String(q.coach)) || !q.token || !TOKEN_RE.test(String(q.token))) return DENY;
      const trow = (await sb(`rb_coach_calendar_tokens?coach_id=eq.${q.coach}&select=token`))[0];
      if (!trow || !tokenMatches(String(q.token), String(trow.token||''))) return DENY;
      const crow = (await sb(`coaches?id=eq.${q.coach}&select=name`))[0];
      const name = crow && String(crow.name||'').trim();
      if(!name) return DENY;
      calName = name+' — Refine';
      // recurring weekly classes this coach teaches
      classes.filter(c => String(c.coach||'').split(',').map(s=>s.trim()).includes(name)).forEach(c => {
        // next occurrence of this weekday
        const today = new Date(); const diff = ((c.day_of_week - ((today.getDay()+6)%7+1)%7)+7)%7;
        const d = new Date(today.getFullYear(),today.getMonth(),today.getDate()+diff);
        const ds = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
        events.push(vevent({ uid:'cl'+c.id, start:dt(ds,c.start_time), end:dt(ds,c.end_time||c.start_time),
          summary:c.name, location:c.location, rrule:'FREQ=WEEKLY;BYDAY='+DOW[c.day_of_week] }));
      });
      const aps = await sb(`appointments?coach=eq.${encodeURIComponent(name)}&status=neq.Cancelled&select=id,date,start_time,end_time,lesson_type,client_name,location`);
      aps.forEach(a => events.push(vevent({ uid:'ap'+a.id, start:dt(a.date,a.start_time), end:dt(a.date,a.end_time||a.start_time),
        summary:(a.lesson_type==='private_gk'?'GK':'Private')+' — '+(a.client_name||''), location:a.location })));
    } else {
      return { statusCode:400, body:'Provide ?c=<clientId> or ?coach=<coachId>&token=<secret>' };
    }
  } catch(e) { if (q.coach || q.coachName) return DENY; /* client feed: fall through with whatever we have */ }

  const ics = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Refine Soccer//EN','CALSCALE:GREGORIAN',
    'X-WR-CALNAME:'+calName, ...events, 'END:VCALENDAR'].join('\r\n');
  return { statusCode:200, headers:{ 'Content-Type':'text/calendar; charset=utf-8', 'Cache-Control':'private, max-age=900' }, body:ics };
};
