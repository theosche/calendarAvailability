import { Calendar, type EventSourceFuncArg, type EventInput } from '@fullcalendar/core';
import allLocales from '@fullcalendar/core/locales-all';
import dayGridPlugin from '@fullcalendar/daygrid';
import listPlugin from '@fullcalendar/list';
import luxonPlugin from '@fullcalendar/luxon3';
import timeGridPlugin from '@fullcalendar/timegrid';

interface RoomConfig {
  slug: string;
  title: string;
  showTitle: boolean;
  view: string | null;
  heightAuto: boolean;
  timezone: string;
  locale: string;
  busyLabel: string;
  showTimes: boolean;
  validRange: { start: string; end: string };
}

interface BusyInterval {
  start: string;
  end: string;
  allDay: boolean;
}

const TEXTS: Record<string, { legend: string; updated: string; error: string }> = {
  fr: {
    legend: 'Les créneaux non indiqués sont libres',
    updated: 'Dernière mise à jour :',
    error: 'Les disponibilités sont momentanément indisponibles. Merci de réessayer plus tard.',
  },
  de: {
    legend: 'Nicht markierte Zeiten sind frei',
    updated: 'Letzte Aktualisierung:',
    error: 'Die Verfügbarkeiten sind vorübergehend nicht abrufbar. Bitte später erneut versuchen.',
  },
  it: {
    legend: 'Le fasce orarie non indicate sono libere',
    updated: 'Ultimo aggiornamento:',
    error: 'Le disponibilità sono momentaneamente non disponibili. Riprovare più tardi.',
  },
  en: {
    legend: 'Time slots not shown are available',
    updated: 'Last updated:',
    error: 'Availability is temporarily unavailable. Please try again later.',
  },
};

const NARROW_PX = 360;

function main(): void {
  const cfg = JSON.parse(document.getElementById('room-config')!.textContent || '{}') as RoomConfig;
  const t = TEXTS[cfg.locale.slice(0, 2)] ?? TEXTS.fr;

  if (cfg.heightAuto) document.body.classList.add('height-auto');
  document.getElementById('room-title')!.hidden = !cfg.showTitle;
  document.getElementById('legend-text')!.textContent = t.legend;
  const errorBox = document.getElementById('room-error')!;
  const updatedEl = document.getElementById('legend-updated')!;
  const calEl = document.getElementById('calendar')!;

  const autoView = () => (window.innerWidth < NARROW_PX ? 'listMonth' : 'dayGridMonth');
  const fmtUpdated = new Intl.DateTimeFormat(cfg.locale, {
    timeZone: cfg.timezone,
    dateStyle: 'short',
    timeStyle: 'short',
  });

  async function loadBusy(info: EventSourceFuncArg): Promise<EventInput[]> {
    const params = new URLSearchParams({ start: info.startStr, end: info.endStr });
    const res = await fetch(`/api/${encodeURIComponent(cfg.slug)}/busy?${params}`, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
    });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as BusyInterval[];
    const updated = res.headers.get('X-Data-Updated');
    updatedEl.textContent = updated ? `${t.updated} ${fmtUpdated.format(new Date(updated))}` : '';
    errorBox.hidden = true;
    return data.map((i) => ({ start: i.start, end: i.end, allDay: i.allDay, title: cfg.busyLabel }));
  }

  const calendar = new Calendar(calEl, {
    plugins: [dayGridPlugin, timeGridPlugin, listPlugin, luxonPlugin],
    locales: allLocales,
    locale: cfg.locale,
    timeZone: cfg.timezone,
    initialView: cfg.view ?? autoView(),
    firstDay: 1,
    height: cfg.heightAuto ? 'auto' : '100%',
    headerToolbar: { left: 'prev,next today', center: 'title', right: '' },
    validRange: cfg.validRange,
    fixedWeekCount: false,
    dayMaxEvents: false, // no "+N more" popover: cells grow instead
    nowIndicator: true,
    slotMinTime: '06:00:00',
    slotMaxTime: '24:00:00',
    scrollTime: '08:00:00',
    allDaySlot: true,
    displayEventTime: cfg.showTimes,
    displayEventEnd: true,
    eventDisplay: 'block',
    eventTimeFormat: { hour: '2-digit', minute: '2-digit', meridiem: false },
    // Read-only display: no click, no popup, no link, no drag.
    editable: false,
    selectable: false,
    eventInteractive: false,
    navLinks: false,
    eventClick: (arg) => arg.jsEvent.preventDefault(),
    events: (info, success, failure) => {
      loadBusy(info).then(success, (err: Error) => {
        errorBox.textContent = t.error;
        errorBox.hidden = false;
        failure(err);
      });
    },
    loading: (isLoading) => calEl.classList.toggle('is-loading', isLoading),
    windowResize: () => {
      if (cfg.view) return; // view forced by ?view=
      const wanted = autoView();
      if (calendar.view.type !== wanted) calendar.changeView(wanted);
    },
  });
  calendar.render();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
else main();
